// 要確認：config.yaml で「# 要確認」が付いている項目（同期が data/mix/review.json に書き出したもの）
import { ExternalLink, PlayCircle } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../src/components/ui/card';
import { PageHeader, asOf } from '../src/components/page-header';
import type { Props } from './review.server';

export default function Review({ generatedAt, total, sections }: Props) {
  return (
    <>
      <PageHeader title="要確認">
        {total} 件{asOf(generatedAt)}。config.yaml で「# 要確認」が付いている項目です。コメントを消すか項目を移すと、次の同期のあとにこの一覧から消えます。
      </PageHeader>
      <div className="space-y-6">
        {sections.length ? (
          sections.map((s) => (
            <Card key={s.kind}>
              <CardHeader>
                <CardTitle>
                  {s.title}（{s.items.length} 件）
                </CardTitle>
                <CardDescription className="space-y-1">
                  <p>{s.about}</p>
                  <p>
                    <b className="text-foreground">確認したら：</b>
                    {s.todo}
                  </p>
                </CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="divide-y">
                  {s.items.map((it) => (
                    <li key={it.id} className="py-2.5">
                      <a href={it.url} className="inline-flex items-center gap-1 font-medium hover:underline">
                        {it.name} <ExternalLink className="size-3" />
                      </a>
                      <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
                        <code>{it.id}</code>
                        {it.note ? `・${it.note}` : ''}
                      </p>
                      {it.videoUrl && (
                        <a href={it.videoUrl} className="mt-1 inline-flex items-center gap-1 text-sm underline-offset-4 hover:underline">
                          <PlayCircle className="size-4" />理由の曲を YouTube で開く
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))
        ) : (
          <p className="text-muted-foreground">要確認の項目はありません。</p>
        )}
      </div>
    </>
  );
}
