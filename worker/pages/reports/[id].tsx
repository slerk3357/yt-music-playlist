// 実行レポート1件（Markdown を表示。HTML はそのまま出さない）
import { Link } from '@void/react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Button } from '../../src/components/ui/button';
import type { Props } from './[id].server';

export default function Report({ report, newer, older }: Props) {
  if (!report) {
    return (
      <p className="text-muted-foreground">
        レポートが見つかりません。<Link href="/reports" className="underline">一覧に戻る</Link>
      </p>
    );
  }
  return (
    <>
      <div className="mb-4 flex items-center gap-2">
        <Button asChild size="sm" variant="ghost">
          <Link href="/reports">
            <ChevronLeft />一覧
          </Link>
        </Button>
        <span className="flex-1" />
        <Button asChild size="sm" variant="outline" disabled={!older}>
          {older ? <Link href={`/reports/${older}`}><ChevronLeft />前</Link> : <span><ChevronLeft />前</span>}
        </Button>
        <Button asChild size="sm" variant="outline" disabled={!newer}>
          {newer ? <Link href={`/reports/${newer}`}>次<ChevronRight /></Link> : <span>次<ChevronRight /></span>}
        </Button>
      </div>
      <article className="report text-sm leading-relaxed [overflow-wrap:anywhere]">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          skipHtml
          components={{
            h1: (p) => <h1 className="mb-3 text-xl font-bold" {...p} />,
            h2: (p) => <h2 className="mt-6 mb-2 border-b pb-1 text-base font-semibold" {...p} />,
            h3: (p) => <h3 className="mt-4 mb-1 font-semibold" {...p} />,
            ul: (p) => <ul className="list-disc space-y-1 pl-5" {...p} />,
            ol: (p) => <ol className="list-decimal space-y-1 pl-5" {...p} />,
            a: (p) => <a className="text-primary underline underline-offset-4" {...p} />,
            code: (p) => <code className="bg-muted rounded px-1 py-0.5 text-xs" {...p} />,
            p: (p) => <p className="my-2" {...p} />,
          }}
        >
          {report.body}
        </ReactMarkdown>
      </article>
    </>
  );
}
