"""config.yaml を新しい書き方に移す。

    uv run python -m ytpl.migrate [--config config.yaml] [--dry-run]

いまは、playlist_mixes（再生リストの組み合わせ）を mixlists（オリジナルミックスリスト）に移す。
組み合わせは、再生リストだけを指定したオリジナルミックスリストになる（同じ名前がすでに mixlists にあれば、そちらを残す）。
毎日の同期でも同じ移行をするので、実行しなくても次の同期で移る。
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from . import fmt, mixlists
from .store import Config


def migrate(cfg: Config) -> list[str]:
    """移したものの説明を返す（何もなければ空）。保存はしない。"""
    notes = []
    if cfg.doc.get("playlist_mixes") is not None:
        moved = mixlists.migrate_playlist_mixes(cfg)
        notes.append("playlist_mixes を mixlists に移しました" + (f"（{'、'.join(moved)}）" if moved else "（中身なし）"))
    return notes


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="python -m ytpl.migrate", description=__doc__.splitlines()[0])
    ap.add_argument("--config", default="config.yaml")
    ap.add_argument("--dry-run", action="store_true", help="書き換えずに、何をするかだけ表示する")
    a = ap.parse_args(argv)
    path = Path(a.config)
    cfg = Config(path)
    notes = migrate(cfg)
    if not notes:
        print("移すものはありません")
        return 0
    for n in notes:
        print(("（dry-run）" if a.dry_run else "") + n)
    if not a.dry_run:
        cfg.save()
        fmt.format_file(path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
