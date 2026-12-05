import type { ReactNode } from 'react';

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-6 space-y-1">
      <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
      {children ? <div className="text-muted-foreground text-sm">{children}</div> : null}
    </div>
  );
}

export function asOf(at: string | null) {
  // 括弧ごと返す（日時がなければ何も出さない）
  return at ? `（${at.slice(0, 16).replace('T', ' ')} 時点）` : '';
}
