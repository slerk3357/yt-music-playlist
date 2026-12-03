// 実行レポートの一覧（新しい順。リポジトリの reports/<年>/<月>/ にあるもの）
import { Link } from '@void/react';
import { ChevronRight, TriangleAlert } from 'lucide-react';
import { Badge } from '../../src/components/ui/badge';
import { PageHeader } from '../../src/components/page-header';
import type { Props } from './index.server';

export default function Reports({ reports }: Props) {
  return (
    <>
      <PageHeader title="実行レポート">
        毎日の同期などの結果です（新しい順。リポジトリの <code>reports/</code> にも残っています）。
      </PageHeader>
      {reports.length ? (
        <ul className="divide-y rounded-xl border">
          {reports.map((r) => (
            <li key={r.id}>
              <Link href={`/reports/${r.id}`} className="hover:bg-accent flex items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{r.at}</span>
                  <span className="text-muted-foreground block text-xs">{r.kind}</span>
                </span>
                {r.warnings > 0 && (
                  <Badge variant="warning">
                    <TriangleAlert />警告あり
                  </Badge>
                )}
                <ChevronRight className="text-muted-foreground size-4" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">レポートはまだありません。</p>
      )}
    </>
  );
}
