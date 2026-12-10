// 整理リスト：元の再生リストから手で消してほしい曲（このシステムは動画を消さないため）
import { ExternalLink, ListMusic, MonitorPlay } from 'lucide-react';
import { ShuffleToggle, useShuffle } from '../src/components/shuffle';
import { AppLink } from '../src/components/app-link';
import { Badge } from '../src/components/ui/badge';
import { Button } from '../src/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../src/components/ui/card';
import { PageHeader, asOf } from '../src/components/page-header';
import type { Props } from './cleanup.server';

export default function Cleanup({ generatedAt, total, groups }: Props) {
  const [shuffle] = useShuffle('cleanup', false);
  return (
    <>
      <PageHeader title="整理リスト">
        {total} 曲{asOf(generatedAt)}。昇格や仕分けで別の再生リストに入ったため、元の再生リストから消してほしい曲です。このシステムは曲を消さないので、YouTube で消してください。
      </PageHeader>
      <ShuffleToggle scope="cleanup" fallback={false} className="mb-4" />
      <Card className="mb-6">
        <CardContent>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>見出しの再生リストを YouTube で開き、下の一覧の曲を消します。</li>
            <li>どの曲か確かめたいときは、「一時リストで確かめる」で、消す曲だけを並べて再生できます（一時リストからは消せません）。</li>
            <li>次の同期（毎朝）で、消えていればこの一覧からもなくなります。</li>
          </ol>
        </CardContent>
      </Card>
      <div className="space-y-6">
        {groups.length ? (
          groups.map((g) => (
            <Card key={g.n}>
              <CardHeader>
                <CardTitle className="[overflow-wrap:anywhere]">
                  「{g.name}」から消す（{g.items.length} 曲）
                </CardTitle>
                <CardDescription>
                  <a href={g.playlistUrl} className="inline-flex items-center gap-1 underline-offset-4 hover:underline">
                    「{g.name}」を YouTube で開く <ExternalLink className="size-3" />
                  </a>
                </CardDescription>
                <div className="flex flex-col gap-2 pt-2">
                  {g.opens.map((o) => (
                    <div key={o.youtube} className="flex flex-wrap items-center gap-2">
                      <span className="text-muted-foreground w-full text-xs sm:w-auto">
                        一時リストで確かめる{g.opens.length > 1 ? `（${o.from}〜${o.to}曲目）` : ''}
                      </span>
                      <Button asChild size="sm" variant="outline">
                        <AppLink href={o.youtube} shuffle={shuffle}>
                          <MonitorPlay />YouTube
                        </AppLink>
                      </Button>
                      <Button asChild size="sm" variant="outline">
                        <AppLink href={o.music} shuffle={shuffle}>
                          <ListMusic />Music
                        </AppLink>
                      </Button>
                    </div>
                  ))}
                </div>
              </CardHeader>
              <CardContent>
                <ul className="divide-y">
                  {g.items.map((it) => (
                    <li key={it.id} className="flex gap-3 py-2.5">
                      <img loading="lazy" alt="" src={`https://i.ytimg.com/vi/${encodeURIComponent(it.id)}/default.jpg`} className="aspect-video w-20 shrink-0 rounded bg-black object-cover" />
                      <div className="min-w-0 flex-1 space-y-1">
                        <a href={it.url} className="line-clamp-2 text-sm font-medium [overflow-wrap:anywhere] hover:underline">
                          {it.title}
                        </a>
                        {it.channel ? <p className="text-muted-foreground text-xs">{it.channel}</p> : null}
                        <Badge variant="secondary" className="max-w-full whitespace-normal text-left [overflow-wrap:anywhere]">
                          {it.reason}
                        </Badge>
                      </div>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))
        ) : (
          <p className="text-muted-foreground">整理してほしい曲はありません。</p>
        )}
      </div>
    </>
  );
}
