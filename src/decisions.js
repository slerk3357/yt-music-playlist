// 追加の提案に対する決定（追加・却下）の記録。
//
// 保存先は D1（src/d1-repo.js。void/db）。ここは保存先に依存しない部分で、
// get(target, video) / put(record) / list() を持つ repo を受け取る（テストでは memoryRepo を使う）。
//
// 1件の記録（キーは 提案先の再生リストID と 動画ID の組）
//   target, target_name, video, title, channel
//   action      : "add"（提案先に追加する）/ "misc"（提案先ではなく「その他の曲」に追加する）/
//                 "other"（提案先ではなく、選んだ別の再生リスト dest に追加する）/
//                 "skip"（管理しない。どの再生リストにも入れず、同期が data/skipped.yaml に記録する）/ "reject"（却下）/ "none"（取り消した）
//   dest, dest_name : action が other のときの追加先（再生リストIDと名前）
//   decided_at  : 決めた日時（ISO 8601）。決め直すたびに更新する
//   by          : 決めた人のメールアドレス（分かる場合）
//   applied_at  : 毎日の同期が反映した日時（未反映ならなし）
//   result      : 反映の結果 "added" / "already"（すでに入っていた）/ "recorded"（却下を記録）/ "failed" / "invalid"
//   error       : 失敗の理由
//
// 「追加」は毎日の同期が次の実行で再生リストに入れ、結果を ack で返す。反映済みの「追加」は取り消せない
// （このシステムは再生リストから曲を消さないため）。「却下」はいつでも取り消せる。

export const ACTIONS = ["add", "misc", "other", "skip", "reject", "none"];
/** 再生リストに入れる決定（反映済みなら取り消せない）。 */
export const ADD_ACTIONS = ["add", "misc", "other"];

export function isFixed(rec) {
  if (!rec || !rec.applied_at) return false;
  if (rec.action === "skip") return rec.result === "recorded";   // 記録した「管理しない」は、画面からは戻せない
  return ADD_ACTIONS.includes(rec.action) && ["added", "already"].includes(rec.result);
}
/** テスト用：メモリに保存する repo。 */
export function memoryRepo() {
  const map = new Map();
  return {
    map,
    async get(target, video) { return structuredClone(map.get(`${target}:${video}`) ?? null); },
    async put(rec) { map.set(`${rec.target}:${rec.video}`, structuredClone(rec)); },
    async list() { return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, v]) => structuredClone(v)); },
  };
}

const ID_RE = /^[0-9A-Za-z_-]{1,64}$/;

// 要確認のチャンネルへの指示も同じ表に入れる（target がこの値、video はチャンネルID）
export const CHANNEL_TARGET = "channel:review";
export const CHANNEL_ACTIONS = ["watch", "keep", "none"];
// 要確認の「管理しない曲」（管理している再生リストにも入っていたため記録から外した曲）を確認済みにする。video = 動画ID
export const SKIP_REVIEW_TARGET = "skip:review";
// 昇格の承認・却下（「昇格」の画面）。video = 昇格した曲の名前（config.yaml の songs の name）
export const PROMOTION_TARGET = "promotion:review";
// オリジナルミックスリスト（「作成」画面で保存）。video = 名前、action save / delete / rename、
// dest = 定義の JSON（save のとき。再生リストは ID、チャンネルは {id, name}、楽曲・必須楽曲は {id, title}）、
// dest_name = 新しい名前（rename のとき）。同期が config.yaml の mixlists に書く
export const MIXLIST_TARGET = "mixlist:save";
export const MIXLIST_NAME_MAX = 60;
// 並べ替え（video は "all"、dest は名前の並び＝JSON の配列）
export const MIXLIST_ORDER_TARGET = "mixlist:order";
// 以前の「再生リストの組み合わせ」の記録（dest = 再生リストの ID をカンマでつないだもの）。同期が mixlists に読み替える
export const COMBO_TARGET = "combo:save";
export const COMBO_ORDER_TARGET = "combo:order";
// 要確認の管理外の再生リスト（ignore_playlists）。video = 再生リストID、action keep（管理外のまま確認済み）/
// song（お気に入りの曲の再生リストにする。dest_name = 曲名）/ none
export const PLAYLIST_TARGET = "playlist:review";
export const PLAYLIST_ACTIONS = ["keep", "song", "none"];
export const TIERS = ["top_favorites", "favorites", "occasional"];
const CHANNEL_RE = /^UC[0-9A-Za-z_-]{22}$/;

export function validIds(target, video) {
  if (target === CHANNEL_TARGET) return CHANNEL_RE.test(String(video || ""));
  if (target === SKIP_REVIEW_TARGET) return /^[0-9A-Za-z_-]{11}$/.test(String(video || ""));
  if (target === PROMOTION_TARGET) return typeof video === "string" && video.trim() !== "" && video.length <= 200;
  if (target === MIXLIST_ORDER_TARGET || target === COMBO_ORDER_TARGET) return video === "all";
  if (target === PLAYLIST_TARGET) return /^[0-9A-Za-z_-]{10,64}$/.test(String(video || ""));
  if (target === MIXLIST_TARGET || target === COMBO_TARGET) {
    return typeof video === "string" && video.trim() === video && video !== "" && video.length <= MIXLIST_NAME_MAX;
  }
  return ID_RE.test(String(target || "")) && /^[0-9A-Za-z_-]{11}$/.test(String(video || ""));
}

export class DecisionLog {
  constructor(repo, now = () => new Date().toISOString()) {
    this.repo = repo;
    this.now = now;
  }

  async get(target, video) {
    return (await this.repo.get(target, video)) ?? null;
  }

  /** すべての記録（提案先・動画の順）。 */
  async list() {
    return this.repo.list();
  }

  /**
   * 決定を記録する。info は {target_name, title, channel, by, dest, dest_name}（dest は action が other のとき必須）。
   * 戻り値は {ok, record} または {ok:false, status, error}。
   */
  async decide(target, video, action, info = {}) {
    if (!validIds(target, video)) return { ok: false, status: 400, error: "再生リストIDまたは動画IDが正しくありません" };
    if (!ACTIONS.includes(action)) return { ok: false, status: 400, error: "action は add / misc / other / skip / reject / none のどれかです" };
    if (action === "other" && !(ID_RE.test(String(info.dest || "")) && info.dest !== target)) {
      return { ok: false, status: 400, error: "追加先の再生リストが正しくありません" };
    }
    const prev = await this.get(target, video);
    if (isFixed(prev)) {
      const error = prev.action === "skip"
        ? "すでに管理しない曲として記録済みです"
        : "すでに再生リストに追加済みです（このシステムは曲を消せません）";
      return { ok: false, status: 409, error, record: prev };
    }
    if (!prev && action === "none") return { ok: true, record: null };
    const rec = {
      target, video,
      target_name: info.target_name ?? prev?.target_name ?? null,
      title: info.title ?? prev?.title ?? null,
      channel: info.channel ?? prev?.channel ?? null,
      action,
      ...(action === "other" ? { dest: info.dest, dest_name: info.dest_name ?? null } : { dest: null, dest_name: null }),
      decided_at: this.now(),
      by: info.by ?? null,
    };
    await this.repo.put(rec);
    return { ok: true, record: rec };
  }

  /**
   * 要確認のチャンネルへの指示を記録する。action：watch（監視対象にする。tier と entry が必要）/ keep（確認済み）/ none（取り消し）。
   * info は {name, tier, entry, by}。
   */
  async decideChannel(channel, action, info = {}) {
    if (!validIds(CHANNEL_TARGET, channel)) return { ok: false, status: 400, error: "チャンネルIDが正しくありません" };
    if (!CHANNEL_ACTIONS.includes(action)) return { ok: false, status: 400, error: "action は watch / keep / none のどれかです" };
    const entry = String(info.entry ?? "").trim();
    if (action === "watch" && !(TIERS.includes(info.tier) && entry && entry.length <= 100 && !/[\n\r"]/.test(entry))) {
      return { ok: false, status: 400, error: "分類と項目の名前（100文字まで、改行と \" なし）を選んでください" };
    }
    const prev = await this.get(CHANNEL_TARGET, channel);
    if (prev?.applied_at && prev.result === "applied") {
      return { ok: false, status: 409, error: "すでに config.yaml に反映済みです", record: prev };
    }
    if (!prev && action === "none") return { ok: true, record: null };
    const rec = {
      target: CHANNEL_TARGET, video: channel, target_name: "要確認のチャンネル",
      title: info.name ?? prev?.title ?? null, channel: null, action,
      dest: action === "watch" ? info.tier : null, dest_name: action === "watch" ? entry : null,
      decided_at: this.now(), by: info.by ?? null,
    };
    await this.repo.put(rec);
    return { ok: true, record: rec };
  }

  /** 要確認の管理外の再生リスト：管理外のまま確認済み（keep）・お気に入りの曲にする（song。info.song は曲名）・取り消す（none）。 */
  async decidePlaylist(playlist, action, info = {}) {
    if (!validIds(PLAYLIST_TARGET, playlist)) return { ok: false, status: 400, error: "再生リストIDが正しくありません" };
    if (!PLAYLIST_ACTIONS.includes(action)) return { ok: false, status: 400, error: "action は keep / song / none のどれかです" };
    const song = String(info.song ?? "").trim();
    if (action === "song" && !(song && song.length <= 100 && !/[\n\r"]/.test(song))) {
      return { ok: false, status: 400, error: "曲名（100文字まで、改行と \" なし）を入れてください" };
    }
    const prev = await this.get(PLAYLIST_TARGET, playlist);
    if (prev?.applied_at && prev.result === "applied") {
      return { ok: false, status: 409, error: "すでに config.yaml に反映済みです", record: prev };
    }
    if (!prev && action === "none") return { ok: true, record: null };
    const rec = {
      target: PLAYLIST_TARGET, video: playlist, target_name: "要確認の再生リスト",
      title: info.name ?? prev?.title ?? null, channel: null, action, dest: null, dest_name: action === "song" ? song : null,
      decided_at: this.now(), by: info.by ?? null,
    };
    await this.repo.put(rec);
    return { ok: true, record: rec };
  }

  /** オリジナルミックスリストの並べ替え（names は名前の並び）。 */
  async decideMixlistOrder(names, info = {}) {
    if (!Array.isArray(names) || !names.length || names.some((n) => !validIds(MIXLIST_TARGET, n))) {
      return { ok: false, status: 400, error: "並びが正しくありません" };
    }
    const rec = {
      target: MIXLIST_ORDER_TARGET, video: "all", target_name: "オリジナルミックスリストの並び", title: null, channel: null,
      action: "order", dest: JSON.stringify(names), dest_name: null, decided_at: this.now(), by: info.by ?? null,
    };
    await this.repo.put(rec);
    return { ok: true, record: rec };
  }

  /**
   * オリジナルミックスリストを保存する（save。definition は同期に渡す定義）・消す（delete）・名前を変える（rename。info.to は新しい名前）。
   * info は {by, to}。定義の検査は呼ぶ側（src/mixlist.js の normalizeMixlist）で行う。
   */
  async decideMixlist(name, action, definition = null, info = {}) {
    if (!validIds(MIXLIST_TARGET, name)) return { ok: false, status: 400, error: `名前は1〜${MIXLIST_NAME_MAX}文字で、前後に空白を入れないでください` };
    if (!["save", "delete", "rename"].includes(action)) return { ok: false, status: 400, error: "action は save / delete / rename のどれかです" };
    if (action === "save" && !definition) return { ok: false, status: 400, error: "定義がありません" };
    const to = typeof info.to === "string" ? info.to.trim() : "";
    if (action === "rename" && (!validIds(MIXLIST_TARGET, to) || to === name)) {
      return { ok: false, status: 400, error: `新しい名前は1〜${MIXLIST_NAME_MAX}文字で、今の名前と違うものにしてください` };
    }
    const rec = {
      target: MIXLIST_TARGET, video: name, target_name: "オリジナルミックスリスト", title: name, channel: null, action,
      dest: action === "save" ? JSON.stringify(definition) : null, dest_name: action === "rename" ? to : null,
      decided_at: this.now(), by: info.by ?? null,
    };
    await this.repo.put(rec);
    // 以前の組み合わせの記録が同じ名前で残っていれば、こちらで置き換えたので反映済みにする（同期が古い記録で上書きしないように）
    const old = await this.get(COMBO_TARGET, name);
    if (old && !old.applied_at) await this.repo.put({ ...old, applied_at: this.now(), result: "superseded" });
    return { ok: true, record: rec };
  }

  /** 昇格を承認する（approve）・却下する（reject）・取り消す（none）。反映済みの却下は戻せない。info は {playlist, by}。 */
  async decidePromotion(name, action, info = {}) {
    if (!validIds(PROMOTION_TARGET, name)) return { ok: false, status: 400, error: "曲名が正しくありません" };
    if (!["approve", "reject", "none"].includes(action)) return { ok: false, status: 400, error: "action は approve / reject / none のどれかです" };
    const prev = await this.get(PROMOTION_TARGET, name);
    if (prev?.applied_at && prev.action === "reject" && prev.result !== "expired") {
      return { ok: false, status: 409, error: "すでに却下済みです（config.yaml の promotion.ignore から消すと、また昇格できます）", record: prev };
    }
    if (!prev && action === "none") return { ok: true, record: null };
    const rec = {
      target: PROMOTION_TARGET, video: name, target_name: "昇格", title: name, channel: null, action,
      dest: info.playlist ?? null, dest_name: null, decided_at: this.now(), by: info.by ?? null,
    };
    await this.repo.put(rec);
    return { ok: true, record: rec };
  }

  /** 要確認の「管理しない曲」を確認済みにする（action ok）・取り消す（none）。info は {title, by}。 */
  async decideSkipReview(video, action, info = {}) {
    if (!validIds(SKIP_REVIEW_TARGET, video)) return { ok: false, status: 400, error: "動画IDが正しくありません" };
    if (!["ok", "none"].includes(action)) return { ok: false, status: 400, error: "action は ok / none のどちらかです" };
    const prev = await this.get(SKIP_REVIEW_TARGET, video);
    if (prev?.applied_at && prev.result === "applied" && prev.action === "ok") {
      return { ok: false, status: 409, error: "すでに確認済みです", record: prev };
    }
    if (!prev && action === "none") return { ok: true, record: null };
    const rec = {
      target: SKIP_REVIEW_TARGET, video, target_name: "要確認の管理しない曲",
      title: info.title ?? prev?.title ?? null, channel: null, action, dest: null, dest_name: null,
      decided_at: this.now(), by: info.by ?? null,
    };
    await this.repo.put(rec);
    return { ok: true, record: rec };
  }

  /**
   * 同期が反映した結果を記録する。results は [{target, video, decided_at, result, error?}]。
   * decided_at が今の記録と違う（同期が読んだあとに決め直した）ものは無視する。
   */
  async ack(results) {
    let n = 0;
    for (const r of results || []) {
      if (!validIds(r.target, r.video)) continue;
      const rec = await this.get(r.target, r.video);
      if (!rec || rec.decided_at !== r.decided_at) continue;
      rec.applied_at = r.applied_at || this.now();
      rec.result = String(r.result || "");
      if (r.error) rec.error = String(r.error);
      else delete rec.error;
      await this.repo.put(rec);
      n++;
    }
    return n;
  }
}

/** 画面に出す状態の名前。 */
const TIER_LABEL = { top_favorites: "特にお気に入り", favorites: "お気に入り", occasional: "ときどき" };

export function stateLabel(rec) {
  if (!rec || rec.action === "none") return "";
  if (rec.target === PLAYLIST_TARGET) {
    if (rec.action === "none") return "";
    if (rec.applied_at && rec.result !== "applied") return `反映できませんでした（${rec.error || rec.result}）`;
    const what = rec.action === "song" ? `お気に入りの曲「${rec.dest_name}」にする` : "管理外のまま確認済みにする";
    return rec.applied_at ? `${what}（反映済み）` : `${what}（次回の同期で config.yaml に反映）`;
  }
  if (rec.target === MIXLIST_ORDER_TARGET || rec.target === COMBO_ORDER_TARGET) {
    return rec.applied_at ? "並べ替え済み" : "並べ替え（次回の同期で config.yaml に記録）";
  }
  if (rec.target === MIXLIST_TARGET || rec.target === COMBO_TARGET) {
    if (rec.action === "rename") return rec.applied_at ? `「${rec.dest_name}」に名前を変更済み` : `「${rec.dest_name}」に名前を変更（次回の同期で記録）`;
    if (rec.action === "delete") return rec.applied_at ? "削除済み" : "削除（次回の同期で config.yaml から消す）";
    return rec.applied_at ? "保存済み" : "保存（次回の同期で config.yaml に記録）";
  }
  if (rec.target === PROMOTION_TARGET) {
    if (rec.action === "approve") return rec.applied_at ? "承認済み" : "承認（次回の同期で記録）";
    if (rec.action !== "reject") return "";
    if (rec.result === "expired") return "却下できませんでした（曲が再生リストに入ったため）";
    return rec.applied_at ? "却下済み" : "却下する（次回の同期で反映）";
  }
  if (rec.target === SKIP_REVIEW_TARGET) {
    return rec.applied_at ? "確認済み" : "確認済みにする（次回の同期で反映）";
  }
  if (rec.target === CHANNEL_TARGET) {
    const what = rec.action === "watch"
      ? `「${rec.dest_name}」（${TIER_LABEL[rec.dest] || rec.dest}）で監視する`
      : "監視しないまま確認済みにする";
    if (!rec.applied_at) return `${what}予定（次回の同期で config.yaml に反映）`;
    if (rec.result === "applied") return `${what}：反映済み`;
    return `${what}：反映できませんでした（${rec.error || rec.result}）`;
  }
  if (ADD_ACTIONS.includes(rec.action)) {
    const where = rec.action === "misc" ? "「その他の曲」に" : rec.action === "other" ? `「${rec.dest_name || rec.dest}」に` : "";
    if (!rec.applied_at) return `${where}追加予定（次回の同期で反映）`;
    if (rec.result === "added") return `${where}追加済み`;
    if (rec.result === "already") return `${where}追加済み（すでに入っていました）`;
    return `${where}追加できませんでした（${rec.error || rec.result}）`;
  }
  if (rec.action === "skip") {
    if (!rec.applied_at) return "管理しない予定（次回の同期で記録）";
    if (rec.result === "recorded") return "管理しない曲として記録済み";
    if (rec.result === "released") return "管理しない記録から外れました（管理している再生リストに入ったため）";
    return `管理しない曲として記録できませんでした（${rec.error || rec.result}）`;
  }
  return "却下";
}
