"""分類ルール：どの動画がどの再生リストに入るべきか。

動画数が多くても軽く動くように、動画ごとの正規化文字列・曲キー・概要欄の
@ハンドル/チャンネルIDは Index で1回だけ計算し、チャンネル別・参照先別の
逆引き表から集合演算で振り分け先を求める。
"""
from __future__ import annotations

import re
import unicodedata
from collections import defaultdict
from dataclasses import dataclass, field
from functools import lru_cache

from . import titles
from .store import Config

# ==========================================================================
# 文字列ユーティリティ
# ==========================================================================


def nfkc(s: str | None) -> str:
    return unicodedata.normalize("NFKC", s or "").lower()


def nz(s: str | None) -> str:
    """比較用正規化：全角半角・大小文字・空白記号を無視。"""
    return re.sub(r"[\W_]+", "", nfkc(s))


@lru_cache(maxsize=None)
def _kw_re(keywords: tuple) -> re.Pattern | None:
    parts = sorted({re.escape(nfkc(k)) for k in keywords if nfkc(k)}, key=len, reverse=True)
    return re.compile("|".join(parts)) if parts else None


def has_keyword(text_nfkc: str, keywords) -> bool:
    """text_nfkc は nfkc() 済みの文字列。キーワード群は1本の正規表現にまとめてキャッシュ。"""
    r = _kw_re(tuple(keywords or ()))
    return bool(r and r.search(text_nfkc))


def alias_keys(aliases) -> list[str]:
    return [k for k in (nz(a) for a in aliases or []) if len(k) >= 2]


MASK = "\x00"


def mask(text: str, ignore_keys) -> str:
    """誤判定語（ignore_words。nz() 済み）の部分を伏せる。長い語から順に伏せるので、
    「ダーリンダンス」を伏せたあとに残った「ダーリン」だけが一致の対象になる。"""
    for k in sorted(set(ignore_keys or ()), key=len, reverse=True):
        if k:
            text = text.replace(k, MASK)
    return text


# ==========================================================================
# 曲の判定と、同一曲・同一バージョンの判定
# ==========================================================================
# インスト・オフボーカル・カラオケ音源（既定ではどの再生リストにも入れない。include_off_vocal で含める）
OFF_VOCAL_RE = re.compile(
    r"instrumental|\binst\b\.?|off[\s_-]?vocal|オフボーカル|オフボ(?![ァ-ヶー])|karaoke|カラオケ|backing track", re.I)


def is_off_vocal(title: str | None) -> bool:
    return bool(OFF_VOCAL_RE.search(unicodedata.normalize("NFKC", title or "")))


# 曲名のキーを作るときに、オフボーカルの表記を前後の区切り（「 -instrumental-」の - など）ごと取り除く。
# 通常版と同じ曲として扱うため（「曲名 -instrumental-」が「曲名instrumental」にならないように）
OFF_VOCAL_STRIP_RE = re.compile(
    r"[\s\-‐–—~〜_]*(?:" + OFF_VOCAL_RE.pattern + r")(?:\s*ver(?:sion)?\.?)?[\s\-‐–—~〜_]*", re.I)


def strip_off_vocal(title: str | None) -> str:
    t = unicodedata.normalize("NFKC", title or "")
    return OFF_VOCAL_STRIP_RE.sub(" ", t).strip() if OFF_VOCAL_RE.search(t) else t


# メンバー限定の動画（API に公開の項目がないため、タイトルの表記と、取れればメンバー限定一覧 UUMO… で見分ける）
MEMBERS_RE = re.compile(r"メン限|メンバー限定|メンバーシップ限定|メンバー先行|members?[\s-]*only|membership[\s-]*only", re.I)
# メンバー限定の先行公開（いずれ一般公開されるので、メンバーシップに入っていても入れない）
EARLY_ACCESS_RE = re.compile(r"先行公開|先行配信|先行視聴|先行解禁|メンバー先行|メン限先行|early[\s-]*access", re.I)


def is_members_only(v: dict) -> bool:
    return bool(v.get("members")) or bool(MEMBERS_RE.search(unicodedata.normalize("NFKC", v.get("title") or "")))


def is_early_access(v: dict) -> bool:
    return bool(EARLY_ACCESS_RE.search(unicodedata.normalize("NFKC", v.get("title") or "")))


def member_channels(cfg: Config) -> set[str]:
    """membership: true の項目のチャンネル（メンバー限定の動画も扱う）。"""
    out = set()
    for _, _, _, e in tier_entries(cfg):
        if e.get("membership") is True:
            out |= set(ids(e.get("channels")))
    return out


# カバー・歌ってみたの表記（TOPIC音源の重複判定で、本人の公式の動画とカバーを区別するため）
COVER_RE = re.compile(r"cover|covered|カバー|歌ってみた|弾いてみた|うたってみた", re.I)
# 「feat. 名前」「ft. 名前」「× 名前」などのクレジット
FEAT_RE = re.compile(r"(?:feat\.?|ft\.|featuring|with|×|x\s)\s*([^/|()\[\]【】「」『』]+)", re.I)


def is_music(v: dict, mcfg: dict) -> bool:
    title = nfkc(v.get("title"))
    if has_keyword(title, mcfg["exclude_keywords"]):
        return False
    if v.get("live") in ("live", "upcoming"):
        return False
    d = v.get("duration")
    if d is not None and (d < mcfg["min_seconds"] or d > mcfg["max_seconds"]):
        return False
    return str(v.get("category")) in {str(c) for c in mcfg["categories"]} \
        or has_keyword(title, mcfg["include_keywords"])


def extract_song_title(title: str, artists: set[str] = frozenset()) -> str:
    """動画タイトルから曲名らしい部分を取り出す（titles.segments の先頭）。"""
    segs = titles.segments(title, artists)
    return segs[0][1] if segs else unicodedata.normalize("NFKC", title or "").strip()


VERSION_RE = re.compile(
    r"remix|re-mix|リミックス|\bver\b|\bversion\b|バージョン|\bedit\b|acoustic|アコースティック|"
    r"\blive\b|ライブ|piano|ピアノ|orchestra|オーケストラ|self\s?cover|セルフカバー|弾き語り|"
    r"arrange|アレンジ|\benglish\b|英語|\bjapanese\b|日本語|tv\s?size|extended|sped\s?up|slowed|"
    r"nightcore|\bdemo\b|re-?recorded|再録", re.I)
NOT_VERSION_RE = re.compile(r"official|music video|\bmv\b|\bpv\b|lyric|リリック|歌ってみた|cover\b|covered", re.I)


def version_tag(title: str) -> str:
    """リミックス・別バージョンを区別するためのタグ（通常版は空文字）。"""
    t = unicodedata.normalize("NFKC", title or "")
    base = nz(extract_song_title(title))
    segs = [a or b or c for a, b, c in re.findall(r"【([^】]*)】|\[([^\]]*)\]|\(([^)]*)\)", t)]
    rest = re.sub(r"【[^】]*】|\[[^\]]*\]|\([^)]*\)", " ", t)
    segs += re.split(r"\s*[/|]\s*|\s+-\s+|\s*[~〜]\s*", rest)
    tags = set()   # オフボーカル表記はバージョンに含めない（通常版と同じ曲として扱う）
    for s in segs:
        s = OFF_VOCAL_RE.sub(" ", s)
        if VERSION_RE.search(s) and not (NOT_VERSION_RE.search(s) and not re.search(r"remix|ver\b|version", s, re.I)):
            tag = nz(s).replace(base, "") if base else nz(s)
            tag = re.sub(r"(official|musicvideo|mv)", "", tag)
            tag = re.sub(r"version|バージョン", "ver", tag)
            if tag:
                tags.add(tag)
    return "+".join(sorted(tags))


def is_art_track(v: dict) -> bool:
    """YouTube が自動生成した音源（TOPICチャンネル等）。"""
    return nfkc(v.get("description")).lstrip().startswith("provided to youtube by") \
        or (v.get("channel_title") or "").endswith(" - Topic")


def song_key(v: dict, artists: set[str] = frozenset()) -> tuple[str, str]:
    """重複判定に使う (曲名, バージョン)。曲名はアーティスト名の部分を除いた候補をつなげたもの。"""
    segs = titles.segments(strip_off_vocal(v.get("title")), artists | {titles.artist_key(v.get("channel_title"))})
    base = "|".join(k for k, _ in segs) or nz(v.get("title"))
    return base, version_tag(v.get("title") or "")


def known_artists(cfg: Config) -> set[str]:
    """設定に書かれたアーティスト名・チャンネル名（タイトルからアーティスト名の部分を除くのに使う）。"""
    names: list = []
    for _, _, _, e in tier_entries(cfg):
        names += [e.get("name")] + list(e.get("aliases") or [])
        names += [r.get("name") for r in e.get("channels") or [] if isinstance(r, dict)]
        for sp in e.get("specials") or []:
            for fld in ("published_by", "mentions"):
                names += [r.get("name") if isinstance(r, dict) else r for r in sp.get(fld) or []]
            names += list(sp.get("mention_aliases") or [])
    for s in cfg.songs():
        names += [r.get("name") if isinstance(r, dict) else r for r in s.get("official_channels") or []]
        names += list(s.get("original_artists") or [])
    return {k for k in (titles.artist_key(n) for n in names if isinstance(n, str)) if len(k) >= 2}


MV_RE = re.compile(r"\bmv\b|\bpv\b|music video|ミュージックビデオ")


# ==========================================================================
# 設定の読み出し（チャンネル・再生リストは {id, name} の組）
# ==========================================================================
TIERS = (("top_favorites", "top"), ("favorites", "favorite"), ("occasional", "occasional"))
ROLE_ORDER = ["top", "favorite", "occasional", "official", "source"]
# システムが使う決まった再生リスト（unsorted と misc は、id がなければ自動で作る）
#   unsorted: 未仕分け（追加だけ）/ misc: その他の曲（人が入れる）
#   rejected: 提案を却下（旧方式。今は Worker の画面で却下する。config.yaml に書いた場合だけ読む。自動では作らない）
#   skip: 管理しない曲（どの再生リストにも入れないと決めた曲を人が入れる。中身は同期のたびに data/skipped.yaml に
#         記録するので、記録の確認後は空にしてよい。ミックス・提案・未仕分けの対象から外す）
DEFAULT_NAMES = {"unsorted": "未仕分け", "misc": "その他の曲", "rejected": "提案を却下", "skip": "管理しない曲"}
# 曲の置き場所として数えない決まった再生リスト（仕分け済み・ミックス・要確認のチャンネルの判断に使わない）
UNMANAGED_FIXED = ("rejected", "skip")


def ids(refs) -> list[str]:
    """{id, name} オブジェクトのリストからIDを取り出す（3分類の channels 用。名前による指定は不可）。"""
    return [r["id"] for r in refs or [] if isinstance(r, dict) and r.get("id")]


def entry_channels(cfg: Config) -> dict[str, list[str]]:
    """3分類の項目の name -> その項目の channels のID。"""
    out: dict[str, list[str]] = {}
    for _, _, _, e in tier_entries(cfg):
        if isinstance(e.get("name"), str):
            out.setdefault(e["name"], ids(e.get("channels")))
    return out


def chan_ids(cfg: Config, refs) -> list[str]:
    """チャンネル指定のリストをIDに展開する。

    要素は {id, name} オブジェクト、または3分類の項目の name（文字列）。name の場合は、
    その項目の channels（本人・サブ・TOPIC）すべてを指す。
    """
    by_name = entry_channels(cfg)
    out: list[str] = []
    for r in refs or []:
        if isinstance(r, dict) and r.get("id"):
            out.append(r["id"])
        elif isinstance(r, str):
            out += by_name.get(r, [])
    return list(dict.fromkeys(out))


def tier_entries(cfg: Config):
    """(セクション名, 分類, 位置, 項目)"""
    for key, tier in TIERS:
        for i, e in enumerate(cfg.list(key)):
            yield key, tier, i, e


@dataclass
class PL:
    """再生リストの指定。id がなければ name で新規作成し、作ったIDを config.yaml の path の位置に書き込む。"""
    key: str
    name: str
    id: str | None
    auto: bool
    path: tuple
    creatable: bool = True


def _pl(ref: dict | None, key: str, auto: bool, path: tuple, creatable=True) -> PL | None:
    if not ref:
        return None
    return PL(key=key, name=ref.get("name") or key, id=ref.get("id"), auto=auto, path=path, creatable=creatable)


def fixed_playlists(cfg: Config) -> dict[str, PL]:
    """「未仕分け」と「その他の曲」。"""
    ps = cfg.raw.get("playlists") or {}
    return {k: _pl({"name": DEFAULT_NAMES[k], **(ps.get(k) or {})}, k, True, ("playlists", k),
                   creatable=(k != "rejected" or bool(ps.get(k)))) for k in DEFAULT_NAMES}


def unmanaged_fixed_ids(cfg: Config) -> set[str]:
    """「提案を却下」「管理しない曲」の再生リストID（曲の置き場所としては数えない）。"""
    fixed = fixed_playlists(cfg)
    return {fixed[k].id for k in UNMANAGED_FIXED if fixed[k].id}


def declared_playlists(cfg: Config) -> list[PL]:
    """config.yaml に書かれた再生リスト（読み取りなしで分かるもの）。other.playlist は作成しないので creatable=False。"""
    out = list(fixed_playlists(cfg).values())
    for key, tier, i, e in tier_entries(cfg):
        for j, sp in enumerate(e.get("specials") or []):
            if sp.get("playlist"):
                out.append(_pl(sp["playlist"], f"special:{key}:{i}:{j}", sp.get("auto", True),
                               (key, i, "specials", j, "playlist")))
        if e.get("playlist"):
            out.append(_pl(e["playlist"], f"own:{key}:{i}", e.get("auto", tier == "top"), (key, i, "playlist")))
        op = (e.get("other") or {}).get("playlist")
        if op:
            out.append(_pl(op, f"other:{key}:{i}", False, (key, i, "other", "playlist"), creatable=False))
    for i, s in enumerate(cfg.songs()):
        out.append(_pl({"name": s.get("name") or f"songs[{i}]", **(s.get("playlist") or {})}, f"song:{i}", True,
                       ("songs", i, "playlist")))
    return [p for p in out if p]


def ignored_playlist_ids(cfg: Config) -> set[str]:
    return {r["id"] for r in cfg.list("ignore_playlists") if isinstance(r, dict) and r.get("id")}


def channel_roles(cfg: Config) -> dict[str, dict]:
    roles: dict[str, dict] = {}

    def put(cid, role, name):
        cur = roles.get(cid)
        if cur is None or ROLE_ORDER.index(role) < ROLE_ORDER.index(cur["role"]):
            roles[cid] = {"role": role, "name": name}

    for _, tier, _, e in tier_entries(cfg):
        for cid in ids(e.get("channels")):
            put(cid, tier, e["name"])
    for s in cfg.songs():
        for cid in chan_ids(cfg, s.get("official_channels")):
            put(cid, "official", s["name"])
    for _, _, _, e in tier_entries(cfg):
        for sp in e.get("specials") or []:
            for cid in chan_ids(cfg, sp.get("published_by")):
                put(cid, "source", (sp.get("playlist") or {}).get("name"))
    return roles


def entity_map(cfg: Config) -> dict[str, str]:
    """チャンネルID -> 同一アーティストのまとまり（1項目の channels は同一人物：本人・サブ・TOPIC）。"""
    ent = {}
    for key, _, _, e in tier_entries(cfg):
        for cid in ids(e.get("channels")):
            ent.setdefault(cid, f"{key}:{e['name']}")
    return ent


def handle_channel_ids(cfg: Config) -> set[str]:
    """@ハンドルを調べる必要のあるチャンネル。"""
    out = set()
    for _, _, _, e in tier_entries(cfg):
        out |= set(ids(e.get("channels")))
        for sp in e.get("specials") or []:
            out |= set(chan_ids(cfg, sp.get("mentions")))
    for s in cfg.songs():
        out |= set(chan_ids(cfg, s.get("official_channels")))   # 原曲の手がかり（概要欄の @ハンドル）
    return out


def ref_tokens(channel_ids, handles: dict | None) -> set[str]:
    """チャンネルを指す文字列（チャンネルIDと@ハンドル、小文字化）。

    handles はチャンネルID -> @ハンドル、または @ハンドルのリスト（今のものと過去のもの）。
    """
    toks = set()
    for cid in channel_ids or []:
        toks.add(cid.lower())
        hs = (handles or {}).get(cid) or []
        for h in [hs] if isinstance(hs, str) else hs:
            if h:
                toks.add(nfkc(h if h.startswith("@") else "@" + h))
    return toks


# ==========================================================================
# 設定の検証
# ==========================================================================
UC_RE = re.compile(r"^UC[0-9A-Za-z_-]{22}$")
PL_RE = re.compile(r"^(PL|FL|OL|LL|UU|RD)[0-9A-Za-z_-]+$")

LEGACY_ENTRY = {
    "channel_ids": "channels", "playlist_id": "playlist", "own": "playlist",
    "other_playlist": "other.playlist", "other_playlist_id": "other.playlist", "other_auto": "（廃止：「その他○○」は常に未仕分け経由）",
    "other_include_video_ids": "other.include_video_ids", "other_exclude_video_ids": "other.exclude_video_ids",
    "other_exclude_keywords": "other.exclude_keywords",
}
LEGACY_SPECIAL = {"partner_channel_ids": "mentions", "partner_aliases": "mention_aliases",
                  "playlist_id": "playlist", "channel_ids": "published_by"}
LEGACY_SONG = {"title": "name", "official_channel_ids": "official_channels", "playlist_id": "playlist"}
LEGACY_TOP = {"combos": "各チャンネル項目の specials", "titles": "再生リストを {id, name} で直接書く",
              "unsorted": "playlists.unsorted（「未仕分け」からは削除しません）"}


def validate(cfg: Config) -> list[str]:
    errors = [f"文字列はダブルクオートで囲んでください: {q}" for q in cfg.quote_errors]

    def legacy(obj, table, where):
        for old, new in table.items():
            if isinstance(obj, dict) and old in obj:
                errors.append(f"{where}{old} は廃止されました → {new}")

    names = [e.get("name") for _, _, _, e in tier_entries(cfg)]
    dup = sorted({n for n in names if isinstance(n, str) and names.count(n) > 1})
    for n in dup:
        errors.append(f"3分類の name「{n}」が重複しています（name は一意にしてください）")
    known_names = set(entry_channels(cfg))

    def check_channels(refs, where, required=False, allow_names=True):
        if required and not refs:
            errors.append(f"{where}: チャンネルがありません")
        if refs is not None and not isinstance(refs, list):
            errors.append(f"{where}: リストで書いてください")
            return
        for i, r in enumerate(refs or []):
            if isinstance(r, str):
                if not allow_names:
                    errors.append(f"{where}[{i}]: ここでは名前による指定はできません。{{id, name}} で書いてください: {r}")
                elif r not in known_names:
                    errors.append(f"{where}[{i}]: 「{r}」という name の項目が3分類にありません")
                continue
            if not isinstance(r, dict) or not r.get("id") or not r.get("name"):
                errors.append(f"{where}[{i}]: チャンネルは id と name の両方が必要です")
            elif not UC_RE.match(r["id"]):
                errors.append(f"{where}[{i}]: チャンネルIDの形式が違います（UC で始まる24文字）: {r['id']}")

    def str_list(v, where):
        if v is not None and (not isinstance(v, list) or not all(isinstance(x, str) for x in v)):
            errors.append(f"{where}: 文字列のリストで書いてください")

    def check_pl(ref, where, need_id=False):
        if ref is None:
            return
        if not isinstance(ref, dict) or not ref.get("name"):
            errors.append(f"{where}: 再生リストは name が必要です（id は任意）")
            return
        if need_id and not ref.get("id"):
            errors.append(f"{where}: id が必要です（id があるときだけ「その他○○」を扱います）")
        if ref.get("id") and not PL_RE.match(ref["id"]):
            errors.append(f"{where}: 再生リストIDの形式が違います: {ref['id']}")

    legacy(cfg.raw, LEGACY_TOP, "")
    ign = cfg.raw.get("ignore_playlists")
    if ign is not None and not isinstance(ign, list):
        errors.append("ignore_playlists: リストで書いてください")
    for i, r in enumerate(ign or []):
        if not isinstance(r, dict) or not r.get("id") or not r.get("name"):
            errors.append(f"ignore_playlists[{i}]: 再生リストは id と name の両方が必要です")
        elif not PL_RE.match(r["id"]):
            errors.append(f"ignore_playlists[{i}]: 再生リストIDの形式が違います: {r['id']}")
    hand = cfg.raw.get("hand_add")
    if hand is not None:
        if not isinstance(hand, dict):
            errors.append("hand_add: {mode, playlists} の形で書いてください")
        else:
            if hand.get("mode") is not None and hand.get("mode") not in ("overflow", "always", "never"):
                errors.append("hand_add.mode: overflow / always / never のどれかです")
            pls = hand.get("playlists")
            if pls is not None and (not isinstance(pls, list) or not all(isinstance(x, str) for x in pls)):
                errors.append("hand_add.playlists: 文字列のリスト（\"unsorted\"・\"misc\" か再生リストの name）で書いてください")
    # 監視しないが、管理対象の再生リストに入っていてよいチャンネル（{id, name} のリスト）
    check_channels(cfg.raw.get("ignore_channels"), "ignore_channels", allow_names=False)
    ignored = ignored_playlist_ids(cfg)
    if ignored:
        for pl in declared_playlists(cfg):
            if pl.id in ignored:
                errors.append(f"再生リスト {pl.id}（{pl.name}）は ignore_playlists にあるため、ほかの場所では使えません")
    for kind in DEFAULT_NAMES:
        check_pl((cfg.raw.get("playlists") or {}).get(kind), f"playlists.{kind}")
    for key, _, i, e in tier_entries(cfg):
        w = f"{key}[{i}]「{e.get('name')}」"
        legacy(e, LEGACY_ENTRY, f"{w}.")
        if not e.get("name"):
            errors.append(f"{w}: name がありません")
        check_channels(e.get("channels"), f"{w}.channels", required=True, allow_names=False)
        check_pl(e.get("playlist"), f"{w}.playlist")
        other = e.get("other")
        if other is not None:
            if not isinstance(other, dict) or "playlist" not in other:
                errors.append(f"{w}.other: playlist がありません")
            else:
                check_pl(other.get("playlist"), f"{w}.other.playlist", need_id=True)
                check_channels(other.get("exclude_channels"), f"{w}.other.exclude_channels")
        str_list(e.get("ignore_words"), f"{w}.ignore_words")
        if "membership" in e and not isinstance(e.get("membership"), bool):
            errors.append(f"{w}.membership: true か false で書いてください")
        for j, sp in enumerate(e.get("specials") or []):
            ws = f"{w}.specials[{j}]"
            legacy(sp, LEGACY_SPECIAL, f"{ws}.")
            if not sp.get("playlist"):
                errors.append(f"{ws}: playlist がありません")
            check_pl(sp.get("playlist"), f"{ws}.playlist")
            check_channels(sp.get("published_by"), f"{ws}.published_by")
            check_channels(sp.get("mentions"), f"{ws}.mentions")
    for i, s in enumerate(cfg.list("songs")):
        w = f"songs[{i}]「{s.get('name')}」"
        legacy(s, LEGACY_SONG, f"{w}.")
        if not s.get("name"):
            errors.append(f"{w}: name がありません")
        check_pl(s.get("playlist"), f"{w}.playlist")
        check_channels(s.get("official_channels"), f"{w}.official_channels")
        str_list(s.get("original_artists"), f"{w}.original_artists")
        str_list(s.get("ignore_words"), f"{w}.ignore_words")
    combo_names = []
    for i, m in enumerate(cfg.list("playlist_mixes")):
        w = f"playlist_mixes[{i}]「{m.get('name') if isinstance(m, dict) else m}」"
        if not isinstance(m, dict) or not str(m.get("name") or "").strip():
            errors.append(f"{w}: name がありません")
            continue
        combo_names.append(m["name"])
        pls = m.get("playlists")
        if not isinstance(pls, list) or not pls:
            errors.append(f"{w}: playlists（再生リストの id）がありません")
            continue
        for k, p in enumerate(pls):
            if not isinstance(p, dict) or not p.get("id"):
                errors.append(f"{w}.playlists[{k}]: id がありません")
    for n in sorted({n for n in combo_names if combo_names.count(n) > 1}):
        errors.append(f"playlist_mixes の name「{n}」が重複しています")
    return errors


# ==========================================================================
# 動画索引
# ==========================================================================
HANDLE_RE = re.compile(r"@[\w.\-]+")
UCID_RE = re.compile(r"uc[0-9a-z_-]{22}")
# 概要欄の動画へのリンク（原曲の動画を示す手がかり）
VIDEO_LINK_RE = re.compile(r"(?:youtu\.be/|youtube\.com/(?:watch\?(?:[^\s]*&)?v=|shorts/|embed/|live/))([0-9a-z_-]{11})")


@dataclass
class Rec:
    v: dict
    ch: str | None
    t: str        # nfkc(タイトル)
    tz: str       # nz(タイトル)
    xz: str       # nz(タイトル＋概要欄)
    key: tuple    # (曲名, バージョン)
    segs: list    # 曲名の候補（比較用キー）。アーティスト名の部分は除いてある
    segd: list    # 曲名の候補（表示用）
    art: bool     # TOPIC等の自動生成音源
    mv: bool      # タイトルにMV表記
    off: bool     # インスト・オフボーカル
    x: str = ""   # nfkc(タイトル＋概要欄)。名前を単語の区切りで照合するため


class Index:
    def __init__(self, cfg: Config, videos):
        mcfg = cfg.section("music")
        use_desc = cfg.section("matching")["use_description"]
        ignore = set(cfg.list("ignore_video_ids"))
        self.r: dict[str, Rec] = {}
        self.by_ch: dict[str, set[str]] = defaultdict(set)
        self.by_ref: dict[str, set[str]] = defaultdict(set)
        self._grams: dict[str, set[str]] | None = None
        videos = list(videos)
        members_ok = member_channels(cfg)
        self.members_skipped: set[str] = set()
        # 既知のアーティスト名：設定の名前＋監視しているチャンネルの名前
        self.artists = known_artists(cfg) | {
            k for k in (titles.artist_key(v.get("channel_title")) for v in videos) if len(k) >= 2}
        for v in videos:
            vid = v["id"]
            if vid in ignore or not is_music(v, mcfg):
                continue
            # メンバー限定：membership: true のチャンネルの動画だけ扱う。先行公開はどの場合も扱わない
            if is_members_only(v) and (v.get("channel_id") not in members_ok or is_early_access(v)):
                self.members_skipped.add(vid)
                continue
            t = nfkc(v.get("title"))
            x = t + ("\n" + nfkc(v.get("description")) if use_desc else "")
            segs = titles.segments(strip_off_vocal(v.get("title")), self.artists | {titles.artist_key(v.get("channel_title"))})
            key = ("|".join(k for k, _ in segs) or nz(t), version_tag(v.get("title") or ""))
            rec = Rec(v, v.get("channel_id"), t, nz(t), nz(x), key, [k for k, _ in segs], [d for _, d in segs],
                      is_art_track(v), bool(MV_RE.search(t)), is_off_vocal(v.get("title")), x)
            self.r[vid] = rec
            self.by_ch[rec.ch].add(vid)
            toks = set(HANDLE_RE.findall(x)) | set(UCID_RE.findall(x)) | \
                {"v:" + m for m in VIDEO_LINK_RE.findall(x)}
            for tok in toks:
                self.by_ref[tok.rstrip(".-") if tok.startswith("@") else tok].add(vid)

    def __contains__(self, vid):
        return vid in self.r

    def channels(self, cids) -> set[str]:
        out = set()
        for c in cids or []:
            out |= self.by_ch.get(c, set())
        return out

    def mentioning(self, tokens) -> set[str]:
        out = set()
        for tok in tokens or []:
            out |= self.by_ref.get(tok, set())
        return out

    def _title_grams(self) -> dict[str, set[str]]:
        """タイトル（正規化済み）の2文字索引。曲名の部分一致を全件走査せずに引くため。"""
        if self._grams is None:
            self._grams = defaultdict(set)
            for vid, rec in self.r.items():
                for g in {rec.tz[i:i + 2] for i in range(len(rec.tz) - 1)}:
                    self._grams[g].add(vid)
        return self._grams

    def alias_hits(self, aliases, among=None, field="xz", ignore=()) -> set[str]:
        """名前の部分一致。field="tz"（タイトル）は2文字索引で候補を絞ってから確認する。
        ignore（誤判定語）の部分は伏せてから照合する。"""
        keys = alias_keys(aliases)
        if not keys:
            return set()
        ign = [k for k in alias_keys(ignore) if k not in keys]
        if field == "tz":
            grams = self._title_grams()
            out = set()
            for k in keys:
                posts = sorted((grams.get(k[i:i + 2], set()) for i in range(len(k) - 1)), key=len)
                cand = set(posts[0]).intersection(*posts[1:]) if posts else set()
                if among is not None:
                    cand &= among
                out |= {vid for vid in cand if k in mask(self.r[vid].tz, ign)}
            return out
        pool = self.r.keys() if among is None else among
        return {vid for vid in pool if any(k in mask(self.r[vid].xz, ign) for k in keys)}

    def name_hits(self, names, among=None, ignore=()) -> set[str]:
        """名前がタイトルか概要欄にある動画。英数字を含む名前は単語の途中には一致させない
        （「Ado」が「Adobe」に当たらないように。名前の途中の空白・記号の有無は問わない）。"""
        keys = [(n, nz(n)) for n in names or [] if len(nz(n)) >= 2]
        ign = [k for k in alias_keys(ignore) if k not in {k for _, k in keys}]
        pool = self.r.keys() if among is None else among
        out = set()
        for vid in pool:
            r = self.r[vid]
            xz = mask(r.xz, ign)
            for n, k in keys:
                if k in xz and (not re.search(r"[a-z0-9]", nfkc(n)) or titles.word_match(n, r.x)):
                    out.add(vid)
                    break
        return out

    def title_has(self, keywords, among) -> set[str]:
        r = _kw_re(tuple(keywords or ()))
        if not r:
            return set()
        return {vid for vid in among if r.search(self.r[vid].t)}


def dedupe(vids, idx: Index, entity_of) -> set[str]:
    """同じアーティストの同じ曲・同じバージョンは1本だけ残す。

    優先順：MV → 通常の動画 → TOPIC音源 → 本チャンネルのオフボーカル → TOPICのオフボーカル（同順位は古い順）。
    オフボーカルは通常版と同じグループなので、通常版があればオフボーカルは残らない。
    """
    best: dict[tuple, tuple] = {}
    keep = set()
    for vid in vids:
        rec = idx.r.get(vid)
        if rec is None or not rec.key[0]:
            keep.add(vid)
            continue
        g = (entity_of(rec.ch), *rec.key)
        pref = (rec.off, rec.art, not rec.mv, rec.v.get("published_at") or "9999", vid)
        if g not in best or pref < best[g]:
            best[g] = pref
    return keep | {p[-1] for p in best.values()}


def duplicate_groups(vids, idx: Index, entity_of) -> list[list[str]]:
    groups = defaultdict(list)
    for vid in vids:
        rec = idx.r.get(vid)
        if rec and rec.key[0]:
            groups[(entity_of(rec.ch), *rec.key)].append(vid)
    return [g for g in groups.values() if len(g) > 1]


# ==========================================================================
# 振り分け先の計算
# ==========================================================================
@dataclass
class Target:
    pl: PL
    auto: set = field(default_factory=set)     # 自動で追加する動画
    cand: set = field(default_factory=set)     # 「未仕分け」に仮保存して人が判断する候補
    inc: set = field(default_factory=set)      # include_video_ids（手動の指定）
    why: dict = field(default_factory=dict)    # 候補（cand）になった理由


def build_targets(cfg: Config, idx: Index, roles: dict[str, dict],
                  handles: dict[str, str] | None = None) -> list[Target]:
    do_dedupe = cfg.section("dedupe")["enabled"]
    ents = entity_map(cfg)
    tier_channels = {c for c, r in roles.items() if r["role"] in ("top", "favorite", "occasional")}
    off = {vid for vid, r in idx.r.items() if r.off}
    out: list[Target] = []
    # @ハンドル/チャンネルIDの記載で「確認できた」とみなすのは、監視しているチャンネルの動画が
    # 今の @ハンドル（またはチャンネルID）を書いている場合だけ。次のものは自動では入れず、確認に回す：
    #   ・監視していないチャンネルの動画（検索で見つけた動画など。誰でも概要欄に @ハンドルを書けるため）
    #   ・過去の @ハンドルだけで一致した動画（手放されたハンドルを他人が取っている場合があるため）
    monitored = idx.channels(roles)
    current = {c: ([h] if isinstance(h, str) else list(h)[:1]) for c, h in (handles or {}).items()}
    weak_why: dict[str, str] = {}

    def ref_split(channel_ids) -> tuple[set, set]:
        """(確認できた動画, 確認に回す動画)"""
        trusted = idx.mentioning(ref_tokens(channel_ids, current)) & monitored
        weak = idx.mentioning(ref_tokens(channel_ids, handles)) - trusted
        for v in weak:
            weak_why.setdefault(v, "監視していないチャンネルの動画（@ハンドル/IDの記載だけ）" if v not in monitored
                                else "過去の @ハンドルだけで一致")
        return trusted, weak

    def ent_of(extra=None):
        return lambda cid: (extra or {}).get(cid) or ents.get(cid) or cid

    # 通常版（オフボーカルでない版）がある「人×曲×バージョン」。オフボーカルはここにないときだけ入れる
    has_vocal = {(ents.get(r.ch) or r.ch, r.key) for r in idx.r.values() if not r.off and r.key[0]}

    def off_allowed(entity_of, extra_vocal=frozenset()):
        return {vid for vid in off
                if idx.r[vid].key[0]
                and (entity_of(idx.r[vid].ch), idx.r[vid].key) not in has_vocal
                and (entity_of(idx.r[vid].ch), idx.r[vid].key) not in extra_vocal}

    def emit(pl: PL, verified: set, unverified: set, rule: dict, entity_of=None, extra_vocal=frozenset(),
             why: dict | None = None, reason: str = "判断が必要な再生リスト"):
        """verified は pl.auto に従って自動/候補へ。unverified（名前一致のみ）は常に候補へ。"""
        inc = set(rule.get("include_video_ids") or [])
        exc = set(rule.get("exclude_video_ids") or [])
        drop = off - off_allowed(entity_of or ent_of(), extra_vocal) if rule.get("include_off_vocal") else off
        verified, unverified = verified - drop, unverified - drop
        auto = (verified if pl.auto else set()) - exc
        cand = ((set() if pl.auto else verified) | unverified) - exc - auto
        if do_dedupe:
            kept = dedupe(auto | cand, idx, entity_of or ent_of())
            auto, cand = auto & kept, cand & kept
        cand -= inc
        reasons = {v: (why or {}).get(v) or ("名前（aliases / mention_aliases）だけの一致" if v in unverified else reason)
                   for v in cand}
        out.append(Target(pl, auto | inc, cand, inc, reasons))

    for key, tier, i, e in tier_entries(cfg):
        own_ids = ids(e.get("channels"))
        own = idx.channels(own_ids)
        verified, weak = ref_split(own_ids)
        verified -= own
        weak -= own | verified
        e_ign = e.get("ignore_words") or []
        by_name = (idx.alias_hits(e.get("aliases"), ignore=e_ign) - own - verified) if e.get("aliases") else set()
        by_name |= weak

        # TOPIC音源で、別のチャンネルが出した同じ曲の公式の動画（この人がクレジットされたもの）があるものは入れない。
        # クレジットとみなすのは、監視しているチャンネルの動画で @ハンドル/ID の記載があるか、
        # タイトルの feat. 等にこの人の名前があるもの。カバー・歌ってみたは除く（同じ曲名の別の人の版と区別するため）
        names = alias_keys([e.get("name")] + list(e.get("aliases") or []))
        credited = {v for v in verified if not COVER_RE.search(idx.r[v].t)}
        for v in (by_name - weak) & monitored:
            r = idx.r[v]
            if not COVER_RE.search(r.t) and any(k and k in mask(nz(m), alias_keys(e_ign))
                                                for m in FEAT_RE.findall(r.t) for k in names):
                credited.add(v)
        official_keys = {idx.r[v].key for v in credited if not idx.r[v].art and not idx.r[v].off and idx.r[v].key[0]}
        art_dups = {v for v in own if idx.r[v].art and idx.r[v].key in official_keys}
        own = own - art_dups

        # 特別再生リスト：対象範囲のうち、書かれた条件をすべて満たすもの
        in_specials = set()
        for j, sp in enumerate(e.get("specials") or []):
            pub = chan_ids(cfg, sp.get("published_by"))
            m_ids = chan_ids(cfg, sp.get("mentions"))
            m_alias = sp.get("mention_aliases")

            def split(pool, refs_ids, aliases, base_verified=frozenset()):
                """(チャンネルで確認できた動画, 名前だけで一致した動画) に分ける。"""
                trusted, weak = ref_split(refs_ids)
                ver = (pool & set(base_verified)) | (pool & trusted)
                return ver, (idx.alias_hits(aliases, among=pool, ignore=e_ign) | (pool & weak)) - ver

            if not sp.get("require_related", True):
                # 関係の確認なし：published_by（なければ全動画）を対象に、書いた条件だけで判定
                h = idx.channels(pub) if pub else set(idx.r)
                pools = split(h, m_ids, m_alias) if (m_ids or m_alias) else (h, set())
            elif pub:
                # published_by あり：指定チャンネルの動画だけが対象。
                # 関係は mentions（既定：この人の channels）と mention_aliases（既定：この人の aliases）で確認する。
                # この人のチャンネルの動画は確認不要
                h = idx.channels(pub)
                alias = m_alias if m_alias else e.get("aliases")
                if m_ids:
                    pools = split(h, m_ids, alias)
                else:
                    pools = split(h, own_ids, alias, base_verified=own)
            else:
                # published_by なし：この人の曲（本人名義＋関係曲）が対象。名前だけの関係曲は確認待ち
                pool_v, pool_n = own | verified, by_name
                if m_ids or m_alias:
                    v1, n1 = split(pool_v, m_ids, m_alias)
                    v2, n2 = split(pool_n, m_ids, m_alias)
                    pools = (v1, n1 | v2 | n2)
                else:
                    pools = (pool_v, pool_n)
            hits = []
            for h in pools:
                if sp.get("keywords"):
                    h = idx.title_has(sp["keywords"], h)
                if sp.get("exclude_keywords"):
                    h = h - idx.title_has(sp["exclude_keywords"], h)
                hits.append(h)
            in_specials |= hits[0] | hits[1]
            pl = _pl(sp["playlist"], f"special:{key}:{i}:{j}", sp.get("auto", True), (key, i, "specials", j, "playlist"))
            emit(pl, hits[0], hits[1], sp, why=weak_why)

        if e.get("playlist"):
            pl = _pl(e["playlist"], f"own:{key}:{i}", e.get("auto", tier == "top"), (key, i, "playlist"))
            emit(pl, own, set(), e)

        # 「その他○○」：常に判断（自動では追加しない）。other.playlist.id があるときだけ扱う
        other = e.get("other") or {}
        op = other.get("playlist") or {}
        if op.get("id"):
            rest = (verified | by_name) - in_specials
            # 別名義・所属ユニットなどのチャンネル（この人の関係曲として「その他○○」には出さない）
            rest -= idx.channels(chan_ids(cfg, other.get("exclude_channels")))
            if other.get("exclude_keywords"):
                rest -= idx.title_has(other["exclude_keywords"], rest)
            pl = _pl(op, f"other:{key}:{i}", False, (key, i, "other", "playlist"), creatable=False)
            emit(pl, rest, set(), other,
                 why={v: weak_why.get(v) or "名前（aliases）だけの一致" for v in by_name},
                 reason="「その他○○」の関係曲（常に確認）")

    # お気に入りの曲：公式＋登録チャンネルのカバー
    #   完全一致（曲名の候補が曲名と同じ）で、原曲の手がかりがある → 自動
    #   完全一致でも手がかりがない、または部分一致 → 確認（新曲は「未仕分け」へ）
    #   手がかり：公式チャンネルの動画、公式チャンネルの @ハンドル/ID・公式の動画へのリンク・original_artists の名前が
    #   タイトルか概要欄にある。official_channels も original_artists もない曲は、完全一致だけで自動
    song_keys = [alias_keys(list(x.get("aliases") or []) or [x["name"]]) for x in cfg.songs()]
    for i, s in enumerate(cfg.songs()):
        official = set(chan_ids(cfg, s.get("official_channels")))
        pool = idx.channels(tier_channels | official)
        names = list(s.get("aliases") or []) or [s["name"]]
        keys = alias_keys(names)
        # 誤判定語：書いたもの（ignore_words）＋この曲名を含む、ほかのお気に入りの曲の名前
        # （「ダーリン」に対する「ダーリンダンス」など。その部分を伏せてから照合する）
        ign = alias_keys(s.get("ignore_words")) + [
            k2 for j, ks in enumerate(song_keys) if j != i for k2 in ks
            if k2 not in keys and any(k in k2 for k in keys)]
        exact, partial = set(), set()
        for vid in idx.alias_hits(names, among=pool, field="tz", ignore=ign):
            r = idx.r[vid]
            if any(k in r.segs for k in keys):
                exact.add(vid)
            elif any(titles.word_match(n, d) for n in names for d in r.segd if nz(n) in mask(nz(d), ign)):
                partial.add(vid)
        if s.get("exclude_keywords"):
            exact -= idx.title_has(s["exclude_keywords"], exact)
            partial -= idx.title_has(s["exclude_keywords"], partial)
        # 原曲のアーティスト名：original_artists に加えて、official_channels のチャンネル名も使う
        # （「- Topic」「Official」などを除いた名前。2文字以下の名前は、ほかの語に当たりやすいので自動では使わない）
        originals = list(s.get("original_artists") or []) + official_names(s, official, idx, cfg)
        if official or originals:
            off_videos = exact & idx.channels(official)
            tokens = ref_tokens(official, handles) | {"v:" + v.lower() for v in off_videos}
            evidence = off_videos | idx.mentioning(tokens) | idx.name_hits(originals, among=exact | partial,
                                                                                 ignore=s.get("ignore_words"))
            # 部分一致は、原曲の手がかりがあるときだけ確認候補にする。タイトルの並び（曲名・アーティスト名・
            # 歌った人の順番）は人によって違うので、位置では見分けられない。曲名を含む別のアーティスト名や
            # 別の曲名で当たったものは、手がかり（原曲のアーティスト名など）がないことで除く
            partial &= evidence
            auto, cand = exact & evidence, (exact - evidence) | partial
        else:
            auto, cand = exact, partial
        ref = {"name": s["name"], **(s.get("playlist") or {})}
        off_ent = {c: "official:" + s["name"] for c in official if c not in ents}
        extra = frozenset((off_ent[c], idx.r[v].key) for c in off_ent for v in idx.by_ch.get(c, ())
                          if not idx.r[v].off)
        why = {v: "曲名の部分一致" for v in partial}
        why.update({v: "原曲の手がかりなし" for v in cand - partial})
        emit(_pl(ref, f"song:{i}", True, ("songs", i, "playlist")), auto, cand, s,
             entity_of=ent_of(off_ent), extra_vocal=extra, why=why)
    return out


def channel_reason_videos(cfg: Config, ledger_docs: dict) -> dict[str, list[dict]]:
    """管理している再生リストに入っている曲を、投稿チャンネルごとに集める（要確認のチャンネルの「理由の曲」）。
    チャンネルID -> [{id, title, playlist}]（同じ動画は1回だけ）。"""
    managed = {p.id for p in declared_playlists(cfg) if p.id} - ignored_playlist_ids(cfg) - unmanaged_fixed_ids(cfg)
    out: dict[str, list[dict]] = {}
    seen: set[tuple[str, str]] = set()
    for pid, doc in ledger_docs.items():
        if pid not in managed or doc.get("deleted_since"):
            continue
        for e in (doc.get("items") or {}).values():
            ch, vid = e.get("channel_id"), e.get("video_id")
            if e.get("status") != "present" or not ch or not vid or (ch, vid) in seen:
                continue
            seen.add((ch, vid))
            out.setdefault(ch, []).append({"id": vid, "title": e.get("title") or vid, "playlist": doc.get("title") or pid})
    return out


def unlisted_channels(cfg: Config, ledger_docs: dict) -> dict[str, dict]:
    """管理対象の再生リストに入っている動画の投稿チャンネルのうち、config.yaml で監視対象にも
    ignore_channels にもなっていないもの。チャンネルID -> {id, name, where, video}（where は見つけた場所の1つ、video はその動画ID）。

    管理対象の再生リストの動画のチャンネルは、すべてどちらかに書かれている状態にするため
    （毎日の同期は ignore_channels に「# 要確認」付きで追加し、ytpl.check は警告する）。
    """
    known = set(channel_roles(cfg)) | set(chan_ids(cfg, cfg.raw.get("ignore_channels")))
    managed = {p.id for p in declared_playlists(cfg) if p.id} - ignored_playlist_ids(cfg) - unmanaged_fixed_ids(cfg)
    out: dict[str, dict] = {}
    for pid, doc in ledger_docs.items():
        if pid not in managed or doc.get("deleted_since"):
            continue
        for e in (doc.get("items") or {}).values():
            ch = e.get("channel_id")
            if e.get("status") != "present" or not ch or ch in known or ch in out:
                continue
            out[ch] = {"id": ch, "name": e.get("channel_title"), "where": f"「{doc.get('title')}」の「{e.get('title')}」",
                       "video": e.get("video_id")}
    return dict(sorted(out.items(), key=lambda kv: str(kv[1].get("name") or kv[0])))


def official_names(s: dict, official: set, idx: "Index", cfg: Config) -> list[str]:
    """お気に入りの曲の official_channels のチャンネル名（原曲のアーティスト名として使う）。

    {id, name} の name、3分類の name で書いた場合はその項目のチャンネルの name、
    取得した動画のチャンネル名。「- Topic」「Official」などを除き、3文字以上のものだけ。
    """
    raw = []
    for r in s.get("official_channels") or []:
        if isinstance(r, dict):
            raw.append(r.get("name"))
        else:
            for _, _, _, e in tier_entries(cfg):
                if e.get("name") == r:
                    raw += [c.get("name") for c in e.get("channels") or [] if isinstance(c, dict)]
    for c in official:
        for vid in list(idx.by_ch.get(c, ()))[:1]:
            raw.append(idx.r[vid].v.get("channel_title"))
    out = []
    for n in raw:
        k = titles.artist_key(n)
        if len(k) >= 3 and k not in out:
            out.append(k)
    return out


def needs_unsorted(vid: str, roles: dict, idx: Index, auto_hits: int, cand_hits: int) -> bool:
    """新着動画を「未仕分け」に仮保存すべきか（判断待ちの候補、またはどこにも自動で入らない曲）。"""
    rec = idx.r.get(vid)
    if rec is None:
        return False
    if cand_hits:
        return True
    if rec.off:
        return False  # オフボーカルは、含める設定の再生リストの候補になったときだけ
    return roles.get(rec.ch, {}).get("role") in ("favorite", "occasional") and not auto_hits


def promotion_candidates(cfg: Config, entries: list[dict], idx: Index, roles: dict) -> list[dict]:
    """昇格の候補：管理している再生リストに入っている曲のうち、本家/カバーが min_versions 曲以上ある曲
    （同じ人の同じ音源は1曲と数える）。

    entries は台帳の項目（video_id, title, channel_id, channel_title）で、数える対象の再生リストに**入っている**曲と、
    入れることが決まっていてクォータの都合でまだ入れていない曲（pending。自動の追加・画面で決めた追加・手動で追加）
    （「その他の曲」・「○○チャンネル」・「その他○○」・specials など。未仕分け・却下・お気に入りの曲は除く）。
    追加の提案の段階の曲（まだ決めていない曲）は、入るかどうか分からないので数えない。
    曲名はタイトルからアーティスト名の部分を除いて取り出し、数えるのは曲名の候補が完全に一致する動画だけ。
    """
    p = cfg.section("promotion")
    if not p["enabled"]:
        return []
    ents = entity_map(cfg)
    known = set()
    for s in cfg.songs():
        known |= set(alias_keys(list(s.get("aliases") or []) + [s["name"]]))
    ignored = set(alias_keys(p["ignore"]))

    # 入っている曲ごとに（曲名の候補, 誰の, どの音源）を決める
    rows, seen_v = [], set()
    for e in entries:
        vid = e.get("video_id")
        if not vid or vid in seen_v:
            continue
        seen_v.add(vid)
        rec = idx.r.get(vid)
        if rec is not None:
            if rec.off:
                continue   # オフボーカルは数えない
            name = rec.segd[0] if rec.segd else ""
            rows.append((name, rec.segs, ents.get(rec.ch, rec.ch), rec.key))
        else:
            # 監視していないチャンネルの動画は、台帳のタイトルから曲名を取り出す
            name = extract_song_title(e.get("title") or "", idx.artists | {titles.artist_key(e.get("channel_title"))})
            ch = e.get("channel_id") or ""
            rows.append((name, {nz(name)}, ents.get(ch, ch), vid))
    out, seen = [], set()
    for name, _, _, _ in rows:
        key = nz(name)
        if len(key) < 2 or key in seen or key in ignored or key in known or key in idx.artists:
            continue
        seen.add(key)
        count = len({(ent, k) for _, segs, ent, k in rows if key in segs})
        if count >= int(p["min_versions"]):
            out.append({"name": name, "aliases": [name], "versions": count})
    return out


def promotion_playlists(cfg: Config) -> list[PL]:
    """昇格の数に入れる再生リスト：「その他の曲」と、○○チャンネル・その他○○・specials。
    未仕分け・却下・お気に入りの曲（songs）・管理外（ignore_playlists）は入れない。"""
    ignored = ignored_playlist_ids(cfg)
    return [pl for pl in declared_playlists(cfg)
            if (pl.key == "misc" or pl.key.split(":")[0] in ("own", "other", "special")) and pl.id not in ignored]


def target_words(cfg: Config, key: str) -> list[str]:
    """提案先（Target の key）から外す手がかりになる語：その曲・チャンネル項目の exclude_keywords と ignore_words。
    設定にこの語を足したことで提案から外れた曲を、自動で「却下」にするために使う（sync の 8c）。"""
    parts = key.split(":")
    try:
        if parts[0] == "song":
            s = cfg.songs()[int(parts[1])]
            return list(s.get("exclude_keywords") or []) + list(s.get("ignore_words") or [])
        e = cfg.list(parts[1])[int(parts[2])]
    except (IndexError, ValueError):
        return []
    words = list(e.get("ignore_words") or [])
    if parts[0] == "other":
        words += list((e.get("other") or {}).get("exclude_keywords") or [])
    elif parts[0] == "special":
        try:
            words += list((e.get("specials") or [])[int(parts[3])].get("exclude_keywords") or [])
        except (IndexError, ValueError):
            pass
    return words


def target_exclude_channels(cfg: Config, key: str) -> set[str]:
    """「その他○○」（key が other:…）の other.exclude_channels のチャンネルID。ほかの提案先は空。"""
    parts = key.split(":")
    if parts[0] != "other":
        return set()
    try:
        e = cfg.list(parts[1])[int(parts[2])]
    except (IndexError, ValueError):
        return set()
    return set(chan_ids(cfg, (e.get("other") or {}).get("exclude_channels")))


def mentions_word(text: str, words) -> bool:
    """正規化した文字列で、どれかの語を含むか（全角・半角や記号の違いは問わない）。"""
    t = nz(text or "")
    return any(k and k in t for k in (nz(w) for w in words or []))
