// YouTube Music 用のリンクを作れなかった記録の表示用（React に依存しない部分。テストでも使う）

/** 開こうとしたものの名前（パスから）。 */
export function failureLabel(path: string): string {
  const u = new URL(path, 'https://x');
  const p = u.pathname;
  if (p === '/random') return 'ランダムなミックス';
  if (p === '/playlists') return 'ランダムな再生リストのミックス';
  if (p.startsWith('/top/')) return `お気に入り「${decodeURIComponent(p.slice(5))}」`;
  if (p.startsWith('/mixlist/')) return `オリジナルミックスリスト「${decodeURIComponent(p.slice(9))}」`;
  if (p.startsWith('/suggestions/')) return '追加の提案';
  if (p.startsWith('/hand/')) return '手動で追加';
  if (p.startsWith('/cleanup/')) return '整理リスト';
  if (p === '/make') return '作成画面で選んだ曲';
  return p;
}

