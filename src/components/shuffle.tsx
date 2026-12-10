// 一時リストの曲をランダムに並べ替えるかのトグル。画面ごと（scope）に、このブラウザに覚えておく。
// リンクには shuffle=1 / shuffle=0 を付ける（サーバーが並べ替える。src/app.js）
import { Shuffle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Switch } from './ui/switch';

const KEY = (scope: string) => `ytpl-shuffle-${scope}`;
const EVENT = 'ytpl-shuffle';

function read(scope: string, fallback: boolean) {
  try {
    const v = localStorage.getItem(KEY(scope));
    return v === '1' ? true : v === '0' ? false : fallback;
  } catch {
    return fallback;
  }
}

/** [並べ替えるか, 変える]。同じ画面の同じ scope のトグルとリンクはそろって変わる。 */
export function useShuffle(scope: string, fallback: boolean): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(fallback);
  useEffect(() => {
    setOn(read(scope, fallback));
    const sync = (e: Event) => (e as CustomEvent<string>).detail === scope && setOn(read(scope, fallback));
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, [scope, fallback]);
  const set = (v: boolean) => {
    setOn(v);
    try {
      localStorage.setItem(KEY(scope), v ? '1' : '0');
    } catch {
      // 覚えられない環境では、この画面の間だけ
    }
    window.dispatchEvent(new CustomEvent(EVENT, { detail: scope }));
  };
  return [on, set];
}

/** href に shuffle=1 / 0 を付ける。 */
export function withShuffle(href: string, on: boolean) {
  const clean = href.replace(/([?&])shuffle=[^&]*(&|$)/, (_, a, b) => (b ? a : '')).replace(/[?&]$/, '');
  return `${clean}${clean.includes('?') ? '&' : '?'}shuffle=${on ? 1 : 0}`;
}

export function ShuffleToggle({ scope, fallback, className }: { scope: string; fallback: boolean; className?: string }) {
  const [on, set] = useShuffle(scope, fallback);
  const id = `shuffle-${scope}`;
  return (
    <label htmlFor={id} className={`inline-flex cursor-pointer items-center gap-2 text-sm ${className ?? ''}`}>
      <Switch id={id} checked={on} onCheckedChange={set} aria-label="一時リストをランダムに並べ替える" />
      <Shuffle className="text-muted-foreground size-4" aria-hidden />
      <span>一時リストをランダムに並べ替える</span>
    </label>
  );
}
