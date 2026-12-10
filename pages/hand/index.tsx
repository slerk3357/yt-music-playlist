// 手動で追加してほしい曲（クォータが足りない日に、API で入れる代わりに一時リストで渡す分と、
// 書き込み待ち：API で入れる予定だったがクォータの都合で入れられなかった曲）。
// 保存は YouTube Music アプリで行う（一時リストをまとめて再生リストに保存できるのは YouTube Music アプリだけ）。
// 入れないと決めた曲は「管理しない」にできる（次の同期で記録し、以後は追加しない）
import { Ban, ExternalLink, ListMusic, MonitorPlay, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Badge } from '../../src/components/ui/badge';
import { Button } from '../../src/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../src/components/ui/card';
import { PageHeader, asOf } from '../../src/components/page-header';
import { ShuffleToggle, useShuffle } from '../../src/components/shuffle';
import { AppLink } from '../../src/components/app-link';
import { SkipNotice } from '../../src/components/skip-notice';
import type { Props } from './index.server';

type Group = Props['groups'][number];
type Item = Group['items'][number];
type State = { action: string; label: string; fixed: boolean; busy?: boolean; error?: string };

async function send(target: string, video: string, action: string) {
  const res = await fetch('/api/decide', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ target, video, action }),
  });
  const r = (await res.json().catch(() => ({}))) as { error?: string; record?: { action: string } | null; label?: string };
  if (!res.ok) throw new Error(r.error || String(res.status));
  return { action: r.record?.action ?? 'none', label: r.label ?? '' };
}

function ItemRow({ g, it, canDecide, state, onChange }: {
  g: Group; it: Item; canDecide: boolean; state: State; onChange: (s: State) => void;
}) {
  const skipped = state.action === 'skip';
  const decide = async (action: string) => {
    onChange({ ...state, busy: true, error: undefined });
    try {
      const r = await send(g.id, it.id, action);
      onChange({ action: r.action, label: r.label, fixed: false });
    } catch (e) {
      onChange({ ...state, busy: false, error: `送信できませんでした: ${(e as Error).message}` });
    }
  };
  return (
    <li className={`flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5 ${skipped ? 'opacity-60' : ''}`}>
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <a href={`https://youtu.be/${encodeURIComponent(it.id)}`} className="hover:underline">{it.title}</a>
        {it.channel ? <span className="text-muted-foreground"> {it.channel}</span> : null}
        {it.waiting && <Badge variant="secondary" className="ml-1 align-middle">書き込み待ち</Badge>}
      </span>
      {canDecide && (
        <span className="flex items-center gap-2">
          {skipped ? (
            !state.fixed && (
              <Button size="sm" variant="ghost" disabled={state.busy} onClick={() => decide('none')}>
                <Undo2 />取り消し
              </Button>
            )
          ) : (
            <Button size="sm" variant="outline" disabled={state.busy || state.fixed} onClick={() => decide('skip')}>
              <Ban />管理しない
            </Button>
          )}
          <span className={`text-xs ${state.error ? 'text-destructive' : 'text-muted-foreground'}`}>
            {state.busy ? '送信中…' : state.error || state.label}
          </span>
        </span>
      )}
    </li>
  );
}

function GroupCard({ g, canDecide }: { g: Group; canDecide: boolean }) {
  const [shuffle] = useShuffle('hand', false);
  const [states, setStates] = useState<Record<string, State>>(() =>
    Object.fromEntries(g.items.map((it) => [it.id, { action: it.action, label: it.label, fixed: it.fixed }])),
  );
  const pending = g.items.filter((it) => states[it.id].action !== 'skip').length;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="[overflow-wrap:anywhere]">「{g.name}」に追加（{pending} 曲）</CardTitle>
        <CardDescription>
          <a href={g.playlistUrl} className="inline-flex items-center gap-1 underline-offset-4 hover:underline">
            「{g.name}」を YouTube で開く <ExternalLink className="size-3" />
          </a>
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {g.opens.map((o) => (
          <div key={o.music} className="flex flex-wrap items-center gap-2">
            <span className="w-28 text-sm font-medium">{o.from}〜{o.to}曲目</span>
            <Button asChild size="sm">
              <AppLink href={o.music} shuffle={shuffle}>
                <ListMusic />YouTube Music で開く
              </AppLink>
            </Button>
            <Button asChild size="sm" variant="outline">
              <AppLink href={o.youtube} shuffle={shuffle}>
                <MonitorPlay />YouTube で開く
              </AppLink>
            </Button>
          </div>
        ))}
        {g.items.some((it) => (states[it.id].action === 'skip') !== (it.action === 'skip')) && (
          <p className="text-muted-foreground text-xs">「管理しない」を変えたあとは、ページを読み込み直すと一時リストに反映されます。</p>
        )}
        <details className="text-sm">
          <summary className="text-muted-foreground cursor-pointer">曲の一覧{canDecide ? '（入れない曲は「管理しない」に）' : ''}</summary>
          <ul className="mt-2 divide-y">
            {g.items.map((it) => (
              <ItemRow
                key={it.id}
                g={g}
                it={it}
                canDecide={canDecide}
                state={states[it.id]}
                onChange={(s) => setStates((prev) => ({ ...prev, [it.id]: s }))}
              />
            ))}
          </ul>
        </details>
      </CardContent>
    </Card>
  );
}

export default function Hand({ generatedAt, total, canDecide, skip, groups }: Props) {
  return (
    <>
      <PageHeader title="手動で追加してほしい曲">
        {total} 曲{asOf(generatedAt)}。その日の YouTube API の使用量（クォータ）が足りなかったため、システムが入れる代わりに、まとめて保存してほしい曲です。
        「書き込み待ち」の曲は、システムが入れる予定だったのに入れられなかった曲です。待てば次の同期以降にシステムが入れますが、先に手動で入れてもかまいません。
      </PageHeader>
      <ShuffleToggle scope="hand" fallback={false} className="mb-4" />
      <Card className="mb-4">
        <CardContent>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>
              下のボタンで、曲を一時リストとして <b>YouTube Music アプリ</b>で開きます（YouTube アプリでは一時リストをまとめて保存できず、1曲ずつの保存になります）。
            </li>
            <li>一時リストを再生リストに保存するメニューから、見出しの再生リスト（例：「{groups[0]?.name ?? '未仕分け'}」）を選んで、まとめて保存します。</li>
            <li>50曲を超える場合は、ボタンごとに繰り返します。</li>
            <li>
              入れないと決めた曲は、先に曲の一覧で<b>「管理しない」</b>にします（一時リストから外れます）。または「{skip?.name ?? '管理しない曲'}」の再生リストに保存しても同じです。
            </li>
            <li>次の同期（毎朝）で、入っているかを確かめます。入っていればこの一覧から消え、入っていなければまた表示されます。</li>
          </ol>
        </CardContent>
      </Card>
      <SkipNotice skip={skip} className="mb-6" />
      <div className="space-y-6">
        {groups.length ? (
          groups.map((g) => <GroupCard key={g.n} g={g} canDecide={canDecide} />)
        ) : (
          <p className="text-muted-foreground">手動で追加してほしい曲はありません。</p>
        )}
      </div>
    </>
  );
}
