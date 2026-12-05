// 管理外・対象外にしたもの：config.yaml の ignore_playlists・ignore_channels・ignore_video_ids・promotion.ignore と、
// 「管理しない曲」に記録した曲（同期が data/mix/review.json に書き出したもの）。戻すときは config.yaml を編集する
import { ExternalLink } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge } from '../src/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../src/components/ui/card';
import { PageHeader, asOf } from '../src/components/page-header';
import type { Props } from './ignored.server';

function Section({ title, about, count, children }: { title: string; about: ReactNode; count: number; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}（{count}）</CardTitle>
        <CardDescription>{about}</CardDescription>
      </CardHeader>
      <CardContent>
        {count ? (
          <details className="text-sm" open={count <= 20}>
            <summary className="text-muted-foreground cursor-pointer">一覧</summary>
            <ul className="mt-2 divide-y">{children}</ul>
          </details>
        ) : (
          <p className="text-muted-foreground text-sm">ありません。</p>
        )}
      </CardContent>
    </Card>
  );
}

function Row({ href, title, sub, badge }: { href?: string; title: string; sub?: string; badge?: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-x-2 py-1.5">
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {href ? (
          <a href={href} className="inline-flex items-center gap-1 hover:underline">
            {title} <ExternalLink className="size-3 shrink-0" />
          </a>
        ) : (
          title
        )}
        {sub ? <span className="text-muted-foreground"> {sub}</span> : null}
      </span>
      {badge}
    </li>
  );
}

export default function Ignored({ generatedAt, playlists, channels, videos, songs, skipped }: Props) {
  const reviewBadge = <Badge variant="secondary">要確認</Badge>;
  return (
    <>
      <PageHeader title="管理外">
        管理外・対象外にした再生リスト・チャンネル・曲です{asOf(generatedAt)}。戻すときは config.yaml を編集します（「管理しない曲」は、その曲を管理している再生リストに入れると戻ります）。
      </PageHeader>
      <div className="space-y-4">
        <Section title="管理外の再生リスト" count={playlists.length}
          about={<><code>ignore_playlists</code>。バックアップもミックスもしません。「要確認」の印は、自動で追加してまだ確かめていないものです。</>}>
          {playlists.map((p) => <Row key={p.id} href={p.url} title={p.name} badge={p.review ? reviewBadge : null} />)}
        </Section>
        <Section title="監視しないチャンネル" count={channels.length}
          about={<><code>ignore_channels</code>。新しい動画を探しません（再生リストに入っている曲は、そのまま管理します）。</>}>
          {channels.map((c) => <Row key={c.id} href={c.url} title={c.name} badge={c.review ? reviewBadge : null} />)}
        </Section>
        <Section title="管理しない曲" count={skipped.length}
          about="「管理しない曲」の再生リストか、画面の「管理しない」で記録した曲（新しい順）。提案・未仕分け・自動の追加の対象にしません。">
          {skipped.map((v) => <Row key={v.id} href={v.url} title={v.title} sub={`${v.channel}・${v.since}・${v.by}`} />)}
        </Section>
        <Section title="自動で入れない動画" count={videos.length}
          about={<><code>ignore_video_ids</code>。どの再生リストにも自動では入れません。</>}>
          {videos.map((v) => <Row key={v.id} href={v.url} title={v.title} sub={v.channel} />)}
        </Section>
        <Section title="昇格させない曲名" count={songs.length}
          about={<><code>promotion.ignore</code>。「昇格」画面で却下した曲もここに入ります。</>}>
          {songs.map((s) => <Row key={s} title={s} />)}
        </Section>
      </div>
    </>
  );
}
