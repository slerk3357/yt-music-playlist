"""毎日の同期処理本体。  python -m ytpl.sync [--dry-run]

このプログラムは再生リストへの「追加」だけを行い、動画の削除は一切しない。
追加の提案は、Worker の画面で「追加」を選んだ曲だけを次の実行で再生リストに入れる（記録は data/decisions.yaml、処理は ytpl/decisions.py）。
config.yaml に書き戻すのは「新しく作った再生リストのID」と「昇格した曲」だけで、
ruamel.yaml の round-trip によりコメント・クオート・並び順は保たれる。
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from . import rules
from .api import COST, ApiError, QuotaExceeded, YouTube, uploads_playlist_id
from .skipped import Skipped
from .views import Views
from .decisions import COMBO_TARGET, Decisions, Remote, RemoteError
from .store import EXTERNAL, Catalog, Config, Ledger, _plain, dump_yaml, load_yaml

JST = timezone(timedelta(hours=9))


class Report:
    def __init__(self):
        self.sections: dict[str, list[str]] = {}

    def add(self, section: str, line: str) -> None:
        self.sections.setdefault(section, []).append(line)

    def render(self, header: str) -> str:
        out = [header, ""]
        for sec, lines in self.sections.items():
            out.append(f"## {sec}（{len(lines)}）")
            out += [f"- {x}" for x in lines[:300]]
            if len(lines) > 300:
                out.append(f"- …ほか {len(lines) - 300} 件")
            out.append("")
        return "\n".join(out)


def _label(v: dict | None, vid: str) -> str:
    if not v:
        return vid
    return f"{v.get('title')} / {v.get('channel_title') or '?'} (https://youtu.be/{vid})"


def write_suggestions(md_path: Path, json_path: Path, suggestions: dict, now: datetime, misc: dict | None = None,
                      hand: list | None = None, destinations: list | None = None,
                      cleanup: list | None = None, skip: dict | None = None,
                      promotions: list | None = None) -> None:
    """追加の提案を、読む用（Markdown）と Worker 用（JSON）に書き出す。"""
    import json

    groups = sorted(suggestions.values(), key=lambda g: g["name"])
    body = [f"# 追加の提案 {now:%Y-%m-%d %H:%M} JST", "",
            "すでに別の再生リストに入っている曲や、お気に入りの曲の確認候補のうち、"
            "まだ入れていない（消してもいない）ものです。自動では追加しません。",
            "ミックスAPI（Worker）の「追加の提案」の画面で、曲ごとに「追加」「その他の曲に追加」「別の再生リストへ追加」「管理しない」「却下」を選んでください。"
            "追加にした曲は次回の同期で再生リストに入り、却下にした曲はその提案先にはもう提案しません"
            "（どちらも選ばなかった曲は、次回も提案されます）。", ""]
    for g in groups:
        body.append(f"## 提案先: {g['name']}（{len(g['items'])}）")
        for it in g["items"]:
            note = f"理由: {it['reason']}" + (f" / 今入っている: {'、'.join(it['in'])}" if it["in"] else "")
            body.append(f"- {it['title']} / {it['channel']} (https://youtu.be/{it['id']}) — {note}")
        body.append("")
    if not groups:
        body.append("提案はありません。")
    md_path.write_text("\n".join(body) + "\n", encoding="utf-8")
    json_path.parent.mkdir(parents=True, exist_ok=True)
    out = {"version": 1, "generated_at": now.isoformat(timespec="seconds"), "groups": groups}
    lines = ["{", f'  "version": 1,', f'  "generated_at": {json.dumps(out["generated_at"])},',
             f'  "misc": {json.dumps(misc, ensure_ascii=False)},',
             f'  "skip": {json.dumps(skip, ensure_ascii=False)},',
             f'  "destinations": {json.dumps(destinations or [], ensure_ascii=False, separators=(",", ":"))},',
             f'  "hand": {json.dumps(hand or [], ensure_ascii=False, separators=(",", ":"))},',
             f'  "cleanup": {json.dumps(cleanup or [], ensure_ascii=False, separators=(",", ":"))},',
             f'  "promotions": {json.dumps(promotions or [], ensure_ascii=False, separators=(",", ":"))},', '  "groups": [']
    gs = [json.dumps(g, ensure_ascii=False, separators=(",", ":")) for g in groups]
    lines += [f"    {g}{',' if n < len(gs) - 1 else ''}" for n, g in enumerate(gs)]
    lines += ["  ]", "}"]
    json_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def write_review(path: Path, items: list[dict], now: datetime, entries: list[dict] | None = None,
                 ignored: dict | None = None) -> None:
    """config.yaml で「# 要確認」が付いている項目を、Worker 用（JSON）に書き出す。
    entries は3分類の項目 [{tier, name}]（Worker で「管理対象にする」ときに、追加先として選ぶ）。
    ignored は管理外・対象外にしたもの（Worker の「管理外」画面）。"""
    import json

    path.parent.mkdir(parents=True, exist_ok=True)
    lines = ["{", '  "version": 1,', f'  "generated_at": {json.dumps(now.isoformat(timespec="seconds"))},',
             f'  "entries": {json.dumps(entries or [], ensure_ascii=False, separators=(",", ":"))},',
             f'  "ignored": {json.dumps(ignored or {}, ensure_ascii=False, separators=(",", ":"))},', '  "items": [']
    rows = [json.dumps(it, ensure_ascii=False, separators=(",", ":")) for it in items]
    lines += [f"    {r}{',' if n < len(rows) - 1 else ''}" for n, r in enumerate(rows)]
    lines += ["  ]", "}"]
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def with_reasons(items: list[dict], reasons: dict) -> list[dict]:
    """要確認のチャンネルに、理由の曲（管理している再生リストに入っている、そのチャンネルの曲）をすべて付ける（videos）。"""
    return [{**it, "videos": reasons.get(it["id"], [])} if it.get("kind") == "channel" else it for it in items]


def skip_review_items(skipped, conflicts: list[dict]) -> list[dict]:
    """要確認の「管理しない曲」：両方に入っている曲（state both。どちらかから消せば消える）と、
    記録から外した曲（state released。画面で確認済みにすると消える）。"""
    items = [{"kind": "skip", "id": c["video"], "name": c.get("title") or c["video"], "channel": c.get("channel"),
              "where": c["where"], "state": "both"} for c in conflicts]
    both = {c["video"] for c in conflicts}
    items += [{"kind": "skip", "id": vid, "name": r.get("title") or vid, "channel": r.get("channel"),
               "where": r.get("where") or [], "state": "released", "since": r.get("at")}
              for vid, r in sorted(skipped.released.items()) if vid not in both]
    return [{k: v for k, v in it.items() if v is not None} for it in items]


def refresh_upcoming(yt: YouTube, catalog: Catalog, rep: Report) -> list[str]:
    """待機中（upcoming）・配信中（live）として記録した動画の情報を取り直す。
    終わったもの（liveBroadcastContent が none になったもの）を返す。取れなかった動画は記録をそのまま残す。"""
    waiting = sorted(vid for vid, rec in catalog.index.items() if rec.get("live") in ("upcoming", "live"))
    done = []
    if not waiting:
        return done
    for v in yt.videos(waiting):
        was = (catalog.index.get(v["id"]) or {}).get("live")
        catalog.update(v)
        if v.get("live") in ("upcoming", "live"):
            when = (v.get("scheduled_start") or "")[:16].replace("T", " ")
            rep.add("プレミア公開・ライブの待機中（終わったら曲として扱います）",
                    f"{v.get('title')} / {v.get('channel_title')} (https://youtu.be/{v['id']})"
                    + (f" — 予定 {when} UTC" if when else ""))
        elif was in ("upcoming", "live"):
            done.append(v["id"])
            rep.add("プレミア公開・ライブが終わった動画（新着として扱います）",
                    f"{v.get('title')} / {v.get('channel_title')} (https://youtu.be/{v['id']})")
    return done


REPORT_KINDS = {"sync": "通常", "create": "作成のみ"}


def report_file(rdir: Path, now: datetime, kind: str) -> Path:
    """実行レポートのファイル名（日時ベース。同じ分に2回走ったら -2, -3 …）。"""
    base = rdir / f"{now:%Y}" / f"{now:%m}" / f"{now:%Y-%m-%dT%H%M}-{kind}"
    p, n = base.with_suffix(".md"), 2
    while p.exists():
        p, n = base.with_name(f"{base.name}-{n}").with_suffix(".md"), n + 1
    return p


def archive_old_reports(rdir: Path) -> None:
    """前の版の reports/latest.md・latest-create.md を、見出しの日時の名前に移す（一度だけ）。"""
    import re
    for name, kind in (("latest.md", "sync"), ("latest-create.md", "create")):
        old = rdir / name
        if not old.exists():
            continue
        m = re.search(r"(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})", old.read_text(encoding="utf-8").split("\n", 1)[0])
        when = datetime(*map(int, m.groups()), tzinfo=JST) if m else datetime.fromtimestamp(old.stat().st_mtime, JST)
        dest = report_file(rdir, when, kind)
        dest.parent.mkdir(parents=True, exist_ok=True)
        old.rename(dest)


def apply_playlist_instructions(cfg: Config, decisions: Decisions, rep: Report, now: datetime, dry_run: bool) -> None:
    """要確認の管理外の再生リスト（ignore_playlists）への指示を反映する。
    keep：管理外のまま「# 要確認」のコメントを消す（確認済み）
    song：お気に入りの曲（songs）の再生リストにする（dest_name は曲名）"""
    from .pull_config import confirm_ignored_channel, playlist_to_song
    at = now.isoformat(timespec="seconds")
    for rec in decisions.pending_playlist_reviews():
        pid, name = rec["video"], rec.get("title") or rec["video"]
        try:
            if rec["action"] == "song":
                where = playlist_to_song(cfg, pid, rec.get("dest_name") or "", dry_run=dry_run)
                rep.add("要確認の再生リストを管理対象にした" + ("（予定）" if dry_run else ""), f"{name}（{pid}）→ {where}")
            else:
                confirm_ignored_channel(cfg, pid, dry_run=dry_run, section="ignore_playlists")
                rep.add("要確認の再生リストを確認済みにした（管理外のまま）" + ("（予定）" if dry_run else ""), f"{name}（{pid}）")
            if not dry_run:
                decisions.mark(rec, "applied", at)
        except ValueError as e:
            if not dry_run:
                decisions.mark(rec, "invalid", at, str(e))
            rep.add("要確認の再生リストへの指示を反映できなかった", f"{name}（{pid}）: {e}")


def apply_channel_instructions(cfg: Config, decisions: Decisions, rep: Report, now: datetime, dry_run: bool) -> None:
    """要確認のチャンネルへの指示を反映する。
    watch：ignore_channels から3分類の項目に移す（dest は分類、dest_name は項目の名前。同じ名前の項目があればそこに足す）
    keep ：監視しないまま「# 要確認」のコメントを消す（確認済み）"""
    from .pull_config import confirm_ignored_channel, watch_channel
    at = now.isoformat(timespec="seconds")
    for rec in decisions.pending_channels():
        ch, name = rec["video"], rec.get("title") or rec["video"]
        try:
            if rec["action"] == "watch":
                where = watch_channel(cfg, ch, rec.get("dest") or "", rec.get("dest_name") or "", dry_run=dry_run)
                rep.add("要確認のチャンネルを監視対象にした" + ("（予定）" if dry_run else ""), f"{name}（{ch}）→ {where}")
            else:
                confirm_ignored_channel(cfg, ch, dry_run=dry_run)
                rep.add("要確認のチャンネルを確認済みにした（監視しない）" + ("（予定）" if dry_run else ""), f"{name}（{ch}）")
            if not dry_run:
                decisions.mark(rec, "applied", at)
        except ValueError as e:
            if not dry_run:
                decisions.mark(rec, "invalid", at, str(e))
            rep.add("要確認のチャンネルへの指示を反映できなかった", f"{name}（{ch}）: {e}")


def cleanup_list(targets, pids: dict, fixed: dict, ledger: Ledger, catalog: Catalog, ignored: set,
                 skipped: set | None = None) -> list[dict]:
    """整理リスト（手で消してほしい曲）。[{name, id, items: [{id, title, channel, reason}]}]。
    このシステムは動画を消さないので、ここに挙げた曲は、利用者が YouTube で元の再生リストから消す。
    消されたかは次のバックアップで分かり、消えていればこの一覧からも消える。"""
    names: dict[str, str] = {}
    song_pids: list[str] = []
    for tg in targets:
        pid = pids.get(tg.pl.key)
        if pid and pid not in ignored:
            names[pid] = tg.pl.name
            if tg.pl.key.startswith("song:"):
                song_pids.append(pid)
    unsorted_pid, misc_pid = pids.get("unsorted"), pids.get("misc")
    if misc_pid:
        names[misc_pid] = fixed["misc"].name
    present = {pid: {e["video_id"] for e in ledger.present(pid)} for pid in names}

    def item(e: dict, reason: str) -> dict:
        v = catalog.get(e["video_id"]) or {}
        return {"id": e["video_id"], "title": v.get("title") or e.get("title") or e["video_id"],
                "channel": v.get("channel_title") or e.get("channel_title"), "reason": reason}

    out = []
    if misc_pid:
        items = []
        for e in ledger.present(misc_pid):
            songs = [names[p] for p in song_pids if e["video_id"] in present[p]]
            if songs:
                items.append(item(e, f"お気に入りの曲「{'」「'.join(songs)}」に入っています"))
        if items:
            out.append({"name": fixed["misc"].name, "id": misc_pid, "items": items})
    if unsorted_pid:
        items = []
        for e in ledger.present(unsorted_pid):
            where = [n for p, n in names.items() if p != unsorted_pid and e["video_id"] in present[p]]
            if where:
                items.append(item(e, f"「{'」「'.join(where)}」に仕分け済みです"))
            elif skipped and e["video_id"] in skipped:
                items.append(item(e, f"「{fixed['skip'].name}」（管理しない曲）として記録済みです"))
        if items:
            out.append({"name": fixed["unsorted"].name, "id": unsorted_pid, "items": items})
    return out


def handles_of(state: dict) -> dict[str, list[str]]:
    """チャンネルID -> 今と過去の @ハンドル（概要欄では古いハンドルのまま書かれていることがあるため、両方で照合する）。"""
    out = {}
    for c, h in (state.get("handles") or {}).items():
        hs = ([h["handle"]] if h.get("handle") else []) + [p["handle"] for p in h.get("past") or [] if p.get("handle")]
        if hs:
            out[c] = list(dict.fromkeys(hs))
    return out


def refresh_handles(yt: YouTube, cfg: Config, state: dict, today: str, rep: Report, roles: dict) -> None:
    """@ハンドルを毎日取り直す（50チャンネルで1ユニット）。変わったら、前のハンドルを past に残す。

    state["handles"][チャンネルID] = {"handle": 今のハンドル, "checked": 日付,
                                       "past": [{"handle": 前のハンドル, "until": 変更に気づいた日}]}
    見つからなかったチャンネル（削除・一時的な失敗）は、前の記録をそのまま残す。
    """
    hcache = {c: dict(v) for c, v in (state.get("handles") or {}).items()}
    need = sorted(c for c in rules.handle_channel_ids(cfg) if (hcache.get(c) or {}).get("checked") != today)
    if need:
        info = yt.channels_info(need)
        for c in need:
            cur = hcache.setdefault(c, {})
            if c in info:
                new, old = info[c].get("handle"), cur.get("handle")
                if old and new != old:
                    past = [p for p in cur.get("past") or [] if p.get("handle") != old]
                    cur["past"] = past + [{"handle": old, "until": today}]
                    name = (roles.get(c) or {}).get("name") or info[c].get("title") or c
                    rep.add("@ハンドルの変更（前のハンドルも引き続き照合に使います）", f"{name}: {old} → {new or '（なし）'}")
                if new:
                    cur["past"] = [p for p in cur.get("past") or [] if p.get("handle") != new]
                    if not cur["past"]:
                        cur.pop("past")
                cur["handle"] = new
            cur["checked"] = today
    state["handles"] = hcache


def _collect(pages, known: set, incremental: bool) -> list[str]:
    """ページ（新しい順）から未知の動画IDを集める。差分取得では、未知のIDがないページで止める。"""
    out: list[str] = []
    for page in pages:
        fresh = [x["video_id"] for x in page if x["video_id"] not in known and x["video_id"] not in out]
        out += fresh
        if incremental and not fresh:
            break
    return out


RELEASE_PREFIX = "OLAK5uy_"   # リリース（アルバム・シングル）の再生リスト
MEMBERS_PREFIX = "UUMO"        # メンバー限定の動画の一覧（非公式。UU… の UU を置き換えたもの）
PLAYLIST_REFRESH_DAYS = 30     # 件数が変わらなくても、この日数ごとに中身を読み直す


def update_channel(yt: YouTube, catalog: Catalog, cid: str, today: str, rep: Report,
                   allow_search: bool = False, related: dict | None = None, owners: set | None = None) -> list[str]:
    """チャンネルの動画を取得する。新着ID（そのチャンネルの初回取込時は空）を返す。

    取りこぼしがないよう、次の取得元をすべて毎回読む（どれかが失敗しても、ほかは続ける）。
      1. アップロード一覧（UU…）。新しい順なので、知っている動画が続いたら止める（差分取得）
      2. チャンネル情報に書かれたアップロード一覧のID（1 と違う場合だけ）
      3. チャンネルページの棚に並ぶ再生リストと、リリース（OLAK5uy_… の再生リスト）。
         アップロード一覧にない動画（リリースにだけある動画、限定公開の動画など）を拾うため。
         件数が前回と同じなら読み直さない（PLAYLIST_REFRESH_DAYS 日ごとには読み直す）。
         取り込むのは、このチャンネルか owners（同じ項目に登録したチャンネル。本人・サブ・Topic）が投稿した動画だけ
      4. 検索（100ユニット。1〜3 のどれも使えなかったときだけ。allow_search のときだけ。新しい順に最大50件）
    related は、チャンネルID -> 2 のID を先にまとめて取ったもの（なければここで取る）。
    """
    ch = catalog.channel(cid)
    first = not ch.get("initialized")
    owners = set(owners or ()) | {cid}
    trusted: list[str] = []          # 1・2 から（このチャンネルの動画）
    listed: list[str] = []           # 3 から（投稿者を確かめる）
    used: list[str] = []
    # 監視外としてだけ記録している動画（「その他の曲」に手で入れたものなど）は、まだ取っていない扱い
    seen = set(catalog.index) - set((catalog.channels.get(EXTERNAL) or {}).get("videos", {}))

    def take(ids, into):
        for v in ids:
            if v not in seen:
                seen.add(v)
                into.append(v)

    week_ago = (date.fromisoformat(today) - timedelta(days=7)).isoformat()
    uu = uploads_playlist_id(cid)

    # 1. アップロード一覧（Topic チャンネルなどで見つからなかった場合は、7日ごとに試し直す）
    if not (ch.get("uploads_missing") or "") > week_ago:
        try:
            take(_collect(yt.playlist_pages(uu), seen, not first), trusted)
            used.append("uploads")
            ch.pop("uploads_missing", None)
        except ApiError as e:
            if e.status != 404:
                rep.add("警告", f"チャンネル {cid} のアップロード一覧を取得できません: {e.reason or e.status}")
            else:
                ch["uploads_missing"] = today

    # 1b. メンバー限定の動画の一覧（UUMO…。非公式の一覧で、読めない場合は7日ごとに試し直す）。
    #     ここにある動画には members の印を付ける（membership: true の項目のチャンネルの動画だけ扱う）
    members: set[str] = set()
    if not (ch.get("members_missing") or "") > week_ago:
        try:
            for page in yt.playlist_pages(MEMBERS_PREFIX + cid[2:]):
                ids_ = [x["video_id"] for x in page]
                fresh = [i for i in ids_ if not (catalog.index.get(i) or {}).get("members")]
                members.update(ids_)
                if ch.get("members_read") and not fresh:
                    break   # 2回目からは、印の付いていない動画がなくなったところで止める
            ch["members_read"] = today
            ch.pop("members_missing", None)
            for i in members:
                rec = catalog.index.get(i)
                if rec is not None and not rec.get("members"):
                    rec["members"] = True
                    catalog.dirty.add(rec.get("channel_id") or cid)
            take(sorted(members), trusted)
        except ApiError:
            ch["members_missing"] = today

    # 2. チャンネル情報に書かれたアップロード一覧
    try:
        rel = related[cid] if related is not None and cid in related else yt.uploads_id(cid)
        if rel and rel != uu:
            take(_collect(yt.playlist_pages(rel), seen, not first), trusted)
            used.append("related")
            ch["uploads_id"] = rel
    except ApiError as e:
        if e.status != 404:
            rep.add("警告", f"チャンネル {cid} のアップロード一覧（チャンネル情報）を取得できません: {e.reason or e.status}")

    # 3. 棚の再生リストとリリース
    counts: dict[str, int | None] = {}
    titles: dict[str, str | None] = {}
    try:
        for pid in yt.section_playlists(cid):
            counts.setdefault(pid, None)
    except ApiError as e:
        rep.add("警告", f"チャンネル {cid} の棚を取得できません: {e.reason or e.status}")
    try:
        for p in yt.channel_playlists(cid):
            if p["id"].startswith(RELEASE_PREFIX):
                counts[p["id"]], titles[p["id"]] = p.get("count"), p.get("title")
    except ApiError as e:
        rep.add("警告", f"チャンネル {cid} の再生リスト一覧を取得できません: {e.reason or e.status}")
    unknown = [p for p, n in counts.items() if n is None]
    if unknown:
        try:
            for pid, info in yt.playlists_info(unknown).items():
                counts[pid], titles[pid] = info.get("count"), info.get("title")
        except ApiError:
            pass
    cache = ch.setdefault("playlists", {})
    month_ago = (date.fromisoformat(today) - timedelta(days=PLAYLIST_REFRESH_DAYS)).isoformat()
    for pid, n in counts.items():
        c = cache.get(pid) or {}
        if c.get("read") and n is not None and c.get("count") == n and c["read"] > month_ago:
            continue
        try:
            take([x["video_id"] for page in yt.playlist_pages(pid) for x in page], listed)
        except ApiError:
            continue
        if not c and not first:
            rep.add("新しく見つけた再生リスト（棚・リリース）", f"{cid}: {titles.get(pid) or pid}（{pid}）")
        cache[pid] = {"title": titles.get(pid) or c.get("title"), "count": n, "read": today}
    if counts:
        used.append("playlists")

    # 4. 検索（ほかの取得元がどれも使えなかったときだけ）
    if not used:
        if not allow_search:
            rep.add("次回以降に取り込むチャンネル（予約枠のため）", f"{cid}（検索で取得するチャンネル）")
            ch["source"] = "search"
            catalog.dirty.add(cid)
            return []
        after = None if first else (ch.get("last_checked") and f"{ch['last_checked']}T00:00:00Z")
        try:
            take(yt.search_channel_video_ids(cid, after), listed)
            used.append("search")
        except ApiError as e:
            rep.add("警告", f"チャンネル {cid} の動画を検索できません: {e.reason or e.status}")
            return []

    source = "+".join(used)
    if ch.get("source") and source != ch["source"]:
        rep.add("動画一覧の取得元が変わったチャンネル", f"{cid}: {ch['source']} → {source}")
    ch["source"] = source
    added = []
    trusted_set = set(trusted)
    for v in yt.videos(trusted + listed):
        owner = v.get("channel_id")
        if v["id"] in members:
            v["members"] = True
        if v["id"] in trusted_set:
            catalog.add(cid, v)
        elif owner in owners:
            catalog.add(owner, v)   # 同じ項目のほかのチャンネル（Topic など）の動画は、そのチャンネルの分として記録
        else:
            continue                # アルバム等に入っている、関係のないチャンネルの動画は除く
        added.append(v["id"])
    ch["initialized"] = ch.get("initialized") or today
    ch["last_checked"] = today
    catalog.dirty.add(cid)
    return [] if first else added


def check_missing_playlists(cfg: Config, yt: YouTube, playlists: list[dict], alive: dict, state: dict,
                            rep: Report, today: str) -> None:
    """config.yaml に id がある再生リストのうち、自分の再生リストの一覧（playlists.list mine=true）に出ないものを、
    ID で直接探す（50件で1ユニット）。

    - 見つかり、自分のチャンネルのもの：一覧に出ていないだけなので、そのまま管理を続ける（一覧の反映が遅れている場合など）
    - 見つかったが、ほかのチャンネルのもの：曲を入れられないので管理しない（認可したアカウント・チャンネルの違いなど）
    - 見つからない：削除されたか、見られない。**id は config.yaml に残し、作り直さない**（新旧の重複を防ぐ）
    どちらも state["missing_playlists"] に残し、「要確認」に出す（見つかるようになれば消える）。"""
    declared = {p.id: p.name for p in rules.declared_playlists(cfg) if p.id}
    missing = sorted(pid for pid in declared if pid not in alive)
    record = state.setdefault("missing_playlists", {})
    for pid in [p for p in record if p not in missing]:
        rep.add("見つかるようになった再生リスト", f"{record.pop(pid).get('name')}: {pid}")
    if not missing:
        return
    found = yt.playlists_info(missing)
    me = yt.my_channel()
    mine = ({p.get("channel_id") for p in playlists} | {(me or {}).get("id")}) - {None}
    rep.add("お知らせ", f"認可したアカウントのチャンネル: {(me or {}).get('title') or '（チャンネルなし）'}"
                       f"（{(me or {}).get('id') or '-'}。再生リストは {len(playlists)} 件見えています）")
    for pid in missing:
        info = found.get(pid)
        if info and (not mine or info.get("channel_id") in mine):
            alive[pid] = info.get("title") or declared[pid]
            playlists.append({"id": pid, "title": alive[pid], "description": "", "channel_id": info.get("channel_id"),
                              "count": info.get("count")})
            record.pop(pid, None)
            rep.add("お知らせ", f"自分の再生リストの一覧に出ないが、IDで見つかった再生リスト（管理を続けます）: {declared[pid]}: {pid}")
            continue
        reason = "other" if info else "missing"
        prev = record.get(pid) or {}
        record[pid] = {"name": declared[pid], "reason": reason, "since": prev.get("since") or today}
        rep.add("警告", (f"再生リスト「{declared[pid]}」（{pid}）は、ほかのチャンネルのものです。曲を入れられないので管理しません"
                       if info else
                       f"再生リスト「{declared[pid]}」（{pid}）が YouTube で見つかりません。id は残し、作り直しません"))


def create_missing_playlists(cfg: Config, yt: YouTube, playlists: list[dict], alive: dict, ledger: Ledger,
                             rep: Report, dry_run: bool) -> None:
    """config.yaml にある、id のない再生リストをすぐに作る（読み取りや昇格より先）。

    作ったIDは config.yaml に書き込む。前回作ったのにIDを書き戻せなかった場合（push失敗など）に
    二重に作らないよう、このツールが作った同名の再生リストで config.yaml から参照されていないものがあれば、それを使う。
    """
    from .api import CREATED_MARK

    declared = rules.declared_playlists(cfg)
    referenced = {p.id for p in declared if p.id}
    reusable: dict[str, str] = {}
    for p in playlists:
        if p.get("description") == CREATED_MARK and p["id"] not in referenced:
            reusable.setdefault(p["title"], p["id"])
    for pl in declared:
        if pl.id or not pl.creatable:
            continue
        if pl.name in reusable:
            pid = reusable.pop(pl.name)
            rep.add("作成済みの再生リストを使用（config.yaml に id を追記）", f"{pl.name}: {pid}")
        elif dry_run:
            rep.add("新しく作る再生リスト（予定）", pl.name)
            continue
        else:
            pid = yt.create_playlist(pl.name, cfg.section("playlist_privacy"))
            rep.add("新しく作った再生リスト（config.yaml に id を追記）", f"{pl.name}: {pid}")
        cfg.set_playlist_id(pl.path, pid, pl.name)
        alive[pid] = pl.name
        ledger.doc(pid, pl.name)


def done_today(data_dir="data", now: datetime | None = None) -> bool:
    """今日（日本時間）の毎日の同期が、もう終わっているか（data/state.yaml の last_daily_run）。"""
    now = now or datetime.now(JST)
    state = _plain(load_yaml(Path(data_dir) / "state.yaml", {}) or {})
    return str(state.get("last_daily_run") or "")[:10] == now.date().isoformat()


def run(config_path="config.yaml", data_dir="data", report_dir="reports",
        dry_run=False, create_only=False, yt: YouTube | None = None, now: datetime | None = None,
        remote: "Remote | None | str" = "env") -> str:
    now = now or datetime.now(JST)
    today = now.date().isoformat()
    data = Path(data_dir)
    state_path = data / "state.yaml"
    state = _plain(load_yaml(state_path, {}) or {})
    cfg = Config(config_path)
    errors = rules.validate(cfg)
    if errors:
        raise SystemExit("config.yaml の設定エラー:\n" + "\n".join(f"- {e}" for e in errors))
    yt = yt or YouTube.from_env(cfg.budget)
    reserve = int(cfg.section("quota")["write_reserve"])
    catalog = Catalog(data / "catalog")
    ledger = Ledger(data / "playlists")
    rep = Report()
    roles = rules.channel_roles(cfg)
    quota_hit = False
    new_ids: list[str] = []
    premiered: list[str] = []   # プレミア公開・ライブが終わって、曲として扱えるようになった動画
    alive: dict[str, str] = {}   # 再生リストID -> 実際のタイトル
    playlists: list[dict] = []
    unsorted_add: set[str] = set()
    suggestions: dict[str, dict] = {}   # 提案先の key -> {"name", "id", "items": [...]}
    destinations: list[dict] = []       # 「別の再生リストに追加」で選べる追加先 [{"id", "name"}]
    cleanup_groups: list[dict] = []     # 整理リスト：手で消してほしい曲 [{"name", "id", "items": [...]}]
    skipped = Skipped(data / "skipped.yaml")   # 管理しない曲の記録
    views = Views(data / "views.yaml")         # 再生回数（「再生リスト」画面の人気順）
    skip_checked = False                       # 今回「管理しない曲」の中身を読めたか
    skip_conflicts: list[dict] = []            # 「管理しない曲」と管理している再生リストの両方に入っている曲（要確認）
    promotions: list[dict] = []                # 昇格した曲（Worker の「昇格」画面。却下できる）
    pids: dict[str, str | None] = {}       # 再生リストの key -> ID（途中で終わった場合も finish で使う）
    hand_groups: dict[str, dict] = {}
    fixed = rules.fixed_playlists(cfg)

    def resolve(pl: rules.PL) -> str | None:
        """再生リストIDを決める（名前では探さない）。"""
        return pl.id if pl.id and pl.id in alive else None

    def finish(mode: str, n_videos: int) -> str:
        state["last_run"] = now.isoformat(timespec="seconds")
        if not create_only:
            state["last_daily_run"] = now.isoformat(timespec="seconds")   # 毎日の同期（予備の定期実行が見る）
        header = (f"# 同期レポート {now:%Y-%m-%d %H:%M} JST（{mode}{'・ドライラン' if dry_run else ''}）\n\n"
                  f"- APIクォータ使用量（推定）: {yt.used} / {cfg.budget}\n"
                  f"- 監視チャンネル数: {len(roles)} / 曲として扱う動画数: {n_videos}\n"
                  f"- 新着: {len(set(new_ids))} 件 / 未仕分けへ: {len(unsorted_add)} 件")
        if not dry_run:
            cfg.save()
            # ytpl.check --fix と同じ整形（クオート・インデント・3分類の並び）。変わったときだけ書き換わる
            from . import fmt
            try:
                if fmt.format_file(cfg.path):
                    rep.add("お知らせ", "config.yaml を整形しました（ytpl.check --fix と同じ）")
            except Exception as e:   # 整形できなくても同期は止めない
                rep.add("警告", f"config.yaml を整形できませんでした: {e}")
        text = rep.render(header)
        if not dry_run:
            catalog.save()
            ledger.save()
            if not create_only:
                from . import mix_index
                mix_index.write(data / "mix" / "index.json",
                                mix_index.build(cfg, ledger, now.isoformat(timespec="seconds"), views, catalog))
                views.save()
            dump_yaml(state_path, state)
            skipped.save()
            # レポートは実行ごとに日時の名前で残す（reports/2026/12/2026-12-04T0417-sync.md）
            rdir = Path(report_dir)
            archive_old_reports(rdir)
            rp = report_file(rdir, now, "create" if create_only else "sync")
            rp.parent.mkdir(parents=True, exist_ok=True)
            rp.write_text(text, encoding="utf-8")
            # 「# 要確認」の項目（Worker の「要確認」画面用）。作成だけの実行でも書く（未登録の再生リストが増えるため）
            from .pull_config import ignored_items, review_items
            ignored = ignored_items(cfg)
            ignored["videos"] = [{"id": v, "title": (catalog.get(v) or {}).get("title") or "",
                                  "channel": (catalog.get(v) or {}).get("channel_title") or ""} for v in ignored["videos"]]
            ignored["skipped"] = [{"id": v, "title": r.get("title") or "", "channel": r.get("channel") or "",
                                   "since": r.get("since") or "", "by": r.get("by") or ""}
                                  for v, r in sorted(skipped.videos.items(), key=lambda kv: kv[1].get("since") or "",
                                                     reverse=True)]
            write_review(data / "mix" / "review.json",
                         with_reasons(review_items(cfg), rules.channel_reason_videos(cfg, ledger.docs))
                         + skip_review_items(skipped, skip_conflicts)
                         + [{"kind": "promotion", "id": pid, "name": r.get("name") or pid, "since": r.get("at")}
                            for pid, r in sorted((state.get("rejected_promotions") or {}).items())]
                         + [{"kind": "missing", "id": pid, "name": r.get("name") or pid, "since": r.get("since"),
                             "note": "ほかのチャンネルの再生リスト" if r.get("reason") == "other" else "YouTube で見つかりません"}
                            for pid, r in sorted((state.get("missing_playlists") or {}).items())],
                         now,
                         [{"tier": key, "name": str(e.get("name") or "")} for key, _, _, e in rules.tier_entries(cfg)],
                         ignored)
            if not create_only:
                misc = {"id": pids["misc"], "name": fixed["misc"].name} if pids.get("misc") else None
                write_suggestions(rdir / "suggestions.md", data / "mix" / "suggestions.json",
                                  suggestions, now, misc=misc, hand=list(hand_groups.values()),
                                  destinations=destinations, cleanup=cleanup_groups,
                                  skip=skipped.info(pids.get("skip"), fixed["skip"].name),
                                  promotions=promotions)
        if os.environ.get("GITHUB_STEP_SUMMARY"):
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
                f.write(text + "\n")
        return text

    # 0. 再生リストの作成を最優先（人の仕分け作業をすぐ始められるように）
    try:
        playlists = yt.my_playlists()
        alive.update({p["id"]: p["title"] for p in playlists})
        check_missing_playlists(cfg, yt, playlists, alive, state, rep, today)
        create_missing_playlists(cfg, yt, playlists, alive, ledger, rep, dry_run)
        # config.yaml のどこにも載っていない再生リストは、管理外として ignore_playlists に記録する
        from .pull_config import add_unknown_to_ignore
        # 昇格を却下した曲の再生リストは、削除されたら記録を消す（それまでは管理外の再生リストとして扱わない）
        waiting_delete = state.setdefault("rejected_promotions", {})
        for pid in [p for p in waiting_delete if p not in alive]:
            rep.add("昇格を却下した曲の再生リストの削除を確認", f"{waiting_delete.pop(pid).get('name')}: {pid}")
        for p in add_unknown_to_ignore(cfg, playlists, today, skip=waiting_delete):
            rep.add("管理外として ignore_playlists に追加（要確認）", f"{p['title']}: {p['id']}")
    except QuotaExceeded as e:
        rep.add("警告", f"再生リストの作成中にクォータ上限に達しました: {e}")
        return finish("再生リストの作成", 0)
    if create_only:
        return finish("再生リストの作成", 0)

    # 追加の提案に対する決定（Worker の画面で選んだもの）を読む。クォータは使わない
    decisions = Decisions(data / "decisions.yaml")
    remote = Remote.from_env() if remote == "env" else remote
    remote_ok = False
    if remote:
        try:
            decisions.merge(remote.fetch())
            remote_ok = True
        except RemoteError as e:
            rep.add("警告", f"追加の提案の決定を Worker から読めませんでした（手元の記録だけで続けます）: {e}")

    # 1d. 要確認のチャンネルへの指示（ミックスAPIの「要確認」画面で選んだもの）を config.yaml に反映する
    #     監視対象にしたチャンネルは、このあとの読み取りから監視する
    apply_channel_instructions(cfg, decisions, rep, now, dry_run)
    apply_playlist_instructions(cfg, decisions, rep, now, dry_run)
    roles = rules.channel_roles(cfg)

    # 1e. 「管理しない」にした曲（Worker の「追加の提案」「手動で追加」の画面で選んだもの）を記録する
    for rec in decisions.pending_skips():
        if skipped.add(rec["video"], today, title=rec.get("title"), channel=rec.get("channel"), by="worker"):
            rep.add("管理しない曲として記録（画面で選んだもの）", f"{rec.get('title') or rec['video']} / {rec.get('channel') or ''}")
        if not dry_run:
            decisions.mark(rec, "recorded", now.isoformat(timespec="seconds"))
    # 1f. 昇格の却下（ミックスAPIの「昇格」画面で選んだもの）：songs から外し、promotion.ignore に足す。
    #     却下できるのは、昇格してから曲が実際にその再生リストに入るまで（入っていたら期限切れ）。
    #     作った再生リストは消さないので、利用者が YouTube で削除するまで「要確認」に出す
    from .pull_config import reject_promotion
    for rec in decisions.pending_promotion_rejects():
        song = next((s for s in cfg.songs() if s.get("promoted_at") and s["name"] == rec["video"]), None)
        spid = ((song or {}).get("playlist") or {}).get("id")
        if spid and ledger.present(spid):
            rep.add("警告", f"昇格の却下を反映しませんでした（「{rec['video']}」の再生リストに、もう曲が入っています）")
            if not dry_run:
                decisions.mark(rec, "expired", now.isoformat(timespec="seconds"))
            continue
        found = reject_promotion(cfg, rec["video"], dry_run)
        pl = (found or {}).get("playlist") or {}
        rep.add("昇格を却下（promotion.ignore に追加）",
                f"{rec['video']}" + (f"（再生リスト「{pl.get('name')}」は YouTube で削除してください）" if pl.get("id") else ""))
        if not dry_run:
            if pl.get("id") and pl["id"] in alive:
                state.setdefault("rejected_promotions", {})[pl["id"]] = {"name": pl.get("name") or rec["video"], "at": today}
            decisions.mark(rec, "applied", now.isoformat(timespec="seconds"))
    # 1g. オリジナルミックスリスト（ミックスAPIの「作成」画面で保存したもの）を config.yaml の mixlists に書く。
    # 以前の playlist_mixes（再生リストの組み合わせ）が残っていれば、先に mixlists へ移す
    from . import mixlists
    if cfg.doc.get("playlist_mixes") is not None:
        if dry_run:
            rep.add("お知らせ", "playlist_mixes を mixlists（オリジナルミックスリスト）に移します")
        else:
            moved = mixlists.migrate_playlist_mixes(cfg)
            rep.add("お知らせ", "playlist_mixes を mixlists（オリジナルミックスリスト）に移しました"
                    + (f"（{'、'.join(moved)}）" if moved else ""))
    names_by_id = {p.id: p.name for p in rules.declared_playlists(cfg) if p.id}
    label = "オリジナルミックスリスト"
    for rec in decisions.pending_mixlists():
        if rec["action"] == "order":
            try:
                names = [str(n) for n in json.loads(rec.get("dest") or "[]")]
            except ValueError:
                names = []
            result = mixlists.order(cfg, names, dry_run)
            if result == "ordered":
                rep.add(label, "並べ替え: " + "、".join(names))
        elif rec["action"] == "rename":
            new = str(rec.get("dest_name") or "").strip()
            result = mixlists.rename(cfg, rec["video"], new, dry_run) if new else "invalid"
            rep.add(label, f"名前の変更: {rec['video']} → {new}"
                    + ({"missing": "（見つかりません）", "duplicate": "（同じ名前があります）", "invalid": "（名前がありません）"}
                       .get(result, "")))
        elif rec["action"] == "delete":
            result = mixlists.save(cfg, rec["video"], None, names_by_id, dry_run)
            rep.add(label, f"削除: {rec['video']}" + ("（見つかりません）" if result == "missing" else ""))
        else:
            if rec.get("target") == COMBO_TARGET:   # 以前の記録：再生リストの ID をカンマでつないだもの
                definition = {"playlists": {"items": [i for i in str(rec.get("dest") or "").split(",") if i]}}
            else:
                definition = mixlists.definition_of(rec)
            result = mixlists.save(cfg, rec["video"], definition, names_by_id, dry_run) if definition else "invalid"
            if result == "invalid":
                rep.add("警告", f"{label}「{rec['video']}」を保存しませんでした（条件がありません）")
            else:
                rep.add(label, f"{'保存' if result == 'saved' else '上書き'}: {rec['video']}")
        if not dry_run:
            decisions.mark(rec, result, now.isoformat(timespec="seconds"))
    for rec in decisions.pending_promotion_approvals():
        rep.add("昇格を承認", rec["video"])
        if not dry_run:
            decisions.mark(rec, "approved", now.isoformat(timespec="seconds"))
    for rec in decisions.pending_skip_reviews():
        skipped.acknowledge(rec["video"])
        if not dry_run:
            decisions.mark(rec, "applied", now.isoformat(timespec="seconds"))

    fixed = rules.fixed_playlists(cfg)
    ignored = rules.ignored_playlist_ids(cfg)
    managed_ids = {p.id for p in rules.declared_playlists(cfg) if p.id}

    def optional_ok(cost=1) -> bool:
        """任意の読み取りは、書き込み用の予約枠（quota.write_reserve）を残して打ち切る。"""
        return yt.remaining - cost >= reserve

    try:
        # 1. 管理対象の再生リストの中身をスナップショット（＝バックアップ）。管理外（ignore_playlists）はしない
        skip_pid = resolve(fixed["skip"])
        for p in playlists:
            if p["id"] in managed_ids and p["id"] not in ignored:
                try:
                    items = yt.playlist_items(p["id"])
                except ApiError as e:
                    if e.status not in (403, 404):
                        raise
                    # 一覧には出るのに中身を読めない（playlistNotFound など）。空とみなすと全曲が「消えた」ことになるので、
                    # 台帳は前回のまま残し、ほかの再生リストの同期は続ける
                    rep.add("警告", f"再生リスト「{p['title']}」（{p['id']}）の中身を読めませんでした（{e.status} {e.reason}）。"
                                    "台帳は前回のまま残します。YouTube で開けるか、config.yaml の id が正しいかを確かめてください")
                    continue
                ledger.apply_snapshot(p["id"], p["title"], items, today)
                if p["id"] == skip_pid:
                    skip_checked = True   # 記録は、ほかの再生リストを読んだあと（6.）で行う
        # 1c. 管理対象の再生リストの動画の投稿チャンネルは、すべて config.yaml で監視対象か ignore_channels の
        #     どちらかに書かれている状態にする。どちらにもないチャンネルは ignore_channels に「# 要確認」付きで追加する
        #     （監視したいチャンネルは、利用者が3分類に移す）
        state.pop("auto_added_channels", None)   # 前の版の記録（もう使わない）
        from .pull_config import add_review_links
        add_review_links(cfg, ledger.docs)   # 前の版で付けた「# 要確認」に、理由の曲のリンクを書き足す
        # 理由の曲（管理している再生リストに入っている、そのチャンネルの曲）が1つもなくなった「# 要確認」のチャンネルは外す
        from .pull_config import drop_unreasoned_channels
        reasons = rules.channel_reason_videos(cfg, ledger.docs)
        for d in drop_unreasoned_channels(cfg, reasons):
            rep.add("要確認から外したチャンネル（理由の曲が、管理している再生リストからなくなったため。ignore_channels からも外す）",
                    f"{d['name']}（{d['id']}）")
        found = rules.unlisted_channels(cfg, ledger.docs)
        if found:
            from .pull_config import add_ignored_channels
            for a in add_ignored_channels(cfg, list(found.values()), today):
                rep.add("ignore_channels に追加したチャンネル（config.yaml に「# 要確認」。監視したいなら3分類へ移す）",
                        f"{a.get('name')}（{a['id']}）: {a['where']}"
                        + (f" https://youtu.be/{a['video']}" if a.get("video") else ""))
        for t in ledger.mark_deleted_playlists(set(alive), today):
            rep.add("警告", f"再生リスト「{t}」がYouTube上から消えています（台帳は保持）")
        for pid_, doc in ledger.docs.items():
            if pid_ == skip_pid:
                continue   # 「管理しない曲」は記録したあとに空にしてよい（消えても知らせない）
            for e in doc["items"].values():
                if e.get("missing_since") == today:
                    rep.add("再生リストから消えた曲", f"{doc['title']}: {e.get('title')} ({e['video_id']})")
                if e.get("unavailable_since") == today:
                    rep.add("削除・非公開になった曲", f"{doc['title']}: {e.get('title')} ({e['video_id']})")

        # 2. 監視チャンネルの新着取得。取り込み済みのチャンネルを先に、新しく追加したチャンネルの全件取得は予約枠の範囲で
        known = [c for c in roles if (catalog.channels.get(c) or {}).get("initialized")]
        fresh = [c for c in roles if c not in known]
        try:
            related = yt.uploads_ids(sorted(roles)) if roles else {}   # 50チャンネルで1ユニット
        except ApiError:
            related = None   # チャンネルごとに取る
        ent = rules.entity_map(cfg)
        group: dict[str, set] = {}
        for c, k in ent.items():
            group.setdefault(k, set()).add(c)
        owners_of = {c: group.get(ent.get(c), {c}) for c in roles}
        for cid in known:
            new_ids += update_channel(yt, catalog, cid, today, rep, allow_search=optional_ok(101),
                                      related=related, owners=owners_of[cid])
        deferred = []
        for cid in fresh:
            if not optional_ok(50):
                deferred.append(roles[cid]["name"] or cid)
                continue
            update_channel(yt, catalog, cid, today, rep, allow_search=optional_ok(150),
                           related=related, owners=owners_of[cid])
        if deferred:
            rep.add("次回以降に取り込むチャンネル（予約枠のため）", "、".join(dict.fromkeys(deferred)))

        # 2a. プレミア公開・ライブの待機中だった動画を取り直す（50件で1ユニット）。
        #     待機中は曲として扱わないので、公開が終わったら新着として扱い直す
        premiered += refresh_upcoming(yt, catalog, rep)

        # 2b. @ハンドルの取得（毎日。過去のハンドルも残す）
        refresh_handles(yt, cfg, state, today, rep, roles)

        # 3. 特にお気に入りの関係曲を検索（任意・100ユニット/回。予約枠を残せないときは行わない）
        searches = dict(state.get("search_after") or {})
        for e in cfg.list("top_favorites"):
            if not e.get("search"):
                continue
            if not optional_ok(101):
                rep.add("今回行わなかった検索（予約枠のため）", e["name"])
                continue
            after = searches.get(e["name"]) or (now - timedelta(days=3)).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            found_ids = [i for i in yt.search_video_ids(e.get("search_query") or e["name"], after) if i not in catalog]
            toks = rules.ref_tokens(rules.ids(e.get("channels")), handles_of(state))
            keys = rules.alias_keys(e.get("aliases"))
            ign = rules.alias_keys(e.get("ignore_words"))
            for v in yt.videos(found_ids):
                text = rules.nfkc(f"{v['title']}\n{v['description']}")
                if any(t in text for t in toks) or any(k in rules.mask(rules.nz(text), ign) for k in keys):
                    catalog.add(EXTERNAL, v)
                    new_ids.append(v["id"])
            searches[e["name"]] = now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        state["search_after"] = searches

        # 4. 「未仕分け」「その他の曲」にある監視外チャンネルの動画も情報を取得
        extra = []
        for k, pl in fixed.items():
            if k in rules.UNMANAGED_FIXED:
                continue
            if (pid := resolve(pl)):
                extra += [e["video_id"] for e in ledger.present(pid) if e["video_id"] not in catalog]
        for v in yt.videos(sorted(set(extra))):
            catalog.add(EXTERNAL, v)
    except QuotaExceeded as e:
        quota_hit = True
        rep.add("警告", f"読み取り中にクォータ上限に達しました: {e}")

    # 最近の新曲（優先して追加する）。30日で期限切れ
    recent = {k: v for k, v in (state.get("recent_new") or {}).items()
              if v >= (now - timedelta(days=30)).date().isoformat()}
    for vid in new_ids:
        recent.setdefault(vid, today)
    for vid in premiered:
        recent[vid] = today
    state["recent_new"] = recent

    idx = rules.Index(cfg, catalog.all())

    # 5. 「お気に入りの曲」への昇格（config.yaml の songs に追加）
    #    数えるのは「その他の曲」・○○チャンネル・その他○○・specials に入っている曲だけ（追加の提案の段階の曲は数えない）
    n_songs = len(cfg.songs())
    counted = [pid for pid in (resolve(pl) for pl in rules.promotion_playlists(cfg)) if pid]
    if not quota_hit and counted:
        # 入っている曲と、自動の追加・画面で決めた追加のうちクォータの都合でまだ入れていない曲（pending）を数える。
        # 「管理しない曲」に記録した曲は除く
        entries = [e for pid in counted for e in ledger.present_or_pending(pid) if e["video_id"] not in skipped]
        for c in rules.promotion_candidates(cfg, entries, idx, roles):
            cfg.append_song({"name": c["name"], "playlist": {"name": c["name"]}, "aliases": c["aliases"],
                             "promoted_at": today, "promoted_versions": c["versions"]})
            rep.add("お気に入りの曲に昇格", f"{c['name']}（{c['versions']} 曲）")
    promoted_keys = {f"song:{i}" for i in range(n_songs, len(cfg.songs()))}
    # 5b. 昇格で新しく要る再生リストは、ほかの書き込み（曲の追加）より先に作る（読み取りのあとの最優先）
    if promoted_keys and not quota_hit:
        try:
            create_missing_playlists(cfg, yt, playlists, alive, ledger, rep, dry_run)
        except QuotaExceeded as e:
            quota_hit = True
            rep.add("警告", f"昇格した曲の再生リストの作成中にクォータ上限に達しました: {e}")

    # 6. 振り分け先を計算
    targets = rules.build_targets(cfg, idx, roles, handles_of(state))
    for tg in targets:
        pid = resolve(tg.pl)
        if tg.pl.id and not pid:
            rep.add("警告", f"「{tg.pl.name}」の再生リストID {tg.pl.id} が見つかりません（スキップ）")
        if pid and alive.get(pid) != tg.pl.name:
            rep.add("名前の不一致（IDで照合しています）", f"設定「{tg.pl.name}」/ YouTube「{alive[pid]}」")
        pids[tg.pl.key] = pid
    for k, pl in fixed.items():
        pids[k] = resolve(pl)
        if pl.id and not pids[k]:
            rep.add("警告", f"「{pl.name}」の再生リストID {pl.id} が見つかりません")

    # 管理しない曲。管理している再生リスト（「未仕分け」以外）にも入っている曲は、「管理しない曲」に入れたのは
    # 操作ミスとみなし（要らない曲は、その再生リストから消せば二度と入れないため）、記録しない・記録から外して要確認に出す
    managed = [p for k, p in pids.items() if p and k not in ("unsorted", *rules.UNMANAGED_FIXED)]

    def kept_in(vid):
        return [alive.get(p) or p for p in managed if ledger.status(p, vid) == "present"]

    in_skip = ledger.present(pids["skip"]) if pids.get("skip") else []
    skip_conflicts.clear()
    for e in in_skip:
        where = kept_in(e["video_id"])
        if where:
            skip_conflicts.append({"video": e["video_id"], "title": e.get("title"), "channel": e.get("channel_title"),
                                   "where": where})
            rep.add("要確認：「管理しない曲」と管理している再生リストの両方に入っている曲（記録しません。どちらかから消してください）",
                    f"{_label(e, e['video_id'])}: {'、'.join(where)}")
    if skip_checked:
        both = {c["video"] for c in skip_conflicts}
        for vid in skipped.record_playlist([e for e in in_skip if e["video_id"] not in both],
                                           now.isoformat(timespec="seconds"), today, checked=len(in_skip)):
            rep.add("管理しない曲として記録（再生リストから）", _label(ledger.entry(pids["skip"], vid), vid))
    for vid in sorted(skipped.ids()):
        where = kept_in(vid)
        if where:
            rec = skipped.release(vid, where, today)
            # 画面で「管理しない」にした記録も外し、提案・追加の対象として評価し直す
            for d in [r for r in decisions.records.values() if r.get("action") == "skip" and r.get("video") == vid]:
                if not dry_run:
                    decisions.mark(d, "released", now.isoformat(timespec="seconds"))
            rep.add("要確認：管理しない曲の記録から外した（管理している再生リストにも入っているため）",
                    f"{_label(catalog.get(vid) or {'title': rec.get('title'), 'channel_title': rec.get('channel')}, vid)}: "
                    f"{'、'.join(where)}")
    # 記録した曲は、自動の追加・確認候補（提案・手動で追加）から外す。config.yaml の include_video_ids で指定した曲は除く
    skip_ids = skipped.ids()
    for tg in targets:
        tg.auto -= skip_ids - tg.inc
        tg.cand -= skip_ids - tg.inc
    auto_n, cand_n = {}, {}
    for tg in targets:
        for v in tg.auto:
            auto_n[v] = auto_n.get(v, 0) + 1
        for v in tg.cand:
            cand_n[v] = cand_n.get(v, 0) + 1
    for vid in dict.fromkeys(new_ids):
        if any(ledger.status(p, vid) == "present" for p in managed) or vid in skipped:
            continue  # すでに仕分け済み・管理しない曲
        if rules.needs_unsorted(vid, roles, idx, auto_n.get(vid, 0), cand_n.get(vid, 0)):
            unsorted_add.add(vid)

    # 7. 追加の優先順位
    #   1 新曲を「未仕分け」へ / 2 手動指定（include_video_ids） / 3 新曲を○○チャンネルへ / 4 新曲を特別再生リストへ
    #   5 新曲を「お気に入りの曲」へ / 6 取り込み待ち（3〜5と同じ順） / 7 昇格した曲。同じ順位の中は新しい順
    SUB = {"own": 0, "other": 0, "special": 1, "song": 2}
    LABEL = {1: "新曲→未仕分け", 2: "手動指定", 3: "新曲→○○チャンネル", 4: "新曲→特別再生リスト",
             5: "新曲→お気に入りの曲", 6: "取り込み待ち", 7: "昇格した曲"}

    def rank(pl: rules.PL, vid: str, inc: set) -> tuple[int, int]:
        if pl.key == "unsorted":
            return 1, 0
        if pl.key in promoted_keys:
            return 7, 0
        if vid in inc:
            return 2, 0
        sub = SUB.get(pl.key.split(":")[0], 3)
        return (3 + sub if vid in recent else 6), sub

    def pub(vid):
        return ((catalog.get(vid) or {}).get("published_at")) or ""

    plan_items = []
    for pl, vids, inc in [(fixed["unsorted"], unsorted_add, set())] + [(tg.pl, tg.auto, tg.inc) for tg in targets]:
        pid = pids.get(pl.key)
        if pl.id and not pid:
            continue
        for vid in vids:
            if (ledger.status(pid, vid) if pid else None) in (None, "pending"):
                plan_items.append((rank(pl, vid, inc), pub(vid), pl, vid))
    # 2' Worker の画面で「追加」にした曲（手動指定と同じ順位）
    by_pid = {pids[tg.pl.key]: tg.pl for tg in targets if pids.get(tg.pl.key) and pids[tg.pl.key] not in ignored}
    # 追加できるのは、その提案先の確認候補（＝提案に出しうる曲）だけ。Worker 側の記録が改ざんされても、
    # 提案になかった曲は入れない
    allowed = {pids[tg.pl.key]: tg.cand | tg.auto for tg in targets if pids.get(tg.pl.key)}
    planned = {(pl.key, vid) for _, _, pl, vid in plan_items}
    decided: dict[tuple[str, str], dict] = {}
    misc_pl, misc_pid = fixed["misc"], pids.get("misc")
    # 「別の再生リストに追加」の追加先：管理している再生リスト（提案先になりうるもの＋「その他の曲」）。未仕分け・却下・管理外は除く
    dest_pls = dict(by_pid)
    if misc_pid and misc_pid not in ignored:
        dest_pls[misc_pid] = misc_pl
    destinations[:] = sorted(({"id": p, "name": pl.name} for p, pl in dest_pls.items()), key=lambda d: d["name"])
    for rec in decisions.pending_adds():
        pid, vid = rec["target"], rec["video"]
        pl = by_pid.get(pid)
        if not pl:
            if not dry_run:
                decisions.mark(rec, "invalid", now.isoformat(timespec="seconds"), "提案先が管理対象の再生リストではありません")
            rep.add("提案から追加できなかった曲", f"{rec.get('target_name') or pid} ← {rec.get('title') or vid}: 提案先が管理対象ではありません")
            continue
        if vid not in allowed.get(pid, set()):
            if not dry_run:
                decisions.mark(rec, "invalid", now.isoformat(timespec="seconds"), "今の提案にない曲です")
            rep.add("提案から追加できなかった曲", f"{pl.name} ← {rec.get('title') or vid}: 今の提案にない曲です")
            continue
        if rec.get("action") == "misc":
            # 「その他の曲に追加」：提案先ではなく「その他の曲」に入れる
            if not misc_pid:
                if not dry_run:
                    decisions.mark(rec, "invalid", now.isoformat(timespec="seconds"), "「その他の曲」の再生リストがありません")
                rep.add("提案から追加できなかった曲", f"{misc_pl.name} ← {rec.get('title') or vid}: 再生リストがありません")
                continue
            pl, pid = misc_pl, misc_pid
        elif rec.get("action") == "other":
            # 「別の再生リストに追加」：選んだ再生リストに入れる（管理している再生リストだけ）
            dest = rec.get("dest")
            if dest not in dest_pls or dest == pid:
                if not dry_run:
                    decisions.mark(rec, "invalid", now.isoformat(timespec="seconds"), "追加先が管理対象の再生リストではありません")
                rep.add("提案から追加できなかった曲", f"{rec.get('dest_name') or dest} ← {rec.get('title') or vid}: 追加先が管理対象ではありません")
                continue
            pl, pid = dest_pls[dest], dest
        if ledger.status(pid, vid) == "present":
            if not dry_run:
                hand_done = (ledger.entry(pid, vid) or {}).get("hand_done")
                decisions.mark(rec, "added" if hand_done else "already", now.isoformat(timespec="seconds"))
            continue
        decided[(pid, vid)] = rec
        if (pl.key, vid) in planned:
            plan_items = [x for x in plan_items if not (x[2].key == pl.key and x[3] == vid)]
        plan_items.append(((2, 0), pub(vid), pl, vid))
    plan_items.sort(key=lambda x: x[1], reverse=True)       # 新しい順
    plan_items.sort(key=lambda x: x[0])                      # 優先順位（安定ソートなので新しい順が保たれる）
    plan = [(pl, vid, r[0]) for r, _, pl, vid in plan_items]

    def label(pl, vid, r):
        return "提案から追加" if (pids.get(pl.key), vid) in decided else LABEL[r]

    def title_of(vid, pid):
        return (catalog.get(vid) or {}).get("title") or (decided.get((pid, vid)) or {}).get("title")

    # 7b. 手動で追加してもらう分（クォータの節約）。対象の再生リストの曲は、API で入れずに一時リストで渡す
    #     （Worker の「手動で追加してほしい曲」と、レポートのリンク）。次のバックアップで入っていれば追加済みになる
    hcfg = cfg.section("hand_add")
    hand_names = set(hcfg.get("playlists") or [])
    mode = hcfg.get("mode") or "overflow"

    def is_hand(pl) -> bool:
        return pl.key in hand_names or pl.name in hand_names

    hand: list[tuple] = []
    if mode != "never" and any(is_hand(pl) for pl, _, _ in plan):
        affordable = max(0, yt.remaining) // COST["insert"]
        if mode == "always" or len(plan) > affordable:
            hand = [(pl, vid) for pl, vid, _ in plan if is_hand(pl) and pids.get(pl.key)]
            plan = [x for x in plan if not (is_hand(x[0]) and pids.get(x[0].key))]
    hand_groups.clear()

    def hand_item(pl, vid, waiting: bool) -> None:
        """「手動で追加してほしい曲」に載せる。waiting は、API で入れる予定だったがクォータの都合で入れられなかった曲。"""
        pid = pids[pl.key]
        g = hand_groups.setdefault(pid, {"name": pl.name, "id": pid, "items": []})
        if any(it["id"] == vid for it in g["items"]):
            return
        v = catalog.get(vid) or {}
        it = {"id": vid, "title": v.get("title") or title_of(vid, pid), "channel": v.get("channel_title")}
        if waiting:
            it["waiting"] = True
        g["items"].append(it)
        if not dry_run:
            e = ledger.entry(pid, vid)
            e.setdefault("title", v.get("title") or title_of(vid, pid))
            e.setdefault("channel_id", v.get("channel_id"))
            e.setdefault("channel_title", v.get("channel_title"))
            e.setdefault("first_seen", today)
            e.setdefault("hand_since", today)
            e["status"] = "pending"

    for pl, vid in hand:
        hand_item(pl, vid, False)

    # 8. 実行（追加のみ）
    if not quota_hit:
        try:
            for pl, vid, _ in plan:
                if dry_run:
                    continue
                pid = pids.get(pl.key)
                if pid:
                    e = ledger.entry(pid, vid)
                    v = catalog.get(vid) or {}
                    e.setdefault("title", v.get("title") or title_of(vid, pid))
                    e.setdefault("channel_id", v.get("channel_id"))
                    e.setdefault("channel_title", v.get("channel_title"))
                    e.setdefault("first_seen", today)
                    e["status"] = "pending"
            for pl, vid, r in plan:
                pid = pids.get(pl.key)
                if not pid:
                    # 昇格した曲の再生リストは 5b. で作成済み。ここは dry_run の予定表示と、念のための作り直し
                    if not pl.creatable or pl.id:
                        continue
                    if dry_run:
                        pid = f"DRYRUN:{pl.key}"
                    else:
                        pid = yt.create_playlist(pl.name, cfg.section("playlist_privacy"))
                        cfg.set_playlist_id(pl.path, pid, pl.name)
                        pl.id = pid
                    alive[pid] = pl.name
                    pids[pl.key] = pid
                    ledger.doc(pid, pl.name)
                    rep.add("新しく作った再生リスト（config.yaml に id を追記）", f"{pl.name}: {pid}")
                if dry_run:
                    rep.add("追加（予定）", f"[{label(pl, vid, r)}] {pl.name} ← {_label(catalog.get(vid), vid)}")
                    continue
                e = ledger.entry(pid, vid)
                e.setdefault("title", title_of(vid, pid))
                e.setdefault("first_seen", today)
                try:
                    e["item_id"] = yt.add_item(pid, vid)
                    e["status"], e["added_by_bot"] = "present", today
                    e.pop("error", None)
                    rep.add("追加", f"[{label(pl, vid, r)}] {pl.name} ← {_label(catalog.get(vid), vid)}")
                except ApiError as err:
                    e["status"], e["error"] = "failed", err.reason or str(err.status)
                    rep.add("追加に失敗", f"{pl.name} ← {vid}: {e['error']}")
        except QuotaExceeded:
            quota_hit = True
            left = sum(1 for pl, v, _ in plan if ledger.status(pids.get(pl.key) or "", v) in ("pending", None))
            rep.add("警告", f"クォータ上限のため {left} 件を次回に持ち越します（台帳では pending）")

    # 8-2. 書き込み待ち：API で入れる予定だったが、クォータの都合で今回入れられなかった曲も「手動で追加してほしい曲」に載せる
    #      （次の同期でもシステムが入れようとする。先に手動で入れれば、入っている曲は入れない）
    if not dry_run:
        for pl, vid, _ in plan:
            if pids.get(pl.key) and ledger.status(pids[pl.key], vid) in ("pending", None):
                hand_item(pl, vid, True)
    for g in hand_groups.values():
        ids_ = [it["id"] for it in g["items"]]
        sec = (f"手動で追加してほしい曲（クォータの節約・書き込み待ち。ミックスAPIの「手動で追加してほしい曲」から YouTube Music アプリで開き、"
               f"一時リストをまとめて再生リストに保存してください（YouTube アプリでは1曲ずつの保存になります）。"
               f"下のリンクは YouTube で開きます。入れない曲は「管理しない曲」へ。次の同期で確認します）")
        for i in range(0, len(ids_), 50):
            chunk = ids_[i:i + 50]
            rep.add(sec, f"{g['name']}: {i + 1}〜{i + len(chunk)}曲目（全 {len(ids_)} 曲） "
                         f"https://www.youtube.com/watch_videos?video_ids={','.join(chunk)}")

    # 8a. 決定の反映結果を記録する（クォータ切れで入れられなかった「追加」は、次回また試す）
    if not dry_run:
        at = now.isoformat(timespec="seconds")
        for (pid, vid), rec in decided.items():
            st = ledger.status(pid, vid)
            if st == "present":
                decisions.mark(rec, "added", at)
            elif st == "failed":
                decisions.mark(rec, "failed", at, (ledger.entry(pid, vid) or {}).get("error"))
                rep.add("提案から追加できなかった曲", f"{rec.get('target_name') or pid} ← {rec.get('title') or vid}")
        for rec in decisions.pending_rejects():
            decisions.mark(rec, "recorded", at)

    # 8b. ほかの再生リストへの追加の提案（自動では追加しない）
    #   すでにどれかの管理対象の再生リストに入っている曲が、別の再生リストの確認候補に当たっているもの。
    #   お気に入りの曲は、どこにも入っていない過去の確認候補も出す。
    #   出さないもの：提案先に入っている・入っていた（自分で消した）曲、画面で却下・追加にした曲、
    #   （旧方式）「提案を却下」の再生リストに入れた曲
    rejected = {e["video_id"] for e in ledger.present(pids["rejected"])} if pids.get("rejected") else set()
    present_in: dict[str, list[str]] = {}
    for k, pid in pids.items():
        if pid and k not in ("unsorted", *rules.UNMANAGED_FIXED):
            for e in ledger.present(pid):
                present_in.setdefault(e["video_id"], []).append(alive.get(pid) or pid)
    #   お気に入り（favorites）の○○チャンネルは、取り込んだときにあった過去の曲も、どこにも入っていなくても出す
    #   （一度すべて確認するため。新着はこれまでどおり「未仕分け」で判断する）
    suggestions = {}
    fresh = set(new_ids)
    unsorted_pid = pids.get("unsorted")
    backlog_keys = {f"own:favorites:{i}": rules.ids(e.get("channels")) for i, e in enumerate(cfg.list("favorites"))}

    def backlog(key: str, vid: str) -> bool:
        """取り込んだ日までに公開されていて、「未仕分け」に入れたことのない、お気に入りのチャンネルの曲。"""
        if key not in backlog_keys or (unsorted_pid and ledger.status(unsorted_pid, vid) is not None):
            return False
        v = catalog.get(vid) or {}
        inits = [i for i in ((catalog.channels.get(c) or {}).get("initialized") for c in
                             [v.get("channel_id")] + backlog_keys[key]) if i]
        return bool(inits) and (v.get("published_at") or "9999")[:10] <= inits[0]

    for tg in targets:
        pid = pids.get(tg.pl.key)
        for vid in sorted(tg.cand - fresh, key=pub, reverse=True):
            if (pid and ledger.status(pid, vid) is not None) or vid in rejected:
                continue
            if decisions.blocks_suggestion(pid, vid):
                continue
            where = [n for n in present_in.get(vid, []) if n != tg.pl.name]
            old = backlog(tg.pl.key, vid)
            if not where and not tg.pl.key.startswith("song:") and not old:
                continue
            v = catalog.get(vid) or {}
            g = suggestions.setdefault(tg.pl.key, {"name": tg.pl.name, "id": pid, "items": []})
            reason = "お気に入りのチャンネルの過去の曲（一度だけ確認）" if old else tg.why.get(vid, "確認候補")
            g["items"].append({"id": vid, "title": v.get("title"), "channel": v.get("channel_title"),
                               "published_at": v.get("published_at"), "reason": reason, "in": where})
    for g in suggestions.values():
        old = [it for it in g["items"] if it["reason"].startswith("お気に入りのチャンネルの過去の曲")]
        if old:
            rep.add("お気に入りのチャンネルの過去の曲（ミックスAPIの「追加の提案」の画面で、一度ずつ確認してください）",
                    f"{g['name']}: {len(old)} 曲")
        for it in g["items"]:
            if it in old:
                continue
            note = f"理由: {it['reason']}" + (f" / 今入っている: {'、'.join(it['in'])}" if it["in"] else "")
            rep.add("ほかの再生リストへの追加の提案（ミックスAPIの「追加の提案」の画面で追加・却下を選べます）",
                    f"{g['name']} ← {it['title']} / {it['channel']} (https://youtu.be/{it['id']}) — {note}")

    # 8c. 前回まで提案していた曲のうち、設定に足した除外語（exclude_keywords）・誤判定語（ignore_words）・
    #     除外チャンネル（other.exclude_channels）で提案先の候補から外れたものは、自動で「却下」にする
    #     （設定を戻しても、その提案先には再び提案しない）
    if not dry_run:
        prev_path = data / "mix" / "suggestions.json"
        try:
            prev = json.loads(prev_path.read_text(encoding="utf-8")) if prev_path.exists() else {}
        except ValueError:
            prev = {}
        now_s = now.isoformat(timespec="seconds")
        tg_by_pid = {pids[tg.pl.key]: tg for tg in targets if pids.get(tg.pl.key)}
        for g in prev.get("groups") or []:
            tg = tg_by_pid.get(g.get("id"))
            if not tg:
                continue
            words = rules.target_words(cfg, tg.pl.key)
            ex_channels = rules.target_exclude_channels(cfg, tg.pl.key)
            if not words and not ex_channels:
                continue
            for it in g.get("items") or []:
                vid = it.get("id")
                if not vid or vid in tg.cand or vid in tg.auto:
                    continue   # まだ候補（今回出していないのは、決定済み・追加済みなど別の理由）
                if ledger.status(g["id"], vid) is not None or decisions.blocks_suggestion(g["id"], vid):
                    continue
                v = catalog.get(vid) or {}
                text = f"{v.get('title') or it.get('title') or ''}\n{v.get('description') or ''}"
                hit = [w for w in words if rules.mentions_word(text, [w])]
                why = f"設定の除外語・誤判定語（{'、'.join(hit)}）で提案から外れたため"
                if not hit and v.get("channel_id") in ex_channels:
                    hit = [f"除外チャンネル {v.get('channel_title') or v.get('channel_id')}"]
                    why = f"設定の other.exclude_channels（{v.get('channel_title') or v.get('channel_id')}）で提案から外れたため"
                if not hit:
                    continue
                decisions.auto_reject(g["id"], vid, now_s, target_name=tg.pl.name, title=v.get("title") or it.get("title"),
                                      channel=v.get("channel_title") or it.get("channel"), reason=why)
                rep.add("設定の変更で提案から外れたため、自動で却下にした曲",
                        f"{tg.pl.name} ← {_label(catalog.get(vid), vid)}（{'、'.join(hit)}）")

    # 8e. 昇格した曲の一覧（Worker の「昇格」画面）。誤った昇格（アーティスト名など）は画面で却下できる。
    #     却下できるのは、昇格してから曲が実際にその再生リストに入るまで（入っている再生リストは載せない）。
    #     examples は、その再生リストに入れる予定の曲（書き込み待ち・手動で追加を含む）
    by_key = {tg.pl.key: tg for tg in targets}
    promotions.clear()
    for i, s in enumerate(cfg.songs()):
        if not s.get("promoted_at"):
            continue
        key = f"song:{i}"
        pid = pids.get(key)
        if pid and ledger.present(pid):
            continue
        tg = by_key.get(key)
        ids_ = [e["video_id"] for e in ledger.present_or_pending(pid)] if pid else []
        ids_ += [v for v in sorted(tg.auto) if v not in ids_] if tg else []
        examples = []
        for vid in ids_[:10]:
            v = catalog.get(vid) or (ledger.entry(pid, vid) if pid and ledger.status(pid, vid) else {}) or {}
            examples.append({"id": vid, "title": v.get("title") or vid, "channel": v.get("channel_title")})
        promotions.append({"name": s["name"], "promoted_at": str(s.get("promoted_at")),
                           "versions": s.get("promoted_versions"), "playlist_id": pid,
                           "playlist_name": (s.get("playlist") or {}).get("name") or s["name"],
                           "count": len(ids_), "examples": examples})
    promotions.sort(key=lambda p: (p["promoted_at"], p["name"]), reverse=True)

    # 8d. 整理リスト：元の再生リストから手で消してほしい曲（システムは消さない）
    #   - 「その他の曲」にあるが、お気に入りの曲（songs。昇格した曲を含む）の再生リストにも入った曲
    #   - 「未仕分け」にあるが、ほかの管理している再生リストに仕分け済みの曲
    cleanup_groups[:] = cleanup_list(targets, pids, fixed, ledger, catalog, ignored, skipped.ids())
    for g in cleanup_groups:
        rep.add("整理してほしい曲（元の再生リストから手で消してください。ミックスAPIの「整理リスト」）",
                f"{g['name']}: {len(g['items'])} 曲")

    # 9. すでに再生リスト内にある重複（自動では消さず、レポートのみ）
    if cfg.section("dedupe")["enabled"]:
        ents = rules.entity_map(cfg)
        for tg in targets:
            pid = pids.get(tg.pl.key)
            if not pid:
                continue
            present = [e["video_id"] for e in ledger.present(pid)]
            for g in rules.duplicate_groups(present, idx, lambda c: ents.get(c) or c):
                rep.add("重複の可能性（手動で確認）", f"{tg.pl.name}: " + " / ".join(_label(catalog.get(v), v) for v in g))

    # 10. 決定の記録を保存し、反映結果を Worker に返す
    if not dry_run:
        decisions.save()
        payload = decisions.ack_payload()
        if remote and remote_ok and payload:
            try:
                remote.ack(payload)
            except RemoteError as e:
                rep.add("警告", f"反映結果を Worker に送れませんでした（次回また送ります）: {e}")

    # 11. 再生回数（Worker の「再生リスト」画面の人気順）。管理している曲を7日に1回ずつ読み直す。
    #     任意の読み取りなので、書き込み用の予約枠は残し、クォータ切れの日は読まない
    if not quota_hit and not create_only:
        from . import mix_index
        mixed = {v for p in mix_index.build(cfg, ledger, "")["playlists"] for v in p["videos"]}
        stale = views.stale(mixed, today)
        n = 0
        try:
            for i in range(0, len(stale), 50):
                if not optional_ok(1):
                    break
                chunk = stale[i:i + 50]
                got = yt.view_counts(chunk)
                for vid in chunk:
                    if vid in got:
                        views.set(vid, got[vid], today)
                    n += 1
        except QuotaExceeded:
            quota_hit = True
        if n < len(stale):
            rep.add("お知らせ", f"再生回数を読み直したのは {n} / {len(stale)} 曲です（残りは次回以降）")

    return finish("通常", len(idx.r))


def main(argv=None):
    ap = argparse.ArgumentParser(description="YouTube再生リスト自動仕分け")
    ap.add_argument("--dry-run", action="store_true", help="書き込みせず予定だけ表示")
    ap.add_argument("--create-only", action="store_true",
                    help="config.yaml にある id のない再生リストを作るだけ（config.yaml を変更したときに使う）")
    ap.add_argument("--config", default="config.yaml")
    ap.add_argument("--once-a-day", action="store_true",
                    help="今日（日本時間）の毎日の同期がもう終わっていれば何もしない（予備の定期実行で使う）")
    a = ap.parse_args(argv)
    if a.once_a_day and not a.dry_run and not a.create_only and done_today():
        print("今日の毎日の同期は終わっているので、何もしません（--once-a-day）")
        return 0
    print(run(config_path=a.config, dry_run=a.dry_run, create_only=a.create_only))


if __name__ == "__main__":
    sys.exit(main())
