// メニュー：ミックスを開くリンクと、管理画面への入り口
import { Link } from '@void/react';
import { ArrowUpCircle, Layers, Pencil, ClipboardCheck, Eraser, FileText, Hand, ListChecks, ListMusic, ListPlus, MonitorPlay, Shuffle, Star } from 'lucide-react';
import { AppLink } from '../src/components/app-link';
import type { ReactNode } from 'react';
import { Alert, AlertDescription, AlertTitle } from '../src/components/ui/alert';
import { Badge } from '../src/components/ui/badge';
import { Button } from '../src/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../src/components/ui/card';
import { PageHeader, asOf } from '../src/components/page-header';
import { useState } from 'react';
import { MixlistsEditor } from '../src/components/mixlists';
import { ShuffleToggle, useShuffle } from '../src/components/shuffle';
import { SkipNotice } from '../src/components/skip-notice';
import type { Props } from './index.server';

// ミックスは YouTube Music か YouTube へリダイレクトするので、画面遷移ではなく普通のリンクで開く
function MixLink({ href, icon, label, note }: { href: string; icon: ReactNode; label: string; note?: string }) {
  const join = href.includes('?') ? '&' : '?';
  const [shuffle] = useShuffle('mix', false);
  return (
    <div className="flex items-center gap-3 rounded-lg border px-4 py-3">
      <span className="bg-secondary text-secondary-foreground flex size-9 shrink-0 items-center justify-center rounded-md">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium [overflow-wrap:anywhere]">{label}</span>
        {note ? <span className="text-muted-foreground block text-xs">{note}</span> : null}
      </span>
      <span className="flex shrink-0 flex-col gap-1.5 sm:flex-row">
        <Button asChild size="sm">
          <AppLink href={href} shuffle={shuffle} aria-label={`${label} を YouTube Music で開く`}>
            <ListMusic />Music
          </AppLink>
        </Button>
        <Button asChild size="sm" variant="outline">
          <AppLink href={`${href}${join}to=youtube`} shuffle={shuffle} aria-label={`${label} を YouTube で開く`}>
            <MonitorPlay />YouTube
          </AppLink>
        </Button>
      </span>
    </div>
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

export default function Menu({ generatedAt, playlists, videos, tops, mixlists, counts, skip }: Props) {
  const [editing, setEditing] = useState(false);
  return (
    <>
      <PageHeader title="オリジナルミックス">
        {playlists} 再生リスト・のべ {videos} 曲{asOf(generatedAt)}。開くたびに選び直します。
      </PageHeader>

      <div className="space-y-3">
        {counts.hand > 0 && (
          <Alert variant="warning">
            <Hand />
            <AlertTitle>手動で追加してほしい曲が {counts.hand} 曲あります</AlertTitle>
            <AlertDescription>
              <Link href="/hand" className="underline underline-offset-4">手順と一時リストを開く</Link>
            </AlertDescription>
          </Alert>
        )}
        {counts.cleanup > 0 && (
          <Alert variant="warning">
            <Eraser />
            <AlertTitle>整理してほしい曲が {counts.cleanup} 曲あります</AlertTitle>
            <AlertDescription>
              <Link href="/cleanup" className="underline underline-offset-4">整理リストを開く</Link>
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
        <ShuffleToggle scope="mix" fallback={false} className="mb-1" />
        <MixLink href="/random" icon={<Shuffle className="size-5" />} label="完全ランダム" />
        <MixLink href="/playlists?k=3" icon={<ListMusic className="size-5" />} label="ランダム再生リスト" note="3つの再生リストから" />
        <Link
          href="/builder"
          className="hover:bg-accent flex items-center gap-3 rounded-lg border px-4 py-3 transition-colors active:scale-[0.99]"
        >
          <span className="bg-secondary text-secondary-foreground flex size-9 items-center justify-center rounded-md">
            <ListChecks className="size-5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium">作成</span>
            <span className="text-muted-foreground block text-xs">オリジナルミックスリストを作る（再生リスト・チャンネル・曲を選ぶ）</span>
          </span>
        </Link>
      </section>

      <section className="mt-8">
        <div className="mb-2 flex items-center gap-2">
          <h2 className="text-muted-foreground flex-1 text-sm font-semibold">オリジナルミックスリスト</h2>
          {mixlists.length > 0 && !editing && (
            <Button size="sm" variant="ghost" className="h-7" onClick={() => setEditing(true)}>
              <Pencil />並べ替え・名前の変更
            </Button>
          )}
        </div>
        <div className="space-y-2">
          {editing ? (
            <MixlistsEditor mixlists={mixlists} onDone={() => window.location.reload()} />
          ) : mixlists.length ? (
            mixlists.map((g) => (
              <MixLink
                key={g.href}
                href={g.href}
                icon={<Layers className="size-5" />}
                label={g.name}
                note={`${g.summary}${g.playlists.length ? `（${g.playlists.join('、')}）` : ''}${g.pending ? '・未同期' : ''}`}
              />
            ))
          ) : (
            <p className="text-muted-foreground text-sm">
              なし（「<Link href="/builder" className="underline underline-offset-4">作成</Link>」で条件を決めて、名前を付けて保存できます）
            </p>
          )}
        </div>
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
          <ManageLink href="/hand" icon={<Hand className="size-4" />} label="手動で追加してほしい曲" count={counts.hand} unit="曲" />
          <ManageLink href="/cleanup" icon={<Eraser className="size-4" />} label="整理リスト（手で消してほしい曲）" count={counts.cleanup} unit="曲" />
          <ManageLink href="/promotions" icon={<ArrowUpCircle className="size-4" />} label="昇格した曲（誤った昇格は却下）" count={counts.promotions} unit="曲" />
          <ManageLink href="/review" icon={<ClipboardCheck className="size-4" />} label="要確認" count={counts.review} unit="件" />
          <Link href="/reports" className="hover:bg-accent flex items-center gap-3 rounded-lg px-3 py-2.5 transition-colors">
            <FileText className="size-4" />
            <span className="flex-1">実行レポート</span>
          </Link>
        </CardContent>
      </Card>

      <SkipNotice skip={skip} className="mt-6" />

      <p className="text-muted-foreground mt-6 text-xs">
        Android では、押したボタンのアプリ（YouTube Music / YouTube）を指定して開きます。
      </p>
    </>
  );
}
