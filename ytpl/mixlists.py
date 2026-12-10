"""オリジナルミックスリスト（config.yaml の mixlists）。

ミックスAPIの「作成」画面で定義して保存する、名前付きの一時リストの作り方。開くたびに母集合を計算し、
その中から count 曲まで（最大 50 曲。重複は除く）を選んで一時リストにする。

    mixlists:
      - name: "作業用"
        count: 30                       # 省略時は 50
        playlists:                      # 再生リスト：入っている曲すべてを母集合に加える
          pick: 2                       # 省略時はすべて。指定すると、先にその数だけ再生リストをランダムに選ぶ（items の数未満）
          items:
            - {id: "PL...", name: "その他の曲"}
        channels:                       # チャンネル：そのチャンネルが公開した（管理している）曲すべてを母集合に加える
          pick: 1
          items:
            - {id: "UC...", name: "..."}
        songs:                          # 楽曲：母集合に加える
          - {id: "動画ID", title: "..."}
        required:                       # 必須楽曲：この順で先頭に置く
          pick: 2                       # 省略時はすべて。指定すると、そのうちこの数だけ（順序は保つ）
          items:
            - {id: "動画ID", title: "..."}

playlists・channels・songs・required のうち、いずれか1つは必須。
以前の playlist_mixes（再生リストの組み合わせ）は migrate_playlist_mixes で mixlists に移す（python -m ytpl.migrate）。
"""
from __future__ import annotations

import json

from ruamel.yaml.comments import CommentedMap, CommentedSeq

from .store import Config, _plain_tree, dq

MAX = 50
PARTS = ("playlists", "channels", "songs", "required")
PICKABLE = ("playlists", "channels", "required")


def _items(m: dict, part: str) -> list:
    v = m.get(part)
    if part == "songs":
        return v if isinstance(v, list) else []
    return (v.get("items") if isinstance(v, dict) else None) or []


def validate(cfg: Config) -> list[str]:
    errors: list[str] = []
    names: list[str] = []
    for i, m in enumerate(cfg.list("mixlists")):
        w = f"mixlists[{i}]「{m.get('name') if isinstance(m, dict) else m}」"
        if not isinstance(m, dict) or not str(m.get("name") or "").strip():
            errors.append(f"{w}: name がありません")
            continue
        names.append(str(m["name"]))
        unknown = set(m) - {"name", "count", *PARTS}
        if unknown:
            errors.append(f"{w}: 不明なキー {', '.join(sorted(unknown))}")
        count = m.get("count", MAX)
        if not isinstance(count, int) or isinstance(count, bool) or not 1 <= count <= MAX:
            errors.append(f"{w}.count: 1〜{MAX} の整数にしてください")
            count = MAX
        if not any(_items(m, p) for p in PARTS):
            errors.append(f"{w}: playlists・channels・songs・required のうち、いずれか1つは指定してください")
        for part in PARTS:
            v = m.get(part)
            if v is None:
                continue
            if part == "songs":
                if not isinstance(v, list):
                    errors.append(f"{w}.songs: リストにしてください")
                    continue
            elif not isinstance(v, dict) or not isinstance(v.get("items"), list):
                errors.append(f"{w}.{part}: items（リスト）を書いてください")
                continue
            items = _items(m, part)
            for k, it in enumerate(items):
                if not isinstance(it, dict) or not it.get("id"):
                    errors.append(f"{w}.{part}[{k}]: id がありません")
            if part in PICKABLE and v.get("pick") is not None:
                pick = v["pick"]
                if not isinstance(pick, int) or isinstance(pick, bool) or not 1 <= pick < len(items):
                    errors.append(f"{w}.{part}.pick: 1 以上 {len(items)}（items の数）未満の整数にしてください")
        req = _items(m, "required")
        n_req = (m.get("required") or {}).get("pick") if isinstance(m.get("required"), dict) else None
        if len(req) and (n_req if isinstance(n_req, int) else len(req)) > count:
            errors.append(f"{w}.required: 先頭に置く曲が count（{count}）より多いです")
    for n in sorted({n for n in names if names.count(n) > 1}):
        errors.append(f"mixlists の name「{n}」が重複しています")
    return errors


def export(cfg: Config, included: set[str]) -> list[dict]:
    """Worker 用（index.json の mixlists）。ID だけにし、管理していない再生リストは除く。"""
    out = []
    for m in cfg.list("mixlists"):
        if not isinstance(m, dict) or not m.get("name"):
            continue
        d: dict = {"name": str(m["name"]), "count": int(m.get("count") or MAX)}
        for part in PARTS:
            ids = [str(it["id"]) for it in _items(m, part) if isinstance(it, dict) and it.get("id")]
            if part == "playlists":
                ids = [i for i in ids if i in included]
            ids = list(dict.fromkeys(ids))
            if not ids:
                continue
            if part == "songs":
                d[part] = ids
            else:
                pick = (m.get(part) or {}).get("pick")
                d[part] = {"items": ids, **({"pick": pick} if isinstance(pick, int) and pick < len(ids) else {})}
        out.append(d)
    return out


def _node(name: str, definition: dict, names: dict[str, str]) -> CommentedMap:
    """D1 の定義（{count, playlists: {items: [ID], pick}, channels: {items: [{id, name}], pick}, songs: [{id, title}],
    required: {items: [{id, title}], pick}}）から config.yaml の項目を作る。names は再生リストID -> 名前。"""
    node = CommentedMap()
    node["name"] = dq(name)
    count = definition.get("count")
    if isinstance(count, int) and 1 <= count < MAX:
        node["count"] = count

    def flow(pairs):
        m = CommentedMap((k, dq(str(v))) for k, v in pairs)
        m.fa.set_flow_style()
        return m

    for part in PARTS:
        v = definition.get(part)
        if not v:
            continue
        raw = v if part == "songs" else v.get("items") or []
        seq = CommentedSeq()
        for it in raw:
            if part == "playlists":
                pid = it if isinstance(it, str) else it.get("id")
                if pid in names:
                    seq.append(flow([("id", pid), ("name", names[pid])]))
            elif isinstance(it, dict) and it.get("id"):
                label = "name" if part == "channels" else "title"
                seq.append(flow([("id", it["id"]), (label, it.get(label) or it["id"])]))
        if not seq:
            continue
        if part == "songs":
            node[part] = seq
        else:
            sub = CommentedMap()
            pick = v.get("pick")
            if isinstance(pick, int) and 1 <= pick < len(seq):
                sub["pick"] = pick
            sub["items"] = seq
            node[part] = sub
    return node


def _seq(cfg: Config, create: bool) -> CommentedSeq | None:
    seq = cfg.doc.get("mixlists")
    if isinstance(seq, CommentedSeq):
        return seq
    if not create:
        return None
    seq = CommentedSeq(list(seq or []))
    cfg.doc["mixlists"] = seq
    return seq


def _dirty(cfg: Config) -> None:
    cfg.raw = _plain_tree(cfg.doc)
    cfg.dirty = True


def save(cfg: Config, name: str, definition: dict | None, names: dict[str, str], dry_run: bool = False) -> str:
    """保存・上書き（definition が None なら削除）。"saved" / "updated" / "deleted" / "missing" / "invalid"。"""
    seq = _seq(cfg, create=definition is not None and not dry_run)
    idx = next((i for i, m in enumerate(seq or []) if isinstance(m, dict) and str(m.get("name")) == name), None)
    if definition is None:
        if idx is None:
            return "missing"
        if not dry_run:
            del seq[idx]
            _dirty(cfg)
        return "deleted"
    node = _node(name, definition, names)
    if not any(p in node for p in PARTS):
        return "invalid"
    if not dry_run:
        if idx is None:
            seq.append(node)
        else:
            seq[idx] = node
        _dirty(cfg)
    return "saved" if idx is None else "updated"


def rename(cfg: Config, old: str, new: str, dry_run: bool = False) -> str:
    seq = _seq(cfg, create=False) or []
    names = [str(m.get("name")) for m in seq if isinstance(m, dict)]
    if old not in names:
        return "missing"
    if new in names and new != old:
        return "duplicate"
    if not dry_run:
        for m in seq:
            if isinstance(m, dict) and str(m.get("name")) == old:
                m["name"] = dq(new)
        _dirty(cfg)
    return "renamed"


def order(cfg: Config, names: list[str], dry_run: bool = False) -> str:
    seq = _seq(cfg, create=False)
    if not seq:
        return "unchanged"
    rank = {n: k for k, n in enumerate(names)}
    items = list(seq)
    new = sorted(items, key=lambda m: (rank.get(str(m.get("name")) if isinstance(m, dict) else None, len(rank)),
                                      items.index(m)))
    if [id(m) for m in new] == [id(m) for m in items]:
        return "unchanged"
    if not dry_run:
        seq[:] = new
        _dirty(cfg)
    return "ordered"


def migrate_playlist_mixes(cfg: Config) -> list[str]:
    """以前の playlist_mixes（再生リストの組み合わせ）を mixlists に移す（保存はしない）。移した名前を返す。
    同じ名前が mixlists にあれば、そちらを残す。"""
    old = cfg.doc.get("playlist_mixes")
    if old is None:
        return []
    seq = _seq(cfg, create=True)
    have = {str(m.get("name")) for m in seq if isinstance(m, dict)}
    moved = []
    for m in old or []:
        if not isinstance(m, dict) or not m.get("name") or str(m["name"]) in have:
            continue
        pls = [p for p in m.get("playlists") or [] if isinstance(p, dict) and p.get("id")]
        if not pls:
            continue
        node = _node(str(m["name"]), {"playlists": {"items": [p["id"] for p in pls]}},
                     {str(p["id"]): str(p.get("name") or p["id"]) for p in pls})
        seq.append(node)
        moved.append(str(m["name"]))
    del cfg.doc["playlist_mixes"]
    _dirty(cfg)
    return moved


def definition_of(rec: dict) -> dict | None:
    """D1 の記録（dest は定義の JSON）から定義を読む。"""
    try:
        d = json.loads(rec.get("dest") or "")
    except ValueError:
        return None
    return d if isinstance(d, dict) else None
