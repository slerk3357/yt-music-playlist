"""「管理しない曲」の記録（data/skipped.yaml）。

どの再生リストにも入れないと決めた曲。利用者は YouTube の「管理しない曲」の再生リストに入れるか、
ミックスAPI（Worker）の「追加の提案」「手で追加」の画面で「管理しない」を選ぶ。
毎日の同期は、その再生リストの中身をすべてここに記録する（記録は消えない）。記録した曲は、
追加の提案・未仕分けへの追加・手で追加・自動の追加の対象から外す。

再生リストの中身を記録した日時（checked_at）を Worker に出す。その時点までに入っていた曲は記録済みなので、
利用者は再生リストを空にしてよい（このシステムは再生リストから曲を消さない）。

記録したあとで、管理している再生リスト（「未仕分け」以外）に新しく入れた曲は、気が変わったものとして記録から外す。
"""
from __future__ import annotations

from pathlib import Path

from .store import _plain, dump_yaml, load_yaml


class Skipped:
    def __init__(self, path: Path):
        self.path = Path(path)
        data = _plain(load_yaml(self.path, {}) or {})
        self.videos: dict[str, dict] = {k: dict(v or {}) for k, v in (data.get("videos") or {}).items()}
        self.checked_at: str | None = data.get("checked_at")
        self.checked_count: int = int(data.get("checked_count") or 0)

    def __contains__(self, vid: str) -> bool:
        return vid in self.videos

    def ids(self) -> set[str]:
        return set(self.videos)

    def add(self, vid: str, since: str, *, title=None, channel=None, by: str = "playlist") -> bool:
        """記録する。新しく記録したら True。"""
        if vid in self.videos:
            return False
        self.videos[vid] = {k: v for k, v in {"title": title, "channel": channel, "since": since, "by": by}.items()
                            if v is not None}
        return True

    def record_playlist(self, entries: list[dict], at: str, today: str) -> list[str]:
        """再生リストの今の中身（台帳の present の項目）をすべて記録し、確認した日時を残す。新しく記録した動画IDを返す。"""
        new = [e["video_id"] for e in entries
               if self.add(e["video_id"], today, title=e.get("title"), channel=e.get("channel_title"))]
        self.checked_at = at
        self.checked_count = len(entries)
        return new

    def remove(self, vid: str) -> dict | None:
        return self.videos.pop(vid, None)

    def info(self, pid: str | None, name: str) -> dict:
        """Worker 用（suggestions.json の "skip"）。checked_count は確認したときに再生リストに入っていた曲数。"""
        return {"id": pid, "name": name, "checked_at": self.checked_at, "checked_count": self.checked_count,
                "recorded": len(self.videos)}

    def save(self) -> None:
        dump_yaml(self.path, {"checked_at": self.checked_at, "checked_count": self.checked_count,
                              "videos": dict(sorted(self.videos.items(), key=lambda kv: (kv[1].get("since") or "", kv[0])))})
