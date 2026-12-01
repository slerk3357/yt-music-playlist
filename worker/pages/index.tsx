// メニュー：ミックスを開くリンクと、管理画面への入り口
import { Link } from '@void/react';
import { ClipboardCheck, Hand, ListChecks, ListMusic, ListPlus, Shuffle, Star } from 'lucide-react';
import type { ReactNode } from 'react';
import { Alert, AlertDescription, AlertTitle } from '../src/components/ui/alert';
import { Badge } from '../src/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../src/components/ui/card';
import { PageHeader, asOf } from '../src/components/page-header';
import type { Props } from './index.server';

// ミックスは YouTube Music へリダイレクトするので、画面遷移ではなく普通のリンクで開く
function MixLink({ href, icon, label, note }: { href: string; icon: ReactNode; label: string; note?: string }) {
  return (
    <a
      href={href}
      className="hover:bg-accent flex items-center gap-3 rounded-lg border px-4 py-3 transition-colors active:scale-[0.99]"
    >
      <span className="bg-secondary text-secondary-foreground flex size-9 items-center justify-center rounded-md">{icon}</span>
      <span className="flex-1 font-medium">{label}</span>
      {note ? <span className="text-muted-foreground text-xs">{note}</span> : null}
    </a>
  );
}

function ManageLink({ href, icon, label, count, unit }: { href: string; icon: ReactNode; label: string; count: number; unit: string }) {
  return (
    <Link href={href} className="hover:bg-accent flex items-center gap-3 rounded-lg px-3 py-2.5 transition-colors">
      {icon}
      <span className="flex-1">{label}</span>
      <Badge variant={count ? 'default' : 'secondary'}>
        {count} {unit}
      </Badge>
    </Link>
  );
}

export default function Menu({ generatedAt, playlists, videos, tops, counts }: Props) {
  return (
    <>
      <PageHeader title="オリジナルミックス">
        {playlists} 再生リスト・のべ {videos} 曲（{asOf(generatedAt)}）。開くたびに選び直します。
      </PageHeader>

      <div className="space-y-3">
        {counts.hand > 0 && (
          <Alert variant="warning">
            <Hand />
            <AlertTitle>手で追加してほしい曲が {counts.hand} 曲あります</AlertTitle>
            <AlertDescription>
              <Link href="/hand" className="underline underline-offset-4">手順と一時リストを開く</Link>
            </AlertDescription>
          </Alert>
        )}
        {counts.review > 0 && (
          <Alert variant="warning">
            <ClipboardCheck />
            <AlertTitle>要確認の項目が {counts.review} 件あります</AlertTitle>
            <AlertDescription>
              <Link href="/review" className="underline underline-offset-4">一覧を開く</Link>
            </AlertDescription>
          </Alert>
        )}
      </div>

      <section className="mt-6 space-y-2">
        <MixLink href="/random" icon={<Shuffle className="size-5" />} label="完全ランダム" />
        <MixLink href="/playlists?k=3" icon={<ListMusic className="size-5" />} label="ランダム再生リスト" note="3つの再生リストから" />
        <Link
          href="/builder"
          className="hover:bg-accent flex items-center gap-3 rounded-lg border px-4 py-3 transition-colors active:scale-[0.99]"
        >
          <span className="bg-secondary text-secondary-foreground flex size-9 items-center justify-center rounded-md">
            <ListChecks className="size-5" />
          </span>
          <span className="flex-1 font-medium">一時リストを作る</span>
          <span className="text-muted-foreground text-xs">曲を検索して選ぶ</span>
        </Link>
      </section>

      <section className="mt-8">
        <h2 className="text-muted-foreground mb-2 text-sm font-semibold">特にお気に入りのチャンネル</h2>
        <div className="space-y-2">
          {tops.length ? (
            tops.map((t) => (
              <MixLink key={t.href} href={t.href} icon={<Star className="size-5" />} label={`${t.name} ミックス`} note={`${t.playlists} 再生リスト`} />
            ))
          ) : (
            <p className="text-muted-foreground text-sm">なし</p>
          )}
        </div>
      </section>

      <Card className="mt-8 gap-2">
        <CardHeader>
          <CardTitle>管理</CardTitle>
          <CardDescription>毎日の同期で使う決定と、確認が必要なもの</CardDescription>
        </CardHeader>
        <CardContent className="space-y-1 px-2">
          <ManageLink href="/suggestions" icon={<ListPlus className="size-4" />} label="追加の提案" count={counts.suggestions} unit="件" />
          <ManageLink href="/hand" icon={<Hand className="size-4" />} label="手で追加してほしい曲" count={counts.hand} unit="曲" />
          <ManageLink href="/review" icon={<ClipboardCheck className="size-4" />} label="要確認" count={counts.review} unit="件" />
        </CardContent>
      </Card>

      <p className="text-muted-foreground mt-6 text-xs">
        Android でブラウザが開く場合は、URL に <code>?app=intent</code> を付けてください（
        <a href="/random?app=intent" className="underline underline-offset-4">完全ランダム（Android アプリを指定）</a>）。
      </p>
    </>
  );
}
