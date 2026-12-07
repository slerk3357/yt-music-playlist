// 「再生リスト」画面の検索と並べ替え（React に依存しない部分。テストでも使う）
import type { Catalog, CatalogVideo } from './views.ts';

export const MAX_SELECTED = 50; // watch_videos に渡せる上限

/** 検索用の正規化：全角・半角や大文字・小文字の違いをなくす */
export const norm = (s: string) => s.normalize('NFKC').toLowerCase();

// playlists・channels は番号の配列（空ならすべて。複数選べば、どれかに当てはまる曲）
export type Filter = { q: string; playlists: number[]; channels: number[] };

/**
 * 条件に合う曲の番号（catalog.videos の添字）を返す。
 * q は空白区切りのすべての語を、曲名かチャンネル名に含む曲（AND）。playlist・channel は番号で絞り込む。
 */
export function search(catalog: Catalog, f: Filter, haystack: string[] = buildHaystack(catalog)): number[] {
  const words = norm(f.q).split(/\s+/).filter(Boolean);
  const pls = new Set(f.playlists);
  const chs = new Set(f.channels);
  const out: number[] = [];
  catalog.videos.forEach((v, i) => {
    if (pls.size && !v.p.some((p) => pls.has(p))) return;
    if (chs.size && !chs.has(v.c)) return;
    if (words.length && !words.every((w) => haystack[i].includes(w))) return;
    out.push(i);
  });
  return out;
}

/**
 * 並べ替え。relevance は元の順（再生リストの並び）。added は再生リストに入れた日（再生リストで絞り込んでいれば
 * その再生リストに入れた日、していなければ最初に入れた日）、published は公開日、views は再生回数。
 * どの並びでも、値が分からない曲は最後に回す。同じ値の曲は元の順。
 */
export type SortKey = 'relevance' | 'random' | 'added-desc' | 'added-asc' | 'published-desc' | 'published-asc' | 'views-desc' | 'views-asc';
export const SORTS: { key: SortKey; label: string }[] = [
  { key: 'relevance', label: '並べ替えなし（再生リストの順）' },
  { key: 'random', label: 'ランダム' },
  { key: 'added-desc', label: '追加日が新しい順' },
  { key: 'added-asc', label: '追加日が古い順' },
  { key: 'published-desc', label: '公開日が新しい順' },
  { key: 'published-asc', label: '公開日が古い順' },
  { key: 'views-desc', label: '人気順（再生回数が多い順）' },
  { key: 'views-asc', label: '人気が低い順（再生回数が少ない順）' },
];

/** 再生リストに入れた日。playlists を指定すればそのうちの再生リストに最初に入れた日、しなければ最初に入れた日。 */
export function addedOf(v: CatalogVideo, playlists: number[] = []): string {
  const set = new Set(playlists);
  return v.a.filter((d, k) => d && (!set.size || set.has(v.p[k]))).sort()[0] || '';
}

/** 種（seed）から決まる乱数（並べ替えの「ランダム」を、選び直すまで同じ順に保つため）。 */
export function seededRandom(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 並べ替えに使う値（分からなければ null）。 */
export function sortValue(catalog: Catalog, i: number, sort: SortKey, playlists: number[] = []): string | number | null {
  if (sort === 'relevance' || sort === 'random') return null;
  const field = sort.split('-')[0];
  const v = catalog.videos[i];
  if (field === 'views') return typeof v.n === 'number' ? v.n : null;
  return (field === 'added' ? addedOf(v, playlists) : v.d || '') || null;
}

/** 並べ替え。random は seed で決まる順（同じ seed なら同じ順）。 */
export function sortHits(catalog: Catalog, hits: number[], sort: SortKey, playlists: number[] = [], seed = 1): number[] {
  if (sort === 'relevance') return hits;
  if (sort === 'random') return shuffle(hits, seededRandom(seed));
  const dir = sort.split('-')[1] as 'asc' | 'desc';
  const key = (i: number) => sortValue(catalog, i, sort, playlists);
  const keyed = hits.map((i, order) => ({ i, order, k: key(i) }));
  keyed.sort((x, y) => {
    if (x.k === null || y.k === null) return x.k === y.k ? x.order - y.order : x.k === null ? 1 : -1;
    if (x.k === y.k) return x.order - y.order;
    const c = x.k < y.k ? -1 : 1;
    return dir === 'asc' ? c : -c;
  });
  return keyed.map((x) => x.i);
}

/** 各曲の検索対象（曲名＋チャンネル名＋再生リスト名を正規化したもの） */
export function buildHaystack(catalog: Catalog): string[] {
  return catalog.videos.map((v) =>
    norm([v.t, catalog.channels[v.c] || '', ...v.p.map((p) => catalog.playlists[p]?.name || '')].join('\n')),
  );
}

/** 選んだ曲に足す（重複は足さない・上限まで）。足せなかった数も返す */
export function addAll(selected: string[], ids: string[], max = MAX_SELECTED) {
  const have = new Set(selected);
  const next = [...selected];
  let skipped = 0;
  for (const id of ids) {
    if (have.has(id)) continue;
    if (next.length >= max) {
      skipped++;
      continue;
    }
    next.push(id);
    have.add(id);
  }
  return { next, skipped };
}

/** 並べ替え（シャッフル） */
export function shuffle<T>(a: T[], rand = Math.random): T[] {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}
