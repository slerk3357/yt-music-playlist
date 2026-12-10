"""YouTube上の今の状態を、手元の config.yaml に反映する（手元で実行するコマンド）。

    python -m ytpl.pull_config                  # 変更内容を表示し、config.yaml を更新
    python -m ytpl.pull_config --dry-run        # 表示だけ
    python -m ytpl.pull_config --channel-names  # {id, name} で書いたチャンネルの name も今の名前に更新

反映する内容（照合はすべて id で行い、名前で照合することはない）：
  1. 再生リストの name を、YouTube上の今のタイトルに更新
  2. YouTube上にない再生リスト・チャンネルを警告（config.yaml は変えない）
  3. YouTube上にあるが config.yaml にも ignore_playlists にもない再生リストを、
     ignore_playlists に「# 要確認」付きで追加（以後は無視される）
  4. --channel-names のときだけ、{id, name} で書いたチャンネルの name を今のチャンネル名に更新
     （3分類の項目の name は、利用者が付ける識別名なので書き換えない）

APIは読み取りだけ（再生リスト一覧：50件ごとに1、チャンネル情報：50件ごとに1）。
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

from ruamel.yaml.comments import CommentedMap, CommentedSeq

from . import rules
from .api import YouTube
from .store import Config, dq


def _playlist_nodes(doc):
    """(場所の説明, {id, name} のノード) を列挙する。"""
    ps = doc.get("playlists") or {}
    for kind in rules.DEFAULT_NAMES:
        if isinstance(ps.get(kind), dict):
            yield f"playlists.{kind}", ps[kind]
    for key, _ in rules.TIERS:
        for i, e in enumerate(doc.get(key) or []):
            w = f"{key}「{e.get('name')}」"
            if isinstance(e.get("playlist"), dict):
                yield f"{w}.playlist", e["playlist"]
            other = e.get("other")
            if isinstance(other, dict) and isinstance(other.get("playlist"), dict):
                yield f"{w}.other.playlist", other["playlist"]
            for j, sp in enumerate(e.get("specials") or []):
                if isinstance(sp.get("playlist"), dict):
                    yield f"{w}.specials[{j}].playlist", sp["playlist"]
    for i, s in enumerate(doc.get("songs") or []):
        if isinstance(s.get("playlist"), dict):
            yield f"songs「{s.get('name')}」.playlist", s["playlist"]
    for i, r in enumerate(doc.get("ignore_playlists") or []):
        if isinstance(r, dict):
            yield f"ignore_playlists[{i}]", r


def _channel_nodes(doc):
    """(場所の説明, {id, name} のノード) を列挙する。名前による指定（文字列）は含まない。"""
    for key, _ in rules.TIERS:
        for e in doc.get(key) or []:
            w = f"{key}「{e.get('name')}」"
            for r in e.get("channels") or []:
                if isinstance(r, dict):
                    yield f"{w}.channels", r
            for j, sp in enumerate(e.get("specials") or []):
                for fld in ("published_by", "mentions"):
                    for r in sp.get(fld) or []:
                        if isinstance(r, dict):
                            yield f"{w}.specials[{j}].{fld}", r
    for s in doc.get("songs") or []:
        for r in s.get("official_channels") or []:
            if isinstance(r, dict):
                yield f"songs「{s.get('name')}」.official_channels", r


def referenced_playlist_ids(cfg: Config) -> set[str]:
    """config.yaml のどこかに（ignore_playlists も含めて）id が書かれている再生リスト。"""
    return {n.get("id") for _, n in _playlist_nodes(cfg.doc) if n.get("id")}


REVIEW_MARK = "要確認"
REVIEW_KINDS = {"ignore_playlists": "playlist", "ignore_channels": "channel"}
# コメントに書いた、理由になった動画のリンク（https://youtu.be/<動画ID>）
_VIDEO_LINK = re.compile(r"\s*https://youtu\.be/([0-9A-Za-z_-]+)")


def review_items(cfg: Config) -> list[dict]:
    """config.yaml で「# 要確認」が付いている項目（Worker の「要確認」画面に出す）。

    対象は ignore_playlists（未登録だった再生リスト）と ignore_channels（監視も無視もしていなかったチャンネル）。
    [{kind: "playlist"|"channel", section, id, name, note, video?}]。video はコメントにある理由の動画のID。
    コメントを消すか項目を移せば、次の同期で一覧から消える。
    """
    out = []
    for section, kind in REVIEW_KINDS.items():
        seq = cfg.doc.get(section)
        if not isinstance(seq, CommentedSeq):
            continue
        for i, item in enumerate(seq):
            toks = (seq.ca.items.get(i) or [None])[0]
            first = (getattr(toks, "value", "") or "").split("\n", 1)[0].lstrip("#").strip()
            if not isinstance(item, dict) or not first.startswith(REVIEW_MARK):
                continue
            note = first[len(REVIEW_MARK):].strip().strip("（）()").strip()
            m = _VIDEO_LINK.search(note)
            row = {"kind": kind, "section": section, "id": str(item.get("id") or ""),
                   "name": str(item.get("name") or ""), "note": _VIDEO_LINK.sub("", note).strip()}
            if m:
                row["video"] = m.group(1)
            out.append(row)
    return out


def ignored_items(cfg: Config) -> dict:
    """管理外・対象外にしたもの（Worker の「管理外」画面に出す）。config.yaml の ignore_playlists・ignore_channels・
    ignore_video_ids・promotion.ignore。「# 要確認」が付いているものは review: true（まだ確かめていない）。"""
    flagged = {(r["kind"], r["id"]) for r in review_items(cfg)}

    def rows(section, kind):
        out = []
        for item in cfg.list(section):
            if isinstance(item, dict) and item.get("id"):
                out.append({"id": str(item["id"]), "name": str(item.get("name") or ""),
                            **({"review": True} if (kind, str(item["id"])) in flagged else {})})
        return out

    promo = (cfg.raw.get("promotion") or {}).get("ignore") or []
    return {"playlists": rows("ignore_playlists", "playlist"), "channels": rows("ignore_channels", "channel"),
            "videos": [str(v) for v in cfg.list("ignore_video_ids") if v],
            "songs": [str(s) for s in promo if s]}


def add_review_links(cfg: Config, docs: dict) -> list[dict]:
    """ignore_channels の「# 要確認」のうち、理由の曲へのリンクがないもの（前の版で追加したもの）に、
    台帳から見つけたそのチャンネルの曲のリンクを書き足す（保存はしない）。書き足した項目を返す。"""
    seq = cfg.doc.get("ignore_channels")
    if not isinstance(seq, CommentedSeq):
        return []
    managed = ({p.id for p in rules.declared_playlists(cfg) if p.id} - rules.ignored_playlist_ids(cfg)
               - rules.unmanaged_fixed_ids(cfg))
    first_video: dict[str, tuple[str, str]] = {}
    for pid, doc in docs.items():
        if pid not in managed or doc.get("deleted_since"):
            continue
        for vid, e in (doc.get("items") or {}).items():
            ch = e.get("channel_id")
            if ch and e.get("status") == "present" and ch not in first_video:
                first_video[ch] = (vid, f"「{doc.get('title')}」の「{e.get('title')}」")
    done = []
    for i, item in enumerate(seq):
        toks = (seq.ca.items.get(i) or [None])[0]
        value = getattr(toks, "value", "") or ""
        first, sep, rest = value.partition("\n")
        text = first.lstrip("#").strip()
        if not isinstance(item, dict) or not text.startswith(REVIEW_MARK) or _VIDEO_LINK.search(text):
            continue
        hit = first_video.get(str(item.get("id") or ""))
        if not hit:
            continue
        vid, where = hit
        link = f" https://youtu.be/{vid}"
        if text.endswith("）"):
            body = text[:-1] + ("" if "：" in text else f"：{where}") + link + "）"
        else:
            body = f"{text}（{where}{link}）"
        toks.value = "# " + body.replace("#", "＃") + sep + rest
        done.append({"id": item.get("id"), "name": item.get("name"), "video": vid})
    if done:
        from .store import _plain_tree
        cfg.raw = _plain_tree(cfg.doc)
        cfg.dirty = True
    return done


def add_unknown_to_ignore(cfg: Config, playlists: list[dict], today: str | None = None, skip=()) -> list[dict]:
    """config.yaml のどこにも載っていない再生リストを、ignore_playlists に「# 要確認」付きで追加する。

    追加した再生リストを返す（保存はしない）。毎日の実行と pull_config の両方から使う。
    skip は追加しない再生リストID（昇格を却下した曲の再生リスト。人が YouTube で削除するのを待っている）。
    """
    known = referenced_playlist_ids(cfg) | set(skip)
    new = sorted((p for p in playlists if p["id"] not in known), key=lambda p: p["title"])
    if not new:
        return []
    seq = cfg.doc.get("ignore_playlists")
    if not isinstance(seq, CommentedSeq):
        seq = CommentedSeq()
        cfg.doc["ignore_playlists"] = seq
    for p in new:
        m = CommentedMap([("id", dq(p["id"])), ("name", dq(p["title"]))])
        m.fa.set_flow_style()
        seq.append(m)
        seq.yaml_add_eol_comment(f"要確認（{today} 自動追加）" if today else "要確認", len(seq) - 1, column=0)
    from .store import _plain_tree
    cfg.raw = _plain_tree(cfg.doc)
    cfg.dirty = True
    return new


def save_playlist_mix(cfg: Config, name: str, playlists: list[tuple[str, str]] | None, dry_run: bool = False) -> str:
    """再生リストの組み合わせ（playlist_mixes）を保存・上書きする。playlists が None なら消す。
    playlists は [(ID, 名前)]。"saved" / "updated" / "deleted" / "missing"（消す対象がない）を返す。"""
    from .store import _plain_tree
    seq = cfg.doc.get("playlist_mixes")
    if not isinstance(seq, CommentedSeq):
        seq = CommentedSeq(list(seq or []))
        if not dry_run and playlists is not None:
            cfg.doc["playlist_mixes"] = seq
    idx = next((i for i, m in enumerate(seq) if isinstance(m, dict) and str(m.get("name")) == name), None)
    if playlists is None:
        if idx is None:
            return "missing"
        if not dry_run:
            del seq[idx]
            cfg.raw = _plain_tree(cfg.doc)
            cfg.dirty = True
        return "deleted"
    node = CommentedMap()
    node["name"] = dq(name)
    pls = CommentedSeq()
    for pid, pname in playlists:
        p = CommentedMap()
        p["id"] = dq(pid)
        p["name"] = dq(pname)
        pls.append(p)
    node["playlists"] = pls
    if not dry_run:
        if idx is None:
            seq.append(node)
        else:
            seq[idx] = node
        cfg.raw = _plain_tree(cfg.doc)
        cfg.dirty = True
    return "saved" if idx is None else "updated"


def reject_promotion(cfg: Config, name: str, dry_run: bool = False) -> dict | None:
    """昇格を却下する：songs から昇格した曲（promoted_at のあるもの）を外し、promotion.ignore に曲名を足す。
    外した曲の {name, playlist: {id, name}} を返す（見つからなければ None。そのときも ignore には足す）。
    作った再生リストは消さない（このシステムは再生リストを消さない）。"""
    from .store import _plain_tree
    songs = cfg.doc.get("songs") or []
    found = None
    for i, s in enumerate(songs):
        if isinstance(s, dict) and str(s.get("name")) == name and s.get("promoted_at"):
            found = {"name": name, "playlist": dict(s.get("playlist") or {})}
            if not dry_run:
                del songs[i]
            break
    if dry_run:
        return found
    promo = cfg.doc.get("promotion")
    if promo is None:
        promo = CommentedMap()
        cfg.doc["promotion"] = promo
    ign = promo.get("ignore")
    if not isinstance(ign, CommentedSeq):
        ign = CommentedSeq(list(ign or []))
        promo["ignore"] = ign
    if name not in [str(x) for x in ign]:
        ign.append(dq(name))
    cfg.raw = _plain_tree(cfg.doc)
    cfg.dirty = True
    return found


def add_ignored_channels(cfg: Config, found: list[dict], today: str) -> list[dict]:
    """監視も無視もしていないチャンネルを、ignore_channels の末尾に「# 要確認」付きで追加する（保存はしない）。

    found は [{id, name, where, video}]（where は見つけた場所、video はその動画ID。どちらもコメントに書く）。追加したものを返す。
    監視したいチャンネルは、利用者が3分類（top_favorites・favorites・occasional）に移す。
    """
    from .store import _plain_tree

    if not found:
        return []
    seq = cfg.doc.get("ignore_channels")
    if not isinstance(seq, CommentedSeq):
        seq = CommentedSeq()
        cfg.doc["ignore_channels"] = seq
    for f in found:
        m = CommentedMap([("id", dq(f["id"])), ("name", dq(f.get("name") or f["id"]))])
        m.fa.set_flow_style()
        seq.append(m)
        link = f" https://youtu.be/{f['video']}" if f.get("video") else ""
        note = f"要確認（{today} 自動追加：{f.get('where')}{link}）" if f.get("where") else f"要確認（{today} 自動追加{link}）"
        seq.yaml_add_eol_comment(note.replace("#", "＃"), len(seq) - 1, column=0)
    cfg.raw = _plain_tree(cfg.doc)
    cfg.dirty = True
    return found


def pull(cfg: Config, yt: YouTube, channel_names: bool = False) -> list[str]:
    """cfg.doc を書き換え、変更・警告の一覧を返す（保存はしない）。"""
    log: list[str] = []
    playlists = yt.my_playlists()
    title = {p["id"]: p["title"] for p in playlists}

    # 1・2. 再生リスト
    referenced = set()
    for where, node in _playlist_nodes(cfg.doc):
        pid = node.get("id")
        if not pid:
            continue
        referenced.add(pid)
        if pid not in title:
            log.append(f"⚠ 再生リストが見つかりません: {where} {pid}（{node.get('name')}）")
        elif node.get("name") != title[pid]:
            log.append(f"✎ 再生リスト名を更新: {where}「{node.get('name')}」→「{title[pid]}」")
            node["name"] = dq(title[pid])

    # 3. 未登録の再生リスト → ignore_playlists（要確認）
    from datetime import datetime, timedelta, timezone
    today = datetime.now(timezone(timedelta(hours=9))).date().isoformat()
    for p in add_unknown_to_ignore(cfg, playlists, today):
        log.append(f"＋ ignore_playlists に追加（要確認）:「{p['title']}」{p['id']}")

    # 2・4. チャンネル
    nodes = list(_channel_nodes(cfg.doc))
    cids = sorted({n.get("id") for _, n in nodes if n.get("id")})
    info = yt.channels_info(cids) if cids else {}
    for where, node in nodes:
        cid = node.get("id")
        if not cid:
            continue
        if cid not in info:
            log.append(f"⚠ チャンネルが見つかりません: {where} {cid}（{node.get('name')}）")
        elif channel_names and info[cid]["title"] and node.get("name") != info[cid]["title"]:
            log.append(f"✎ チャンネル名を更新: {where}「{node.get('name')}」→「{info[cid]['title']}」")
            node["name"] = dq(info[cid]["title"])

    if any(line.startswith(("✎", "＋")) for line in log):
        cfg.dirty = True
    return log


def main(argv=None):
    ap = argparse.ArgumentParser(description="YouTube上の今の状態を config.yaml に反映する")
    ap.add_argument("--config", default="config.yaml")
    ap.add_argument("--dry-run", action="store_true", help="表示だけで config.yaml を変えない")
    ap.add_argument("--channel-names", action="store_true",
                    help="{id, name} で書いたチャンネルの name も今のチャンネル名に更新する")
    a = ap.parse_args(argv)

    cfg = Config(a.config)
    errors = rules.validate(cfg)
    if errors:
        print("config.yaml にエラーがあるため中止しました（python -m ytpl.check で確認）:")
        for e in errors:
            print(f"✗ {e}")
        sys.exit(1)
    yt = YouTube.from_env(3000)
    log = pull(cfg, yt, channel_names=a.channel_names)
    for line in log or ["変更はありません"]:
        print(line)
    if a.dry_run:
        print(f"\n（ドライラン：{a.config} は変更していません）")
    elif cfg.dirty:
        cfg.save()
        print(f"\n{a.config} を更新しました（playlist-tools ではこのあと自動でコミットします。手元なら git diff で確認してからコミット）。")
    print(f"クォータ使用量: {yt.used}")


if __name__ == "__main__":
    main()


def _ignore_index(cfg: Config, channel_id: str, section: str = "ignore_channels") -> tuple[CommentedSeq, int]:
    seq = cfg.doc.get(section)
    if isinstance(seq, CommentedSeq):
        for i, item in enumerate(seq):
            if isinstance(item, dict) and str(item.get("id") or "") == channel_id:
                return seq, i
    what = "チャンネル" if section == "ignore_channels" else "再生リスト"
    raise ValueError(f"{section} にこの{what}がありません（すでに移したか、消した可能性があります）")


def _remove_item(seq: CommentedSeq, i: int) -> None:
    """ignore_channels などから i 番目を外す。行末のコメントの2行目以降は、次の項目の前に書いたものなので前の項目に付け替える。"""
    tok, first, sep, rest = _review_comment(seq, i)
    del seq[i]
    if rest and i > 0:
        prev = (seq.ca.items.get(i - 1) or [None])[0]
        if prev is not None:
            prev.value = prev.value.rstrip("\n") + "\n" + rest


def drop_unreasoned_channels(cfg: Config, reasons: dict) -> list[dict]:
    """ignore_channels の「# 要確認」のチャンネルのうち、理由の曲（管理している再生リストに入っている、そのチャンネルの曲）が
    もう1つもないものを外す（確認済みのもの＝「# 要確認」のないものは残す）。外したもの [{id, name}] を返す（保存はしない）。"""
    seq = cfg.doc.get("ignore_channels")
    if not isinstance(seq, CommentedSeq):
        return []
    drop = []
    for i, item in enumerate(seq):
        _, first, _, _ = _review_comment(seq, i)
        cid = str(item.get("id") or "") if isinstance(item, dict) else ""
        if cid and first.lstrip("#").strip().startswith(REVIEW_MARK) and not reasons.get(cid):
            drop.append(i)
    out = []
    for i in reversed(drop):
        out.append({"id": str(seq[i].get("id")), "name": str(seq[i].get("name") or "")})
        _remove_item(seq, i)
    if out:
        _mark_dirty(cfg)
    return list(reversed(out))


def _review_comment(seq: CommentedSeq, i: int) -> tuple[object, str, str, str]:
    """i 番目の項目の行末コメント（トークン、1行目、改行、2行目以降）。"""
    tok = (seq.ca.items.get(i) or [None])[0]
    value = getattr(tok, "value", "") or ""
    first, sep, rest = value.partition("\n")
    return tok, first, sep, rest


def confirm_ignored_channel(cfg: Config, channel_id: str, *, dry_run: bool = False,
                            section: str = "ignore_channels") -> None:
    """ignore_channels のチャンネル（section が ignore_playlists なら再生リスト）の「# 要確認」を消す
    （管理外のまま確認済みにする）。2行目以降のコメントは残す。"""
    seq, i = _ignore_index(cfg, channel_id, section)
    if dry_run:
        return
    tok, first, sep, rest = _review_comment(seq, i)
    if tok is not None and first.lstrip("#").strip().startswith(REVIEW_MARK):
        if rest:
            tok.value = "\n" + rest      # 次の行以降のコメント（次の項目の前に書いたもの）は残す
        else:
            seq.ca.items.pop(i, None)
    _mark_dirty(cfg)


def watch_channel(cfg: Config, channel_id: str, tier: str, entry_name: str, *, dry_run: bool = False) -> str:
    """ignore_channels のチャンネルを3分類の項目に移す。entry_name と同じ名前の項目が（どの分類でも）あればその channels に足し、
    なければ tier に新しい項目 {name, channels} を作る。移した先の説明を返す。"""
    from ruamel.yaml.comments import CommentedMap
    tiers = [k for k, _ in rules.TIERS]
    entry_name = str(entry_name or "").strip()
    if not entry_name:
        raise ValueError("項目の名前がありません")
    seq, i = _ignore_index(cfg, channel_id)
    item = seq[i]
    ref = CommentedMap([("id", dq(channel_id)), ("name", dq(str(item.get("name") or channel_id)))])
    ref.fa.set_flow_style()
    target = None
    for key, _, _, e in rules.tier_entries(cfg):
        if str(e.get("name") or "") == entry_name:
            target = (key, e)
            break
    if target is None and tier not in tiers:
        raise ValueError(f"分類が正しくありません: {tier}")
    if target is not None:
        key = target[0]
        where = f"{key} の「{entry_name}」に追加"
    else:
        key = tier
        where = f"{tier} に新しい項目「{entry_name}」を作成"
    if dry_run:
        return where
    _remove_item(seq, i)
    if target is not None:
        node = _find_entry_node(cfg, key, entry_name)
        chans = node.get("channels")
        if chans is None:
            from ruamel.yaml.comments import CommentedSeq as CS
            chans = CS()
            node["channels"] = chans
        chans.append(ref)
    else:
        lst = cfg.doc.get(key)
        if not isinstance(lst, CommentedSeq):
            lst = CommentedSeq()
            cfg.doc[key] = lst
        from ruamel.yaml.comments import CommentedSeq as CS
        chans = CS([ref])
        lst.append(CommentedMap([("name", dq(entry_name)), ("channels", chans)]))
    _mark_dirty(cfg)
    return where


def _find_entry_node(cfg: Config, key: str, name: str):
    for e in cfg.doc.get(key) or []:
        if str(e.get("name") or "") == name:
            return e
    raise ValueError(f"{key} に「{name}」がありません")


def playlist_to_song(cfg: Config, playlist_id: str, song_name: str, *, dry_run: bool = False) -> str:
    """ignore_playlists の再生リストを、お気に入りの曲（songs）の再生リストにする（{name, playlist: {id, name}} を足す）。"""
    song_name = str(song_name or "").strip()
    if not song_name:
        raise ValueError("曲名がありません")
    if any(str(s.get("name")) == song_name for s in cfg.songs()):
        raise ValueError(f"songs に同じ名前の曲「{song_name}」があります")
    seq, i = _ignore_index(cfg, playlist_id, "ignore_playlists")
    pl_name = str(seq[i].get("name") or song_name)
    if dry_run:
        return f"お気に入りの曲「{song_name}」"
    _remove_item(seq, i)
    songs = cfg.doc.get("songs")
    if not isinstance(songs, CommentedSeq):
        songs = CommentedSeq(list(songs or []))
        cfg.doc["songs"] = songs
    node = CommentedMap()
    node["name"] = dq(song_name)
    pl = CommentedMap([("id", dq(playlist_id)), ("name", dq(pl_name))])
    pl.fa.set_flow_style()
    node["playlist"] = pl
    songs.append(node)
    _mark_dirty(cfg)
    return f"お気に入りの曲「{song_name}」"


def rename_playlist_mix(cfg: Config, old: str, new: str, dry_run: bool = False) -> str:
    """再生リストの組み合わせの名前を変える。"renamed" / "missing" / "duplicate"。"""
    seq = cfg.doc.get("playlist_mixes") or []
    names = [str(m.get("name")) for m in seq if isinstance(m, dict)]
    if old not in names:
        return "missing"
    if new in names and new != old:
        return "duplicate"
    if not dry_run:
        for m in seq:
            if isinstance(m, dict) and str(m.get("name")) == old:
                m["name"] = dq(new)
        _mark_dirty(cfg)
    return "renamed"


def order_playlist_mixes(cfg: Config, names: list[str], dry_run: bool = False) -> str:
    """再生リストの組み合わせを names の順に並べる（names にないものは、元の順で後ろに）。"ordered" / "unchanged"。"""
    seq = cfg.doc.get("playlist_mixes")
    if not isinstance(seq, CommentedSeq) or not seq:
        return "unchanged"
    rank = {n: k for k, n in enumerate(names)}
    items = list(seq)
    new = sorted(items, key=lambda m: (rank.get(str(m.get("name")) if isinstance(m, dict) else None, len(rank)),
                                      items.index(m)))
    if [id(m) for m in new] == [id(m) for m in items]:
        return "unchanged"
    if not dry_run:
        seq[:] = new
        _mark_dirty(cfg)
    return "ordered"


def _mark_dirty(cfg: Config) -> None:
    from .store import _plain_tree
    cfg.raw = _plain_tree(cfg.doc)
    cfg.dirty = True
