// YouTube が一時リストの作成に応じず、YouTube Music 用のリンクを作れなかった記録（このブラウザの localStorage）。
// 記録するのは、一時リストを作れなかったときの画面（src/app.js の fallbackPage）と、「再生リスト」画面の「リンクを作る」。
// すべての画面の上にお知らせとして出し、消すまで残す
import { AlertTriangle, RotateCw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { Button } from './ui/button';
import { failureLabel } from '../temp-failures.ts';

const KEY = 'ytpl-temp-failures'; // src/app.js の FAILURE_KEY と同じ
const MAX = 50;
const EVENT = 'ytpl-temp-failures-change';

export type Failure = { at: string; path: string; count: number };

function read(): Failure[] {
  try {
    const a = JSON.parse(window.localStorage.getItem(KEY) || '[]');
    return Array.isArray(a) ? a.filter((f) => f && typeof f.path === 'string') : [];
  } catch {
    return [];
  }
}

function write(a: Failure[]) {
  try {
    if (a.length) window.localStorage.setItem(KEY, JSON.stringify(a.slice(0, MAX)));
    else window.localStorage.removeItem(KEY);
  } catch {
    // 保存できない環境では残さない
  }
  window.dispatchEvent(new Event(EVENT));
}

export function recordFailure(path: string, count: number) {
  write([{ at: new Date().toISOString(), path, count }, ...read()]);
}

const jst = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export function TempFailureNotice() {
  const [list, setList] = useState<Failure[]>([]);
  useEffect(() => {
    const load = () => setList(read());
    load();
    const onStorage = (e: StorageEvent) => e.key === KEY && load();
    window.addEventListener(EVENT, load);
    window.addEventListener('storage', onStorage);
    window.addEventListener('pageshow', load); // 戻るボタンで戻ったときも読み直す
    return () => {
      window.removeEventListener(EVENT, load);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', load);
    };
  }, []);
  if (!list.length) return null;
  return (
    <Alert className="mb-4 border-amber-500/50">
      <AlertTriangle />
      <AlertTitle className="line-clamp-none">YouTube Music 用のリンクを作れなかった記録（{list.length} 件）</AlertTitle>
      <AlertDescription>
        <p>YouTube が一時リストの作成に応じなかったものです（このブラウザに保存）。少し時間をおいて「もう一度」を押してください。</p>
        <details className="w-full">
          <summary className="cursor-pointer">一覧</summary>
          <ul className="mt-1 space-y-1">
            {list.map((f, i) => (
              <li key={`${f.at}-${i}`} className="flex flex-wrap items-center gap-x-2">
                <span className="tabular-nums">{jst(f.at)}</span>
                <span className="min-w-0 flex-1">{failureLabel(f.path)}（{f.count} 曲）</span>
                <a href={f.path} className="inline-flex items-center gap-1 underline underline-offset-4">
                  <RotateCw className="size-3" />もう一度
                </a>
                <button type="button" className="text-muted-foreground underline underline-offset-4" onClick={() => write(list.filter((_, j) => j !== i))}>
                  消す
                </button>
              </li>
            ))}
          </ul>
        </details>
        <Button size="sm" variant="outline" className="mt-2" onClick={() => write([])}>
          <Trash2 />記録をすべて消す
        </Button>
      </AlertDescription>
    </Alert>
  );
}
