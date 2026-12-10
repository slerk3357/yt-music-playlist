// 追加の提案：曲ごとに再生して確かめ、追加・その他の曲に追加・別の再生リストへ追加・管理しない・却下を選ぶ（/api/decide に送る）
import { Ban, Check, CornerUpRight, ExternalLink, ListMusic, ListPlus, MonitorPlay, Undo2, X } from 'lucide-react';
import { useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '../../src/components/ui/alert';
import { Badge } from '../../src/components/ui/badge';
import { Button } from '../../src/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../src/components/ui/card';
import { SearchSelect } from '../../src/components/multi-picker';
import { Switch } from '../../src/components/ui/switch';
import { PageHeader, asOf } from '../../src/components/page-header';
import { ShuffleToggle, useShuffle } from '../../src/components/shuffle';
import { AppLink } from '../../src/components/app-link';
import { VideoThumb } from '../../src/components/video-thumb';
import { SkipNotice } from '../../src/components/skip-notice';
import type { Props } from './index.server';

type Group = Props['groups'][number];
type Item = Group['items'][number];
type State = { action: string; label: string; fixed: boolean; dest?: string | null; busy?: boolean; error?: string };
type Dest = Props['destinations'][number];

// 長い再生リスト名・曲名でも、画面の幅を超えずに折り返す（ボタンとバッジは既定では折り返さないため）
const WRAP = 'h-auto min-h-8 max-w-full py-1.5 whitespace-normal text-left [overflow-wrap:anywhere]';
const BADGE_WRAP = 'max-w-full whitespace-normal text-left [overflow-wrap:anywhere]';

const decided = (s: State) => !!s.action && s.action !== 'none';

async function send(target: string, video: string, action: string, dest?: string) {
  const res = await fetch('/api/decide', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ target, video, action, ...(dest ? { dest } : {}) }),
  });
  const r = (await res.json().catch(() => ({}))) as { error?: string; record?: { action: string; dest?: string | null } | null; label?: string };
  if (!res.ok) throw new Error(r.error || String(res.status));
  return { record: r.record ?? null, label: r.label ?? '' };
}

function ItemRow({ g, it, misc, dests, state, onChange, hidden }: {
  g: Group; it: Item; misc: Props['misc']; dests: Dest[]; state: State; onChange: (s: State) => void; hidden: boolean;
}) {
  // 「別の再生リストに追加」の候補：提案先・「その他の曲」（専用のボタンがある）・すでに入っている再生リストは除く
  const choices = dests.filter((d) => d.id !== g.id && d.id !== misc?.id && !it.in.includes(d.name));
  const [dest, setDest] = useState('');
  if (hidden) return null;
  const decide = async (action: string, to?: string) => {
    onChange({ ...state, busy: true, error: undefined });
    try {
      const r = await send(g.id!, it.id, action, to);
      onChange({ action: r.record?.action ?? 'none', label: r.label, fixed: state.fixed, dest: r.record?.dest ?? null });
    } catch (e) {
      onChange({ ...state, busy: false, error: `送信できませんでした: ${(e as Error).message}` });
    }
  };
  const off = state.fixed || state.busy;
  return (
    <li className={`flex flex-col gap-3 py-4 sm:flex-row ${decided(state) ? 'opacity-60' : ''}`}>
      <VideoThumb id={it.id} title={it.title} />
      <div className="min-w-0 flex-1 space-y-1.5">
        <a href={`https://youtu.be/${encodeURIComponent(it.id)}`} className="line-clamp-2 font-medium [overflow-wrap:anywhere] hover:underline">
          {it.title}
        </a>
        <p className="text-muted-foreground text-xs">
          {it.channel}
          {it.date ? `・${it.date}` : ''}
        </p>
        <div className="flex flex-wrap gap-1">
          <Badge variant="secondary" className={BADGE_WRAP}>{it.reason}</Badge>
          {it.in.length > 0 && <Badge variant="outline" className={BADGE_WRAP}>今入っている: {it.in.join('、')}</Badge>}
          {it.others.length > 0 && <Badge variant="outline" className={BADGE_WRAP}>ほかの提案先: {it.others.join('、')}</Badge>}
        </div>
        {it.canDecide && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button size="sm" className={WRAP} disabled={off || state.action === 'add'} onClick={() => decide('add')}>
              <Check />「{g.name}」に追加
            </Button>
            {it.canMisc && misc && (
              <Button size="sm" variant="secondary" className={WRAP} disabled={off || state.action === 'misc'} onClick={() => decide('misc')}>
                <ListPlus />「{misc.name}」に追加
              </Button>
            )}
            {it.canSkip && (
              <Button size="sm" variant="outline" disabled={off || state.action === 'skip'} onClick={() => decide('skip')}>
                <Ban />管理しない
              </Button>
            )}
            <Button size="sm" variant="outline" disabled={off || state.action === 'reject'} onClick={() => decide('reject')}>
              <X />却下
            </Button>
            {choices.length > 0 && (
              <span className="flex max-w-full min-w-0 items-center gap-1">
                <SearchSelect
                  label="別の再生リスト"
                  placeholder="別の再生リストへ…"
                  options={choices.map((d) => ({ value: d.id, label: d.name }))}
                  value={dest}
                  onChange={setDest}
                  disabled={off}
                  className="w-44 shrink"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={off || !dest || (state.action === 'other' && state.dest === dest)}
                  onClick={() => decide('other', dest)}
                >
                  <CornerUpRight />追加
                </Button>
              </span>
            )}
            {decided(state) && !state.fixed && (
              <Button size="sm" variant="ghost" disabled={state.busy} onClick={() => decide('none')}>
                <Undo2 />取り消し
              </Button>
            )}
            <span className={`text-xs ${state.error ? 'text-destructive' : 'text-muted-foreground'}`}>
              {state.busy ? '送信中…' : state.error || state.label}
            </span>
          </div>
        )}
      </div>
    </li>
  );
}

function GroupCard({ g, misc, dests, hide }: { g: Group; misc: Props['misc']; dests: Dest[]; hide: boolean }) {
  const [shuffle] = useShuffle('suggestions', false);
  const [states, setStates] = useState<Record<string, State>>(() =>
    Object.fromEntries(g.items.map((it) => [it.id, { action: it.action, label: it.label, fixed: it.fixed, dest: it.dest }])),
  );
  const left = g.items.filter((it) => !decided(states[it.id])).length;
  return (
    <Card id={`g${g.n}`} className="scroll-mt-16">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
          提案先: {g.name}
          <Badge variant={left ? 'default' : 'secondary'}>未決定 {left} / {g.items.length} 曲</Badge>
        </CardTitle>
        <CardDescription className="flex flex-wrap gap-2 pt-1">
          {g.playlistUrl ? (
            <a href={g.playlistUrl} className="inline-flex items-center gap-1 underline-offset-4 hover:underline">
              提案先を YouTube で開く <ExternalLink className="size-3" />
            </a>
          ) : (
            <span>提案先の再生リストが見つからないため、ここでは決められません</span>
          )}
        </CardDescription>
        {g.opens.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-2">
            {g.opens.map((o) => {
              const range = g.opens.length > 1 ? `（${o.from}〜${o.to}曲目）` : '';
              return (
                <span key={o.music} className="flex max-w-full flex-wrap gap-2">
                  <Button asChild size="sm" className={WRAP}>
                    <AppLink href={o.music} shuffle={shuffle}><ListMusic />まとめて YouTube Music で開く{range}</AppLink>
                  </Button>
                  <Button asChild size="sm" variant="outline" className={WRAP}>
                    <AppLink href={o.youtube} shuffle={shuffle}><MonitorPlay />YouTube で開く{range}</AppLink>
                  </Button>
                </span>
              );
            })}
          </div>
        )}
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {g.items.map((it) => (
            <ItemRow
              key={it.id}
              g={g}
              it={it}
              misc={misc}
              dests={dests}
              state={states[it.id]}
              hidden={hide && decided(states[it.id]) && !states[it.id].busy}
              onChange={(s) => setStates((prev) => ({ ...prev, [it.id]: s }))}
            />
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

export default function Suggestions({ generatedAt, total, canDecide, misc, skip, destinations, groups }: Props) {
  const [hide, setHide] = useState(true);
  return (
    <>
      <PageHeader title="追加の提案">
        {total} 件{asOf(generatedAt)}。提案は提案先の再生リストごとに分かれています。
      </PageHeader>
      <ShuffleToggle scope="suggestions" fallback={false} className="mb-4" />
      {canDecide ? (
        <Alert className="mb-4">
          <AlertDescription>
            <p>
              ▶ で再生して確かめ、<b>追加</b>・<b>その他の曲に追加</b>・<b>別の再生リストへ追加</b>・<b>管理しない</b>・<b>却下</b>のどれかを選びます。追加にした曲は<b>次回の同期</b>（毎朝）で再生リストに入ります。
              「その他の曲に追加」「別の再生リストへ追加」にした曲はその再生リストに入り、もとの提案先にはもう提案しません。却下した曲も、その提案先にはもう提案しません（ほかの提案先への提案はそのまま残ります）。
              「管理しない」にした曲（どの再生リストにも入っていない曲だけ）は、どの提案先にも、未仕分けにも、もう入れません。
            </p>
            <p>
              まとめて確かめるときは <b>YouTube Music</b> で開きます（一時リストを再生リストにまとめて保存できるのは YouTube Music アプリだけです）。
              反映前の追加・管理しない・却下は「取り消し」で戻せます（反映済みの追加と、記録済みの管理しないは戻せません）。
            </p>
          </AlertDescription>
        </Alert>
      ) : (
        <Alert variant="destructive" className="mb-4">
          <AlertTitle>決定の保存先（D1）が使えないため、追加・却下は選べません</AlertTitle>
          <AlertDescription>Worker のデプロイ（void deploy）でデータベースが作られているかを確認してください。</AlertDescription>
        </Alert>
      )}
      <SkipNotice skip={skip} className="mb-4" />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={hide} onCheckedChange={setHide} /> 決めた曲を隠す
        </label>
      </div>
      {groups.length > 1 && (
        <nav className="mb-6 flex flex-wrap gap-2">
          {groups.map((g) => (
            <Button key={g.n} asChild size="sm" variant="secondary" className={WRAP}>
              <a href={`#g${g.n}`}>
                {g.name}（{g.items.length}）
              </a>
            </Button>
          ))}
        </nav>
      )}
      <div className="space-y-6">
        {groups.length ? groups.map((g) => <GroupCard key={g.n} g={g} misc={misc} dests={destinations} hide={hide} />) : (
          <p className="text-muted-foreground">提案はありません。</p>
        )}
      </div>
    </>
  );
}
