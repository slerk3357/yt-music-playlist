// オリジナルミックスリスト：定義の検査と、一時リストの選曲（外部通信なし。Worker と画面の両方で使う）
//
// 定義（index.json の mixlists、GET /api/mixlists、画面の下書き）
//   { name, count, playlists?: {items: [再生リストID], pick?}, channels?: {items: [チャンネルID], pick?},
//     songs?: [動画ID], required?: {items: [動画ID], pick?} }
// 開くたびに母集合（再生リスト・チャンネル・楽曲）を作り、必須楽曲を先頭に置いて、残りを母集合から count 曲まで選ぶ。
import { MAX_VIDEOS, cryptoRandom, sample } from "./mix.js";

export const NAME_MAX = 60;
export const SONGS_MAX = 1000; // 「楽曲」に指定できる数
export const PICKABLE = ["playlists", "channels", "required"];
export const LABELS = { playlists: "再生リスト", channels: "チャンネル", songs: "楽曲", required: "必須楽曲" };

const uniq = (a) => [...new Set(a)];
const isInt = (n) => Number.isInteger(n);

/** 項目の ID の配列（{items} でも配列でもよい）。 */
export function itemsOf(def, part) {
  const v = def?.[part];
  const raw = part === "songs" ? v : v?.items;
  return Array.isArray(raw) ? uniq(raw.map((x) => (typeof x === "string" ? x : x?.id)).filter((x) => typeof x === "string" && x)) : [];
}

/**
 * 定義を検査し、正規化した定義を返す（{definition} か {error}）。
 * known は {playlists: Set, channels: Set, videos: Set}（指定したものだけ、知らない ID を拒む）。
 */
export function normalizeMixlist(def, known = {}) {
  if (!def || typeof def !== "object") return { error: "定義がありません" };
  const out = {};
  const count = def.count === undefined || def.count === null || def.count === "" ? MAX_VIDEOS : Number(def.count);
  if (!isInt(count) || count < 1 || count > MAX_VIDEOS) return { error: `曲数は 1〜${MAX_VIDEOS} の整数にしてください` };
  out.count = count;
  for (const part of ["playlists", "channels", "songs", "required"]) {
    const items = itemsOf(def, part);
    if (!items.length) continue;
    const set = known[part === "required" || part === "songs" ? "videos" : part];
    const unknown = set ? items.filter((id) => !set.has(id)) : [];
    if (unknown.length) return { error: `${LABELS[part]}に、管理していないものが含まれています（${unknown.slice(0, 3).join(", ")}）` };
    if (part === "songs") {
      if (items.length > SONGS_MAX) return { error: `楽曲は ${SONGS_MAX} 曲までです` };
      out.songs = items;
      continue;
    }
    if (part === "required" && items.length > MAX_VIDEOS) return { error: `必須楽曲は ${MAX_VIDEOS} 曲までです` };
    const p = def[part]?.pick;
    const node = { items };
    if (p !== undefined && p !== null && p !== "") {
      const pick = Number(p);
      if (!isInt(pick) || pick < 1 || pick >= items.length) {
        return { error: `${LABELS[part]}のピックは 1 以上 ${items.length}（指定した数）未満にしてください` };
      }
      node.pick = pick;
    }
    out[part] = node;
  }
  if (!out.playlists && !out.channels && !out.songs && !out.required) {
    return { error: "再生リスト・チャンネル・楽曲・必須楽曲のうち、いずれか1つは指定してください" };
  }
  if (out.required && (out.required.pick ?? out.required.items.length) > count) {
    return { error: `先頭に置く必須楽曲（${out.required.pick ?? out.required.items.length} 曲）が曲数（${count}）より多いです` };
  }
  return { definition: out };
}

/**
 * index.json から、選曲に使う表を作る。channel は チャンネルID（分からなければ "name:チャンネル名"）→ 動画ID。
 * 戻り値 {playlist: Map, channel: Map}（どちらも ID → 動画IDの配列。並びは再生リストの順）
 */
export function mixSources(index) {
  const playlist = new Map();
  const channel = new Map();
  const seen = new Set();
  const meta = index?.videos || {};
  for (const p of index?.playlists || []) {
    playlist.set(p.id, p.videos || []);
    for (const v of p.videos || []) {
      if (seen.has(v)) continue;
      seen.add(v);
      const key = channelKey(meta[v]);
      if (!key) continue;
      if (!channel.has(key)) channel.set(key, []);
      channel.get(key).push(v);
    }
  }
  return { playlist, channel };
}

/** 動画のチャンネルの ID（index.json の ci。なければ "name:チャンネル名"、それもなければ ""）。 */
export function channelKey(meta) {
  if (meta?.ci) return meta.ci;
  return meta?.c ? `name:${meta.c}` : "";
}

/**
 * 選曲。shuffle が false（既定）なら、必須楽曲を指定の順で先頭に置き、母集合から選んだ曲を母集合の順（再生リストの順）に並べる。
 * true なら、必須楽曲も含めて全体をランダムに並べる（必須楽曲が入ることは変わらない）。
 * 戻り値 {videos, required, playlists: [選んだ再生リストID], channels: [選んだチャンネルID], pool: 母集合の曲数}
 */
export function generateMixlist(def, sources, { rand = cryptoRandom, shuffle = false } = {}) {
  const count = Math.max(1, Math.min(MAX_VIDEOS, Number(def.count) || MAX_VIDEOS));
  const choose = (part) => {
    const items = itemsOf(def, part);
    const pick = def[part]?.pick;
    return isInt(pick) && pick >= 1 && pick < items.length ? sample(items, pick, rand) : items;
  };
  const playlists = choose("playlists");
  const channels = choose("channels");
  const pool = [];
  for (const id of playlists) pool.push(...(sources.playlist.get(id) || []));
  for (const id of channels) pool.push(...(sources.channel.get(id) || []));
  pool.push(...itemsOf(def, "songs"));
  const unique = uniq(pool);
  // 必須楽曲：ピックがあれば、その数だけ選ぶ（並びは指定の順のまま）
  const reqAll = itemsOf(def, "required");
  const reqPicked = new Set(choose("required"));
  const required = reqAll.filter((id) => reqPicked.has(id)).slice(0, count);
  const head = new Set(required);
  const rest = unique.filter((id) => !head.has(id));
  let chosen = sample(rest, count - required.length, rand);
  let videos;
  if (shuffle) {
    videos = sample([...required, ...chosen], required.length + chosen.length, rand);
  } else {
    const at = new Map(rest.map((id, k) => [id, k]));
    chosen = [...chosen].sort((a, b) => at.get(a) - at.get(b));
    videos = [...required, ...chosen];
  }
  return { videos, required, playlists, channels, pool: uniq([...unique, ...required]).length };
}

/** 一覧に出す短い説明（例：「再生リスト 3 から 2・チャンネル 1・楽曲 5・必須 2・30 曲」）。 */
export function describeMixlist(def) {
  const parts = [];
  for (const part of ["playlists", "channels", "songs", "required"]) {
    const n = itemsOf(def, part).length;
    if (!n) continue;
    const pick = part === "songs" ? undefined : def[part]?.pick;
    const label = part === "required" ? "必須" : LABELS[part];
    parts.push(pick ? `${label} ${n} から ${pick}` : `${label} ${n}`);
  }
  parts.push(`${Number(def.count) || MAX_VIDEOS} 曲`);
  return parts.join("・");
}

/** 並びを、order（名前の配列）の順にする（order にないものは元の順で後ろに）。 */
export function orderByNames(list, names) {
  const rank = new Map(names.map((n, k) => [n, k]));
  return list.map((x, k) => ({ x, k }))
    .sort((a, b) => (rank.get(a.x.name) ?? names.length + a.k) - (rank.get(b.x.name) ?? names.length + b.k))
    .map((y) => y.x);
}
