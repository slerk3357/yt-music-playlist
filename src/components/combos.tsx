// 再生リストの組み合わせ（お気に入り）：「再生リスト」画面で選んだ再生リストに名前を付けて保存する。
// 保存は D1 に残し、次の同期で config.yaml の playlist_mixes に書く。トップから、その組み合わせのランダムなミックスを開ける
import { Loader2, Star, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Input } from './ui/input';

type Combo = { name: string; playlists: string[]; pending: boolean };

async function post(body: unknown) {
  const res = await fetch('/api/combo', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body),
  });
  const r = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(r.error || String(res.status));
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));

export function CombosBar({ playlistIds, names, onApply }: {
  playlistIds: string[]; // 今選んでいる再生リスト
  names: Map<string, string>;
  onApply: (ids: string[]) => void; // 保存済みの組み合わせを選んだとき
}) {
  const [combos, setCombos] = useState<Combo[] | null>(null);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const load = async () => {
    try {
      const r = await fetch('/api/combos', { credentials: 'same-origin' });
      setCombos(((await r.json()) as { combos: Combo[] }).combos || []);
    } catch {
      setCombos([]);
    }
  };
  useEffect(() => {
    load();
  }, []);
  const current = combos?.find((c) => sameSet(c.playlists, playlistIds));
  const save = async () => {
    const n = name.trim();
    if (!n) return;
    const over = combos?.find((c) => c.name === n);
    if (over && !window.confirm(`「${n}」はもうあります。今の再生リストで上書きしますか？`)) return;
    setBusy(true);
    setMsg('');
    try {
      await post({ action: 'save', name: n, playlists: playlistIds });
      setNaming(false);
      setName('');
      setMsg(`「${n}」を保存しました（トップから再生できます。config.yaml には次の同期で記録します）`);
      await load();
    } catch (e) {
      setMsg(`保存できませんでした: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const remove = async (c: Combo) => {
    if (!window.confirm(`再生リストの組み合わせ「${c.name}」を消しますか？`)) return;
    setBusy(true);
    try {
      await post({ action: 'delete', name: c.name });
      setMsg(`「${c.name}」を消しました（config.yaml からは次の同期で消します）`);
      await load();
    } catch (e) {
      setMsg(`消せませんでした: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2">
      {combos && combos.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted-foreground text-xs">お気に入りの組み合わせ</span>
          {combos.map((c) => (
            <span key={c.name} className={`inline-flex items-center rounded-full border text-xs ${current?.name === c.name ? 'bg-secondary font-medium' : ''}`}>
              <button
                type="button"
                className="max-w-48 truncate py-1 pr-1 pl-2.5"
                title={c.playlists.map((id) => names.get(id) || id).join('、')}
                onClick={() => onApply(c.playlists)}
              >
                {c.name}
                {c.pending && <Badge variant="outline" className="ml-1 px-1 py-0 text-[10px]">未同期</Badge>}
              </button>
              <button type="button" aria-label={`「${c.name}」を消す`} className="text-muted-foreground hover:text-foreground py-1 pr-2" disabled={busy} onClick={() => remove(c)}>
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      {playlistIds.length > 0 && !naming && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !!current}
          onClick={() => {
            setNaming(true);
            setMsg('');
          }}
        >
          <Star />
          {current ? `「${current.name}」として保存済み` : `お気に入り（選んだ ${playlistIds.length} 件の再生リストを保存）`}
        </Button>
      )}
      {naming && (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={60}
            placeholder="組み合わせの名前（例：作業用）"
            aria-label="組み合わせの名前"
            className="h-8 min-w-0 flex-1"
          />
          <Button size="sm" type="submit" disabled={busy || !name.trim()}>
            {busy ? <Loader2 className="animate-spin" /> : <Star />}保存
          </Button>
          <Button size="sm" type="button" variant="ghost" onClick={() => setNaming(false)}>
            やめる
          </Button>
        </form>
      )}
      {msg && <p className="text-muted-foreground text-xs">{msg}</p>}
    </div>
  );
}
