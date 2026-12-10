"""追加の提案に対する決定（Worker の画面で選んだ「追加」「却下」）の取得と、反映結果の送信。

Worker（ミックスAPI）の D1 データベースに保存された決定を、毎日の同期の最初に読み、
「追加」は再生リストに入れ、「却下」はその提案先に二度と提案しない。結果は Worker に返す（ack）。

認証は二重。
  1. Cloudflare Access のサービストークン（CF-Access-Client-Id/Secret）。これがないリクエストは Worker に届く前に止まる
  2. GitHub Actions の OIDC トークン（その実行専用・数分で失効。宛先は Worker のオリジン）。Worker が GitHub の公開鍵で
     署名を確かめ、決めたリポジトリの main ブランチの sync.yml からの呼び出しだけを受け付ける
サービストークンが漏れても、OIDC トークンがなければ使えない。

Worker が使えないとき（設定していない・つながらない）は、手元の記録 data/decisions.yaml だけで動く。
手元の記録は git に残るので、Worker 側のデータが消えても却下の記録は失われない。

環境変数
  CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET  同期用のサービストークン（GitHub の Secrets）
  MIX_WORKER_URL  Worker の URL。なければ deployment.json の "url"（デプロイのワークフローが書いて commit する）
"""
from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from pathlib import Path

from .store import _plain, dump_yaml, load_yaml

APPLIED_FIELDS = ("applied_at", "result", "error")
# 再生リストに入れる決定。add：提案先に追加 / misc：提案先ではなく「その他の曲」に追加 /
# other：提案先ではなく、選んだ別の再生リスト（dest）に追加。misc と other は、もとの提案先にはもう提案しない
ADD_ACTIONS = ("add", "misc", "other")
# skip：「管理しない」。どの再生リストにも入れず、data/skipped.yaml に記録する（すべての提案・追加の対象から外す）
# 要確認のチャンネルへの指示の記録（提案の決定と同じ表に、target をこの値にして入れる。video はチャンネルID）
CHANNEL_TARGET = "channel:review"
# 昇格の承認・却下（Worker の「昇格」画面）。video = 昇格した曲の名前（songs の name）、action approve / reject
PROMOTION_TARGET = "promotion:review"
# オリジナルミックスリスト（「作成」画面で保存）。video = 名前、action save / delete / rename、
# dest = 定義の JSON（save のとき。mixlists.definition_of）、dest_name = 新しい名前（rename のとき）。同期が config.yaml の mixlists に書く
MIXLIST_TARGET = "mixlist:save"
# 並べ替えは target mixlist:order、video "all"、dest = 名前の並び（JSON の配列）
MIXLIST_ORDER_TARGET = "mixlist:order"
# 以前の「再生リストの組み合わせ」の記録（dest = 再生リストの ID をカンマでつないだもの）。同期が mixlists に読み替える
COMBO_TARGET = "combo:save"
COMBO_ORDER_TARGET = "combo:order"
# 要確認の管理外の再生リスト（ignore_playlists の「# 要確認」）。video = 再生リストID、action keep（管理外のまま確認済み）/
# song（お気に入りの曲の再生リストにする。dest_name = 曲名）
PLAYLIST_TARGET = "playlist:review"
# 要確認の「管理しない曲」（管理している再生リストにも入っていたため記録から外した曲）を確認済みにする。video = 動画ID、action ok
SKIP_REVIEW_TARGET = "skip:review"


class RemoteError(Exception):
    pass


DEPLOYMENT_FILE = Path("deployment.json")
OLD_DEPLOYMENT_FILE = Path("worker/deployment.json")   # 以前の配置（次のデプロイでルートへ移る）


def worker_url(path: Path = DEPLOYMENT_FILE) -> str:
    """Worker の URL。環境変数 MIX_WORKER_URL、なければデプロイのワークフローが書いた deployment.json。"""
    url = os.environ.get("MIX_WORKER_URL", "").strip()
    if url:
        return url
    for p in (path, OLD_DEPLOYMENT_FILE) if path == DEPLOYMENT_FILE else (path,):
        try:
            got = str((json.loads(p.read_text(encoding="utf-8")) or {}).get("url") or "").strip()
        except (OSError, ValueError):
            continue
        if got:
            return got
    return ""


class Remote:
    """Worker の同期用 API（/api/sync/…）。サービストークンと、呼ぶたびに受け取る GitHub の OIDC トークンを付ける。"""

    def __init__(self, url: str, client_id: str, client_secret: str, id_token=None, timeout: float = 20):
        from urllib.parse import urlsplit
        self.url = url.rstrip("/")
        self.client_id = client_id
        self.client_secret = client_secret
        parts = urlsplit(self.url)
        self.audience = f"{parts.scheme}://{parts.netloc}"
        if id_token is None:
            from .api import github_oidc_token
            id_token = github_oidc_token
        self.id_token = id_token
        self.timeout = timeout

    @classmethod
    def from_env(cls) -> "Remote | None":
        url = worker_url()
        cid = os.environ.get("CF_ACCESS_CLIENT_ID", "").strip()
        secret = os.environ.get("CF_ACCESS_CLIENT_SECRET", "").strip()
        # OIDC トークンは GitHub Actions の中（id-token: write）でだけ受け取れる
        if not (url and cid and secret and os.environ.get("ACTIONS_ID_TOKEN_REQUEST_URL")):
            return None
        return cls(url, cid, secret)

    def _request(self, path: str, body: dict | None = None) -> dict:
        try:
            token = self.id_token(self.audience)
        except Exception as e:  # noqa: BLE001  GitHub 側の失敗も、同期は止めずに警告にする
            raise RemoteError(f"GitHub の OIDC トークンを受け取れませんでした: {e}") from e
        headers = {"Accept": "application/json", "User-Agent": "yt-music-playlist-sync",
                   "CF-Access-Client-Id": self.client_id, "CF-Access-Client-Secret": self.client_secret,
                   "Authorization": f"Bearer {token}"}
        data = None
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(self.url + path, data=data, headers=headers,
                                     method="POST" if body is not None else "GET")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as res:
                text = res.read().decode("utf-8")
        except urllib.error.HTTPError as e:
            raise RemoteError(f"HTTP {e.code}: {e.read().decode('utf-8', 'replace')[:200]}") from e
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            raise RemoteError(str(e)) from e
        try:
            return json.loads(text)
        except json.JSONDecodeError as e:
            # Access のログイン画面（HTML）が返ってきた場合など
            raise RemoteError("JSON ではない応答です（サービストークンと Access の設定を確認してください）") from e

    def fetch(self) -> list[dict]:
        return list(self._request("/api/sync/decisions").get("decisions") or [])

    def ack(self, results: list[dict]) -> int:
        if not results:
            return 0
        return int(self._request("/api/sync/ack", {"results": results}).get("acknowledged") or 0)


def key_of(rec: dict) -> tuple[str, str]:
    return rec["target"], rec["video"]


class Decisions:
    """決定の記録（data/decisions.yaml）。キーは（提案先の再生リストID, 動画ID）。"""

    def __init__(self, path: Path):
        self.path = Path(path)
        data = _plain(load_yaml(self.path, {}) or {})
        self.records: dict[tuple[str, str], dict] = {}
        for r in data.get("decisions") or []:
            if r.get("target") and r.get("video"):
                self.records[key_of(r)] = dict(r)
        self.unacked: list[tuple[str, str]] = []   # Worker にまだ結果を返していないもの

    def merge(self, remote: list[dict]) -> int:
        """Worker の記録を取り込む。新しく決め直したものは、手元の反映結果を捨てる。取り込んだ件数を返す。"""
        n = 0
        for r in remote:
            if not (r.get("target") and r.get("video") and r.get("action")):
                continue
            k = key_of(r)
            mine = self.records.get(k)
            if mine and str(mine.get("decided_at") or "") > str(r.get("decided_at") or ""):
                continue   # 手元のほうが新しい（Worker のデータが巻き戻った場合など）
            if mine and mine.get("decided_at") == r.get("decided_at"):
                if mine.get("applied_at") and not r.get("applied_at"):
                    self.unacked.append(k)   # 反映したが、前回は Worker に伝えられなかった
                    continue
                if mine == {**mine, **r}:
                    continue
            new = {x: r.get(x) for x in ("target", "target_name", "video", "title", "channel", "action",
                                           "dest", "dest_name", "decided_at", "by") if r.get(x) is not None}
            for f in APPLIED_FIELDS:
                if r.get(f):
                    new[f] = r[f]
            self.records[k] = new
            n += 1
        return n

    def pending_adds(self) -> list[dict]:
        """まだ反映していない「追加」「その他の曲に追加」（misc）「別の再生リストに追加」（other）。"""
        return [r for r in self.records.values() if r.get("action") in ADD_ACTIONS and not r.get("applied_at")]

    def pending_channels(self) -> list[dict]:
        """まだ反映していない、要確認のチャンネルへの指示（target が channel:review。watch：監視対象にする / keep：確認済み）。"""
        return [r for r in self.records.values()
                if r.get("target") == CHANNEL_TARGET and r.get("action") in ("watch", "keep") and not r.get("applied_at")]

    def pending_promotion_rejects(self) -> list[dict]:
        """まだ反映していない、昇格の却下。"""
        return [r for r in self.records.values()
                if r.get("target") == PROMOTION_TARGET and r.get("action") == "reject" and not r.get("applied_at")]

    def pending_mixlists(self) -> list[dict]:
        """まだ反映していない、オリジナルミックスリストの保存・削除・名前の変更・並べ替え（決めた順）。
        以前の「再生リストの組み合わせ」の記録（combo:save / combo:order）も含む。"""
        return sorted((r for r in self.records.values() if not r.get("applied_at") and (
                       (r.get("target") in (MIXLIST_TARGET, COMBO_TARGET) and r.get("action") in ("save", "delete", "rename"))
                       or (r.get("target") in (MIXLIST_ORDER_TARGET, COMBO_ORDER_TARGET) and r.get("action") == "order"))),
                      key=lambda r: r.get("decided_at") or "")

    def pending_playlist_reviews(self) -> list[dict]:
        """まだ反映していない、要確認の管理外の再生リストへの指示。"""
        return [r for r in self.records.values() if r.get("target") == PLAYLIST_TARGET
                and r.get("action") in ("keep", "song") and not r.get("applied_at")]

    def pending_promotion_approvals(self) -> list[dict]:
        """まだ反映していない、昇格の承認（記録するだけ。config.yaml は変えない）。"""
        return [r for r in self.records.values()
                if r.get("target") == PROMOTION_TARGET and r.get("action") == "approve" and not r.get("applied_at")]

    def pending_skip_reviews(self) -> list[dict]:
        """まだ反映していない、要確認の「管理しない曲」の確認済み（target が skip:review、action ok）。"""
        return [r for r in self.records.values()
                if r.get("target") == SKIP_REVIEW_TARGET and r.get("action") == "ok" and not r.get("applied_at")]

    def pending_skips(self) -> list[dict]:
        """まだ反映していない「管理しない」（data/skipped.yaml に記録する）。"""
        return [r for r in self.records.values() if r.get("action") == "skip" and not r.get("applied_at")]

    def pending_rejects(self) -> list[dict]:
        return [r for r in self.records.values() if r.get("action") == "reject" and not r.get("applied_at")]

    def auto_reject(self, target: str, video: str, at: str, *, target_name=None, title=None, channel=None,
                    reason: str = "") -> dict:
        """設定の変更で提案から外れた曲を「却下」として手元に記録する（Worker には送らない。画面の提案からはもう消えている）。
        あとで設定を戻しても、その提案先には再び提案しない。"""
        rec = {k: v for k, v in {"target": target, "target_name": target_name, "video": video, "title": title,
                                  "channel": channel, "action": "reject", "decided_at": at, "by": "config",
                                  "applied_at": at, "result": "recorded", "error": reason or None}.items() if v is not None}
        self.records[(target, video)] = rec
        return rec

    def mark(self, rec: dict, result: str, at: str, error: str | None = None) -> None:
        rec["applied_at"], rec["result"] = at, result
        if error:
            rec["error"] = error
        else:
            rec.pop("error", None)
        self.unacked.append(key_of(rec))

    def blocks_suggestion(self, target: str | None, video: str) -> bool:
        """この提案先にはもう出さない（却下した・追加にした）。追加に失敗したものは、もう一度出す。"""
        r = self.records.get((target, video)) if target else None
        if not r:
            return False
        if r.get("action") == "skip":
            return r.get("result") != "released"   # 管理している再生リストに入って、記録から外れたものは出し直す
        if r.get("action") == "reject":
            return True
        return r.get("action") in ADD_ACTIONS and r.get("result") != "failed"

    def ack_payload(self) -> list[dict]:
        out = []
        for k in dict.fromkeys(self.unacked):
            r = self.records.get(k)
            if r and r.get("applied_at"):
                out.append({"target": r["target"], "video": r["video"], "decided_at": r.get("decided_at"),
                            "applied_at": r["applied_at"], "result": r.get("result"),
                            **({"error": r["error"]} if r.get("error") else {})})
        return out

    def save(self) -> None:
        recs = sorted(self.records.values(), key=lambda r: (str(r.get("decided_at") or ""), r["target"], r["video"]))
        dump_yaml(self.path, {"decisions": recs})
