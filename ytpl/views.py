"""再生回数の記録（data/views.yaml）。Worker の「再生リスト」画面で、人気順に並べるために使う。

管理している曲（ミックスの対象）の再生回数を、7日に1回ずつ読み直す（videos.list の statistics。50曲で1ユニット）。
毎日の差分を小さくするため、回数は上から3桁に丸めて記録する。
"""
from __future__ import annotations

from math import floor, log10
from pathlib import Path

from .store import _plain, dump_yaml, load_yaml

REFRESH_DAYS = 7


def round3(n: int) -> int:
    """上から3桁に丸める（1234567 → 1230000）。"""
    if n < 1000:
        return int(n)
    p = 10 ** (floor(log10(n)) - 2)
    return int(round(n / p) * p)


class Views:
    def __init__(self, path: Path):
        self.path = Path(path)
        data = _plain(load_yaml(self.path, {}) or {})
        self.videos: dict[str, dict] = {k: dict(v or {}) for k, v in (data.get("videos") or {}).items()}
        self.dirty = False

    def get(self, vid: str) -> int | None:
        rec = self.videos.get(vid)
        return None if rec is None else rec.get("v")

    def stale(self, ids, today: str) -> list[str]:
        """読み直す時期の曲（記録がない曲を先に、古い順）。"""
        from datetime import date, timedelta
        limit = (date.fromisoformat(today) - timedelta(days=REFRESH_DAYS)).isoformat()
        out = [v for v in ids if (self.videos.get(v) or {}).get("at", "") <= limit]
        return sorted(out, key=lambda v: ((self.videos.get(v) or {}).get("at", ""), v))

    def set(self, vid: str, count: int, today: str) -> None:
        self.videos[vid] = {"v": round3(int(count)), "at": today}
        self.dirty = True

    def save(self) -> None:
        if self.dirty or not self.path.exists():
            dump_yaml(self.path, {"videos": dict(sorted(self.videos.items()))})
