// 手で追加してほしい曲（クォータが足りない日に、API で入れる代わりに一時リストで渡す分）。
// 保存は YouTube アプリで行う（一時リストをまとめて再生リストに保存できる）
import { ExternalLink, MonitorPlay, Smartphone } from 'lucide-react';
import { Button } from '../../src/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../src/components/ui/card';
import { PageHeader, asOf } from '../../src/components/page-header';
import type { Props } from './index.server';

export default function Hand({ generatedAt, total, groups }: Props) {
  return (
    <>
      <PageHeader title="手で追加してほしい曲">
        {total} 曲（{asOf(generatedAt)}）。その日の YouTube API の使用量（クォータ）が足りなかったため、システムが入れる代わりに、まとめて保存してほしい曲です。
      </PageHeader>
      <Card className="mb-6">
        <CardContent>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>下のボタンで、曲を一時リストとして <b>YouTube アプリ</b>で開きます（YouTube Music ではなく YouTube です）。</li>
            <li>一時リストを保存するメニューから、見出しの再生リスト（例：「{groups[0]?.name ?? '未仕分け'}」）を選んで、まとめて保存します。</li>
            <li>50曲を超える場合は、ボタンごとに繰り返します。</li>
            <li>次の同期（毎朝）で、入っているかを確かめます。入っていればこの一覧から消え、入っていなければまた表示されます。</li>
          </ol>
        </CardContent>
      </Card>
      <div className="space-y-6">
        {groups.length ? (
          groups.map((g) => (
            <Card key={g.n}>
              <CardHeader>
                <CardTitle>「{g.name}」に追加（{g.items.length} 曲）</CardTitle>
                <CardDescription>
                  <a href={g.playlistUrl} className="inline-flex items-center gap-1 underline-offset-4 hover:underline">
                    「{g.name}」を YouTube で開く <ExternalLink className="size-3" />
                  </a>
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {g.opens.map((o) => (
                  <div key={o.youtube} className="flex flex-wrap items-center gap-2">
                    <span className="w-28 text-sm font-medium">{o.from}〜{o.to}曲目</span>
                    <Button asChild size="sm">
                      <a href={o.youtube}>
                        <MonitorPlay />YouTube アプリで開く
                      </a>
                    </Button>
                    <Button asChild size="sm" variant="outline">
                      <a href={o.intent}>
                        <Smartphone />Android の YouTube アプリで開く
                      </a>
                    </Button>
                  </div>
                ))}
                <details className="text-sm">
                  <summary className="text-muted-foreground cursor-pointer">曲の一覧</summary>
                  <ul className="mt-2 space-y-1">
                    {g.items.map((it) => (
                      <li key={it.id}>
                        <a href={`https://youtu.be/${encodeURIComponent(it.id)}`} className="hover:underline">{it.title}</a>
                        {it.channel ? <span className="text-muted-foreground"> {it.channel}</span> : null}
                      </li>
                    ))}
                  </ul>
                </details>
              </CardContent>
            </Card>
          ))
        ) : (
          <p className="text-muted-foreground">手で追加してほしい曲はありません。</p>
        )}
      </div>
    </>
  );
}
