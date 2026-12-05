// すべての画面に共通の枠（ヘッダーとナビゲーション）
import type { ReactNode } from 'react';
import { Link } from '@void/react';
import { Music2 } from 'lucide-react';
import '../src/styles.css';

const NAV = [
  { href: '/', label: 'ミックス' },
  { href: '/builder', label: '再生リスト' },
  { href: '/suggestions', label: '追加の提案' },
  { href: '/hand', label: '手動で追加' },
  { href: '/cleanup', label: '整理' },
  { href: '/promotions', label: '昇格' },
  { href: '/review', label: '要確認' },
  { href: '/reports', label: 'レポート' },
] as const;

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-10 border-b bg-background/90 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-2">
          <Link href="/" className="flex items-center gap-2 font-semibold">
            <Music2 className="size-5" aria-hidden />
            <span className="hidden sm:inline">オリジナルミックス</span>
          </Link>
          <nav className="-mx-1 flex flex-1 gap-1 overflow-x-auto text-sm">
            {NAV.map((n) => (
              <Link
                key={n.href}
                href={n.href}
                className="text-muted-foreground hover:bg-accent hover:text-accent-foreground aria-[current=page]:bg-secondary aria-[current=page]:text-foreground rounded-md px-2.5 py-1.5 whitespace-nowrap"
              >
                {n.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-6">{children}</main>
    </div>
  );
}
