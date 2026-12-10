// オリジナルミックスリストの保存・削除・名前の変更・並べ替え（D1 に送り、次の同期で config.yaml の mixlists に書く）
import { ArrowDown, ArrowUp, Check, Pencil } from 'lucide-react';
import { useState } from 'react';
import { Button } from './ui/button';
import { Input } from './ui/input';

export async function postMixlist(body: unknown) {
  const res = await fetch('/api/mixlist', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body),
  });
  const r = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(r.error || String(res.status));
  return r;
}

const post = postMixlist;

type TopMixlist = { name: string };

/**
 * トップの「オリジナルミックスリスト」の並べ替えと名前の変更（「並べ替え・名前の変更」を押したときだけ出す）。
 * 変更はすぐ D1 に送り、次の同期で config.yaml の mixlists に記録する。
 */
export function MixlistsEditor({ mixlists, onDone }: { mixlists: TopMixlist[]; onDone: () => void }) {
  const [list, setList] = useState(mixlists.map((c) => c.name));
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const send = async (body: unknown) => {
    setBusy(true);
    setMsg('');
    try {
      await post(body);
      setMsg('保存しました（config.yaml には次の同期で記録します）');
      return true;
    } catch (e) {
      setMsg(`保存できませんでした: ${(e as Error).message}`);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const move = async (i: number, d: number) => {
    const next = [...list];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    if (await send({ action: 'order', names: next })) setList(next);
  };
  const rename = async (old: string) => {
    const to = draft.trim();
    if (!to || to === old) return setEditing(null);
    if (await send({ action: 'rename', name: old, to })) {
      setList((l) => l.map((n) => (n === old ? to : n)));
      setEditing(null);
    }
  };
  return (
    <div className="space-y-2 rounded-xl border p-3">
      <ul className="divide-y">
        {list.map((n, i) => (
          <li key={n} className="flex items-center gap-2 py-1.5">
            <span className="flex shrink-0 flex-col">
              <Button size="icon" variant="ghost" className="size-6" aria-label={`「${n}」を上へ`} disabled={busy || i === 0} onClick={() => move(i, -1)}>
                <ArrowUp className="size-3.5" />
              </Button>
              <Button size="icon" variant="ghost" className="size-6" aria-label={`「${n}」を下へ`} disabled={busy || i === list.length - 1} onClick={() => move(i, 1)}>
                <ArrowDown className="size-3.5" />
              </Button>
            </span>
            {editing === n ? (
              <form
                className="flex min-w-0 flex-1 items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  rename(n);
                }}
              >
                <Input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={60} aria-label={`「${n}」の新しい名前`} className="h-8 min-w-0 flex-1" />
                <Button size="sm" type="submit" disabled={busy || !draft.trim()}>
                  <Check />決定
                </Button>
                <Button size="sm" type="button" variant="ghost" onClick={() => setEditing(null)}>
                  やめる
                </Button>
              </form>
            ) : (
              <>
                <span className="min-w-0 flex-1 truncate">{n}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setEditing(n);
                    setDraft(n);
                  }}
                >
                  <Pencil />名前を変える
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-2">
        <span className={`flex-1 text-xs ${msg.startsWith('保存できません') ? 'text-destructive' : 'text-muted-foreground'}`}>
          {busy ? '送信中…' : msg}
        </span>
        <Button size="sm" onClick={onDone}>
          完了
        </Button>
      </div>
    </div>
  );
}
