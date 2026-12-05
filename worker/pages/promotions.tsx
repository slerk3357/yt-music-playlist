// 昇格した曲：「その他の曲」などに同じ曲がたまって「お気に入りの曲」に昇格した曲の一覧。
// 誤った昇格（特にアーティスト名を曲名と取り違えたもの）は、曲が実際にその再生リストに入るまで却下できる。次の同期で config.yaml の songs から外し、
// promotion.ignore に足す（もう昇格しない）。作った再生リストは、このシステムでは消さないので YouTube で削除してもらう
import { AlertTriangle, Check, ExternalLink, Undo2, X } from 'lucide-react';
import { useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '../src/components/ui/alert';
import { Badge } from '../src/components/ui/badge';
import { Button } from '../src/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../src/components/ui/card';
import { Switch } from '../src/components/ui/switch';
import { PageHeader, asOf } from '../src/components/page-header';
import type { Props } from './promotions.server';

type Item = Props['items'][number];

type State = { action: string; applied: boolean; label: string; busy: boolean; error: string };

function PromotionCard({ it, canDecide, state, setState, hide }: {
  it: Item; canDecide: boolean; state: State; setState: (f: (s: State) => State) => void; hide: boolean;
}) {
  const send = async (action: string) => {
    if (action === 'reject' && it.playlistUrl &&
      !window.confirm(`「${it.name}」の昇格を却下します。\n作成済みの再生リスト「${it.playlistName}」は自動では消えないので、YouTube で削除してください。`)) return;
    setState((s) => ({ ...s, busy: true, error: '' }));
    try {
      const res = await fetch('/api/promotion', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ name: it.name, action }),
      });
      const r = (await res.json().catch(() => ({}))) as { error?: string; record?: { action: string } | null; label?: string };
      if (!res.ok) throw new Error(r.error || String(res.status));
      setState(() => ({ action: r.record?.action ?? '', applied: false, label: r.label ?? '', busy: false, error: '' }));
    } catch (e) {
      setState((s) => ({ ...s, busy: false, error: `送信できませんでした: ${(e as Error).message}` }));
    }
  };
  const rejected = state.action === 'reject';
  const approved = state.action === 'approve';
  if (hide && (rejected || approved) && !state.busy) return null;
  return (
    <Card className={rejected ? 'opacity-80' : ''}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
          {it.name}
          {rejected && <Badge variant="destructive">{state.applied ? '却下済み' : '却下予定'}</Badge>}
          {approved && <Badge variant="secondary">承認</Badge>}
        </CardTitle>
        <CardDescription>
          {it.promotedAt} に昇格（本家/カバー {it.versions} 曲）
          {it.playlistUrl ? (
            <>
              ・
              <a href={it.playlistUrl} className="inline-flex items-center gap-1 underline-offset-4 hover:underline">
                再生リスト「{it.playlistName}」（{it.count} 曲） <ExternalLink className="size-3" />
              </a>
            </>
          ) : (
            '・再生リストはまだ作っていません'
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {it.examples.length > 0 && (
          <ul className="text-sm">
            <li className="text-muted-foreground text-xs">入れる予定の曲</li>
            {it.examples.map((e) => (
              <li key={e.id} className="truncate">
                <a href={`https://youtu.be/${encodeURIComponent(e.id)}`} className="hover:underline">{e.title}</a>
                {e.channel ? <span className="text-muted-foreground"> {e.channel}</span> : null}
              </li>
            ))}
            {it.count > it.examples.length && <li className="text-muted-foreground text-xs">ほか {it.count - it.examples.length} 曲</li>}
          </ul>
        )}
        {rejected && it.playlistUrl && (
          <Alert>
            <AlertTriangle />
            <AlertTitle className="line-clamp-none">再生リスト「{it.playlistName}」を YouTube で削除してください</AlertTitle>
            <AlertDescription>
              <p>このシステムは再生リストを消しません。同期で却下を反映したあとも、削除するまで「要確認」に出ます（入っている曲は、ほかの再生リストにも入っています）。</p>
              <a href={it.playlistUrl} className="inline-flex items-center gap-1 underline underline-offset-4">
                再生リストを開く <ExternalLink className="size-3" />
              </a>
            </AlertDescription>
          </Alert>
        )}
        {canDecide && (
          <div className="flex flex-wrap items-center gap-2">
            {!(rejected && state.applied) && (
              <>
                <Button size="sm" variant={approved ? 'default' : 'outline'} disabled={state.busy || approved} onClick={() => send('approve')}>
                  <Check />承認
                </Button>
                <Button size="sm" variant="outline" disabled={state.busy || rejected} onClick={() => send('reject')}>
                  <X />昇格を却下
                </Button>
                {(rejected || approved) && (
                  <Button size="sm" variant="ghost" disabled={state.busy} onClick={() => send('none')}>
                    <Undo2 />取り消し
                  </Button>
                )}
              </>
            )}
            <span className={`text-xs ${state.error ? 'text-destructive' : 'text-muted-foreground'}`}>
              {state.busy ? '送信中…' : state.error || state.label}
            </span>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function Promotions({ generatedAt, canDecide, items }: Props) {
  const [hide, setHide] = useState(true);
  const [states, setStates] = useState<Record<string, State>>(() =>
    Object.fromEntries(items.map((it) => [it.name, { action: it.action, applied: it.applied, label: it.label, busy: false, error: '' }])),
  );
  const decided = items.filter((it) => ['approve', 'reject'].includes(states[it.name].action)).length;
  return (
    <>
      <PageHeader title="昇格した曲">
        {items.length} 曲{asOf(generatedAt)}。「その他の曲」などに同じ曲がたまったため「お気に入りの曲」に昇格し、まだその再生リストに曲が入っていないものです（新しい順）。
      </PageHeader>
      <Card className="mb-4">
        <CardContent className="space-y-2 text-sm">
          <p>
            正しい昇格なら<b>「承認」</b>（確認済みの印。設定は変えません）、
            曲名ではないもの（特に<b>アーティスト名</b>）で昇格していたら、<b>「昇格を却下」</b>を押します。次の同期で config.yaml の
            <code>songs</code> から外し、<code>promotion.ignore</code> に足すので、もう昇格しません。
          </p>
          <p>
            却下できるのは、昇格してから<b>曲が実際にその再生リストに入るまで</b>です（入ったものはこの一覧から消えます）。
            <b>再生リストを作成済みの場合は、YouTube で削除してください。</b>このシステムは再生リストを消さないため、削除するまで「要確認」に出ます。
          </p>
        </CardContent>
      </Card>
      {!canDecide && (
        <Alert className="mb-4">
          <AlertDescription>決定の保存先（D1）が使えないため、却下できません。</AlertDescription>
        </Alert>
      )}
      <label className="mb-4 flex items-center gap-2 text-sm">
        <Switch checked={hide} onCheckedChange={setHide} /> 確認済み（承認・却下）を隠す
        <span className="text-muted-foreground text-xs">（{decided} 曲）</span>
      </label>
      <div className="space-y-4">
        {items.length ? items.map((it) => (
          <PromotionCard
            key={it.name}
            it={it}
            canDecide={canDecide}
            hide={hide}
            state={states[it.name]}
            setState={(f) => setStates((prev) => ({ ...prev, [it.name]: f(prev[it.name]) }))}
          />
        ))
          : <p className="text-muted-foreground">昇格した曲はありません。</p>}
      </div>
    </>
  );
}
