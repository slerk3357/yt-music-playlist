// リンクの開き方を決める端末（OS）の選択。ブラウザ（localStorage）に覚える。
// Android なら intent: リンク（開くアプリを指定する。app=intent を付けてサーバーがリダイレクト）、それ以外は https: リンク。
// 「自動」は、画面を開いた端末の User-Agent で判定する。
import { useEffect, useState } from 'react';

export type Os = 'auto' | 'android' | 'ios' | 'pc';
export const OS_OPTIONS: { value: Os; label: string }[] = [
  { value: 'auto', label: '自動判定' },
  { value: 'android', label: 'Android（intent: リンク）' },
  { value: 'ios', label: 'iPhone / iPad（https: リンク）' },
  { value: 'pc', label: 'PC（https: リンク）' },
];

const KEY = 'ytpl-os';
const EVENT = 'ytpl-os-change';

function read(): Os {
  try {
    const v = window.localStorage.getItem(KEY);
    if (v === 'android' || v === 'ios' || v === 'pc') return v;
  } catch {
    // 使えないブラウザでは「自動」
  }
  return 'auto';
}

export function setOs(os: Os) {
  try {
    if (os === 'auto') window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, os);
  } catch {
    // 覚えられなくても、この画面では切り替える
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: os }));
}

/** 選んだ OS（サーバーでの描画と最初の描画では "auto"）。 */
export function useOs(): Os {
  const [os, set] = useState<Os>('auto');
  useEffect(() => {
    set(read());
    const on = (e: Event) => set(((e as CustomEvent).detail as Os) || read());
    const onStorage = (e: StorageEvent) => e.key === KEY && set(read());
    window.addEventListener(EVENT, on);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(EVENT, on);
      window.removeEventListener('storage', onStorage);
    };
  }, []);
  return os;
}

/** intent: リンクを使うか（Android を選んだか、「自動」で Android の端末）。 */
export function useIntentLinks(): boolean {
  const os = useOs();
  const [ua, setUa] = useState(false);
  useEffect(() => setUa(/Android/i.test(navigator.userAgent)), []);
  return os === 'android' || (os === 'auto' && ua);
}
