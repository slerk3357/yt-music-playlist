// すべての画面に共通の枠（ヘッダーと、ハンバーガーメニューのナビゲーション・リンクの開き方）
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Link } from '@void/react';
import { Menu, Music2, X } from 'lucide-react';
import { NativeSelect } from '../src/components/ui/native-select';
import { OS_OPTIONS, setOs, useOs, type Os } from '../src/components/os';
import { TempFailureNotice } from '../src/components/temp-failures';
import '../src/styles.css';

const NAV = [
  { href: '/', label: 'トップ' },
  { href: '/builder', label: '再生リスト' },
  { href: '/suggestions', label: '追加の提案' },
  { href: '/hand', label: '手動で追加' },
  { href: '/cleanup', label: '整理' },
  { href: '/promotions', label: '昇格' },
  { href: '/review', label: '要確認' },
  { href: '/ignored', label: '管理外' },
  { href: '/reports', label: 'レポート' },
] as const;

function OsSelect() {
  const os = useOs();
  return (
    <label className="block space-y-1 text-sm">
      <span className="text-muted-foreground text-xs">リンクの開き方（この端末のブラウザに保存）</span>
      <NativeSelect value={os} onChange={(e) => setOs(e.target.value as Os)} aria-label="リンクの開き方">
        {OS_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </NativeSelect>
    </label>
  );
}

export default function Layout({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const [path, setPath] = useState('');
  // 画面を移ったら（パスが変わったら）メニューを閉じる
  useEffect(() => {
    const p = window.location.pathname;
    if (p !== path) {
      setPath(p);
      setOpen(false);
    }
  });
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const onClick = (e: MouseEvent) => {
      if (panel.current && !panel.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onClick);
    };
  }, [open]);
  const current = NAV.find((n) => (n.href === '/' ? path === '/' : path.startsWith(n.href)));
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-20 border-b bg-background/90 backdrop-blur">
        <div ref={panel} className="relative mx-auto flex max-w-3xl items-center gap-3 px-4 py-2">
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-controls="site-menu"
            aria-label={open ? 'メニューを閉じる' : 'メニューを開く'}
            className="hover:bg-accent -ml-2 rounded-md p-2"
          >
            {open ? <X className="size-5" /> : <Menu className="size-5" />}
          </button>
          <Link href="/" className="flex items-center gap-2 font-semibold">
            <Music2 className="size-5" aria-hidden />
            <span>オリジナルミックス</span>
          </Link>
          {current && current.href !== '/' && <span className="text-muted-foreground truncate text-sm">／ {current.label}</span>}
          {open && (
            <div
              id="site-menu"
              className="bg-card text-card-foreground absolute top-full left-2 mt-1 w-64 max-w-[calc(100vw-1rem)] space-y-3 rounded-lg border p-2 shadow-lg"
            >
              <nav className="flex flex-col text-sm">
                {NAV.map((n) => (
                  <Link
                    key={n.href}
                    href={n.href}
                    onClick={() => setOpen(false)}
                    aria-current={current?.href === n.href ? 'page' : undefined}
                    className="hover:bg-accent hover:text-accent-foreground aria-[current=page]:bg-secondary aria-[current=page]:font-medium rounded-md px-3 py-2"
                  >
                    {n.label}
                  </Link>
                ))}
              </nav>
              <div className="border-t px-1 pt-3 pb-1">
                <OsSelect />
              </div>
            </div>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-6">
        <TempFailureNotice />
        {children}
      </main>
    </div>
  );
}
