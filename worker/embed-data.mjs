// ビルドの前に（vite.config.ts を読み込むときに）、非公開リポジトリの data/mix/ の索引・提案・要確認と、実行レポートを
// src/generated/ に書き出して Worker に組み込む。ファイルがない（公開用リポジトリなど）ときは、空のデータにする。
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// 実行レポート（reports/<年>/<月>/<日時>-<種類>.md）は、新しいものから組み込む（Worker の大きさに上限があるため）
const MAX_REPORTS = 120;
const MAX_REPORT_BYTES = 1_500_000;

/** 組み込むレポートの一覧 [{id, kind, at, title, body}]（新しい順）。 */
export function collectReports(root = fileURLToPath(new URL('../reports/', import.meta.url))) {
  if (!existsSync(root)) return [];
  const files = [];
  for (const y of readdirSync(root).filter((d) => /^\d{4}$/.test(d))) {
    for (const m of readdirSync(join(root, y)).filter((d) => /^\d{2}$/.test(d))) {
      for (const f of readdirSync(join(root, y, m))) {
        const mt = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})(\d{2})-([a-z]+)(?:-\d+)?\.md$/.exec(f);
        if (mt) files.push({ path: join(root, y, m, f), id: f.replace(/\.md$/, ''), kind: mt[6], at: `${mt[1]}-${mt[2]}-${mt[3]} ${mt[4]}:${mt[5]}` });
      }
    }
  }
  files.sort((a, b) => (a.id < b.id ? 1 : -1));
  const out = [];
  let bytes = 0;
  for (const f of files.slice(0, MAX_REPORTS)) {
    const body = readFileSync(f.path, 'utf8');
    bytes += body.length;
    if (bytes > MAX_REPORT_BYTES && out.length) break;
    const title = (body.split('\n', 1)[0] || '').replace(/^#\s*/, '');
    out.push({ id: f.id, kind: f.kind, at: f.at, title, body });
  }
  return out;
}

const FILES = [
  ['index.json', 'index-data.json', { version: 1, generated_at: null, playlists: [], top_favorites: [] }],
  ['suggestions.json', 'suggestions-data.json', { version: 1, generated_at: null, groups: [], hand: [], misc: null }],
  ['review.json', 'review-data.json', { version: 1, generated_at: null, items: [] }],
];

export function embedData({ quiet = false } = {}) {
  const dir = new URL('./src/generated/', import.meta.url);
  mkdirSync(dir, { recursive: true });
  const out = {};
  for (const [name, file, empty] of FILES) {
    const src = new URL(`../data/mix/${name}`, import.meta.url);
    let text = JSON.stringify(empty);
    if (existsSync(src)) {
      text = readFileSync(src, 'utf8');
      JSON.parse(text); // 壊れたファイルなら、ここでビルドを止める
    } else if (!quiet) {
      console.warn(`data/mix/${name} がありません。空のデータを組み込みます。`);
    }
    writeFileSync(new URL(file, dir), text);
    out[name] = JSON.parse(text);
  }
  const reports = collectReports();
  writeFileSync(new URL('reports-data.json', dir), JSON.stringify(reports));
  out.reports = reports;
  return out;
}
