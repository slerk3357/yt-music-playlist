// 要確認：config.yaml で「# 要確認」が付いている項目と、「管理しない曲」の食い違い（同期が data/mix/review.json に書き出したもの）
import { Check, ExternalLink, EyeOff, PlayCircle, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../src/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../src/components/ui/card';
import { Input } from '../src/components/ui/input';
import { NativeSelect } from '../src/components/ui/native-select';
import { SearchSelect } from '../src/components/multi-picker';
import { PageHeader, asOf } from '../src/components/page-header';
import type { Props } from './review.server';

type Item = Props['sections'][number]['items'][number];
type Entry = Props['entries'][number];

const TIERS = [
  { key: 'top_favorites', label: '特にお気に入り（top_favorites）' },
  { key: 'favorites', label: 'お気に入り（favorites）' },
  { key: 'occasional', label: 'ときどき（occasional）' },
];
const NEW = '__new__';

// 「管理しない曲」の食い違い：入っている再生リストと、記録から外した曲の「確認済みにする」
function SkipDetail({ it, canDecide }: { it: Item; canDecide: boolean }) {
  const [state, setState] = useState({ action: it.action, label: it.label, busy: false, error: '' });
  const send = async (action: string) => {
    setState((s) => ({ ...s, busy: true, error: '' }));
    try {
      const res = await fetch('/api/review/skip', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ video: it.id, action }),
      });
      const r = (await res.json().catch(() => ({}))) as { error?: string; record?: { action: string } | null; label?: string };
      if (!res.ok) throw new Error(r.error || String(res.status));
      setState({ action: r.record?.action ?? '', label: r.label ?? '', busy: false, error: '' });
    } catch (e) {
      setState((s) => ({ ...s, busy: false, error: `送信できませんでした: ${(e as Error).message}` }));
    }
  };
  const where = it.where.map((w) => `「${w}」`).join('');
  return (
    <div className="mt-1 space-y-2 text-sm">
      {it.state === 'both' ? (
        <p>
          <b>両方に入っています：</b>「管理しない曲」と {where}。残したいなら「管理しない曲」から、要らないなら {where} から消してください。
        </p>
      ) : (
        <p>
          <b>記録から外しました</b>{it.since ? `（${it.since}）` : ''}：{where} にも入っていたため、管理しない曲として扱っていません。
          要らない曲なら {where} から消してください（消した曲は、その再生リストにはもう入れません）。
        </p>
      )}
      {it.state === 'released' && canDecide && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={state.busy || state.action === 'ok'} onClick={() => send('ok')}>
            <Check />確認済みにする
          </Button>
          {state.action === 'ok' && (
            <Button size="sm" variant="ghost" disabled={state.busy} onClick={() => send('none')}>
              <Undo2 />取り消し
            </Button>
          )}
          <span className={`text-xs ${state.error ? 'text-destructive' : 'text-muted-foreground'}`}>
            {state.busy ? '送信中…' : state.error || state.label}
          </span>
        </div>
      )}
    </div>
  );
}

// 管理外の再生リスト：お気に入りの曲の再生リストにするか、管理外のまま確認済みにする
function PlaylistActions({ it }: { it: Item }) {
  const [state, setState] = useState({ action: it.action, label: it.label, busy: false, error: '' });
  const [song, setSong] = useState(it.action === 'song' && it.entry ? it.entry : it.name);
  const send = async (action: string) => {
    setState((s) => ({ ...s, busy: true, error: '' }));
    try {
      const res = await fetch('/api/review/playlist', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
        body: JSON.stringify({ playlist: it.id, action, song: song.trim() }),
      });
      const r = (await res.json().catch(() => ({}))) as { error?: string; record?: { action: string } | null; label?: string };
      if (!res.ok) throw new Error(r.error || String(res.status));
      setState({ action: r.record?.action ?? '', label: r.label ?? '', busy: false, error: '' });
    } catch (e) {
      setState((s) => ({ ...s, busy: false, error: `送信できませんでした: ${(e as Error).message}` }));
    }
  };
  const decided = !!state.action && state.action !== 'none';
  return (
    <div className="mt-2 space-y-2 rounded-lg border p-3">
      <Input value={song} onChange={(e) => setSong(e.target.value)} maxLength={100} aria-label="曲名" placeholder="曲名（お気に入りの曲にするとき）" disabled={state.busy} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={state.busy || !song.trim()} onClick={() => send('song')}>
          <Check />お気に入りの曲にする
        </Button>
        <Button size="sm" variant="outline" disabled={state.busy || state.action === 'keep'} onClick={() => send('keep')}>
          <EyeOff />管理外のまま確認済みにする
        </Button>
        {decided && (
          <Button size="sm" variant="ghost" disabled={state.busy} onClick={() => send('none')}>
            <Undo2 />取り消し
          </Button>
        )}
      </div>
      <p className={`text-xs ${state.error ? 'text-destructive' : 'text-muted-foreground'}`}>
        {state.busy ? '送信中…' : state.error || state.label || '次の同期で config.yaml に反映します（お気に入りの曲にすると、この再生リストに曲名で集めます）。'}
      </p>
    </div>
  );
}

// チャンネルを監視対象にする（既存の項目に足す・新しい項目を作る）か、監視しないまま確認済みにする
function ChannelActions({ it, entries }: { it: Item; entries: Entry[] }) {
  const [state, setState] = useState({ action: it.action, label: it.label, busy: false, error: '' });
  const [target, setTarget] = useState(it.action === 'watch' && entries.some((e) => e.name === it.entry) ? it.entry : NEW);
  const [tier, setTier] = useState(it.tier || 'occasional');
  const [name, setName] = useState(it.action === 'watch' && it.entry ? it.entry : it.name);
  const send = async (action: string) => {
    setState((s) => ({ ...s, busy: true, error: '' }));
    const existing = entries.find((e) => e.name === target);
    const body = action === 'watch'
      ? { channel: it.id, action, tier: existing ? existing.tier : tier, entry: existing ? existing.name : name.trim() }
      : { channel: it.id, action };
    try {
      const res = await fetch('/api/review/channel', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body),
      });
      const r = (await res.json().catch(() => ({}))) as { error?: string; record?: { action: string } | null; label?: string };
      if (!res.ok) throw new Error(r.error || String(res.status));
      setState({ action: r.record?.action ?? '', label: r.label ?? '', busy: false, error: '' });
    } catch (e) {
      setState((s) => ({ ...s, busy: false, error: `送信できませんでした: ${(e as Error).message}` }));
    }
  };
  const decided = !!state.action && state.action !== 'none';
  return (
    <div className="mt-2 space-y-2 rounded-lg border p-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <SearchSelect
          label="追加先の項目"
          placeholder="追加先の項目"
          value={target}
          onChange={setTarget}
          disabled={state.busy}
          options={[
            { value: NEW, label: '新しい項目を作る' },
            ...TIERS.flatMap((t) => entries.filter((e) => e.tier === t.key)
              .map((e) => ({ value: e.name, label: `「${e.name}」に足す`, group: t.label }))),
          ]}
        />
        {target === NEW && (
          <NativeSelect value={tier} onChange={(e) => setTier(e.target.value)} aria-label="分類" disabled={state.busy}>
            {TIERS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </NativeSelect>
        )}
      </div>
      {target === NEW && (
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} aria-label="新しい項目の名前" placeholder="項目の名前（人の名前など）" disabled={state.busy} />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={state.busy || (target === NEW && !name.trim())} onClick={() => send('watch')}>
          <Check />監視対象にする
        </Button>
        <Button size="sm" variant="outline" disabled={state.busy || state.action === 'keep'} onClick={() => send('keep')}>
          <EyeOff />監視しないまま確認済みにする
        </Button>
        {decided && (
          <Button size="sm" variant="ghost" disabled={state.busy} onClick={() => send('none')}>
            <Undo2 />取り消し
          </Button>
        )}
      </div>
      <p className={`text-xs ${state.error ? 'text-destructive' : 'text-muted-foreground'}`}>
        {state.busy ? '送信中…' : state.error || state.label || '次の同期で config.yaml に反映します（監視対象にしたチャンネルは、その同期から読み取ります）。'}
      </p>
    </div>
  );
}

export default function Review({ generatedAt, total, sections, entries, canDecide }: Props) {
  return (
    <>
      <PageHeader title="要確認">
        {total} 件{asOf(generatedAt)}。config.yaml で「# 要確認」が付いている項目と、「管理しない曲」の食い違いです。対処すると、次の同期のあとにこの一覧から消えます。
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
                        {s.kind === 'skip' ? it.channel : <code>{it.id}</code>}
                        {it.note ? `・${it.note}` : ''}
                      </p>
                      {s.kind === 'skip' && <SkipDetail it={it} canDecide={canDecide} />}
                      {it.reasons.length > 0 ? (
                        <details className="mt-1 text-sm" open={it.reasons.length <= 5}>
                          <summary className="cursor-pointer">理由の曲（{it.reasons.length} 曲。管理している再生リストに入っている、このチャンネルの曲）</summary>
                          <ul className="mt-1 space-y-0.5">
                            {it.reasons.map((v) => (
                              <li key={v.id} className="[overflow-wrap:anywhere]">
                                <a href={v.url} className="inline-flex items-start gap-1 underline-offset-4 hover:underline">
                                  <PlayCircle className="mt-0.5 size-4 shrink-0" />{v.title}
                                </a>
                                {v.playlist && <span className="text-muted-foreground text-xs">（{v.playlist}）</span>}
                              </li>
                            ))}
                          </ul>
                        </details>
                      ) : it.videoUrl && (
                        <a href={it.videoUrl} className="mt-1 inline-flex items-center gap-1 text-sm underline-offset-4 hover:underline">
                          <PlayCircle className="size-4" />理由の曲を YouTube で開く
                        </a>
                      )}
                      {s.kind === 'channel' && canDecide && <ChannelActions it={it} entries={entries} />}
                      {s.kind === 'playlist' && canDecide && <PlaylistActions it={it} />}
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
