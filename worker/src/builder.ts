// 「一時リストを作る」画面の検索（React に依存しない部分。テストでも使う）
import type { Catalog } from './views.ts';

export const MAX_SELECTED = 50; // watch_videos に渡せる上限

/** 検索用の正規化：全角・半角や大文字・小文字の違いをなくす */
export const norm = (s: string) => s.normalize('NFKC').toLowerCase();

export type Filter = { q: string; playlist: number | null; channel: number | null };

/**
 * 条件に合う曲の番号（catalog.videos の添字）を返す。
 * q は空白区切りのすべての語を、曲名かチャンネル名に含む曲（AND）。playlist・channel は番号で絞り込む。
 */
export function search(catalog: Catalog, f: Filter, haystack: string[] = buildHaystack(catalog)): number[] {
  const words = norm(f.q).split(/\s+/).filter(Boolean);
  const out: number[] = [];
  catalog.videos.forEach((v, i) => {
    if (f.playlist !== null && !v.p.includes(f.playlist)) return;
    if (f.channel !== null && v.c !== f.channel) return;
    if (words.length && !words.every((w) => haystack[i].includes(w))) return;
    out.push(i);
  });
  return out;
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
