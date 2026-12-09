// 再生リスト：管理している曲を検索・並べ替えて選び（50曲まで）、YouTube / YouTube Music の一時リストとして開く
import { ArrowDown, ArrowDownUp, ArrowUp, Check, Copy, Dices, ListMusic, Loader2, MonitorPlay, Plus, Search, Shuffle, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Alert, AlertDescription } from '../src/components/ui/alert';
import { Badge } from '../src/components/ui/badge';
import { Button } from '../src/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '../src/components/ui/card';
import { Input } from '../src/components/ui/input';
import { NativeSelect } from '../src/components/ui/native-select';
import { MultiPicker } from '../src/components/multi-picker';
import { CombosBar } from '../src/components/combos';
import { recordFailure } from '../src/components/temp-failures';
import { PageHeader, asOf } from '../src/components/page-header';
import { useAndroid, withApp } from '../src/components/app-link';
import { MAX_SELECTED, SORTS, addAll, addedOf, buildHaystack, search, shuffle, sortHits, sortValue, type SortKey } from '../src/builder.ts';
import type { Catalog } from '../src/views.ts';

const PAGE = 100; // 一度に表示する検索結果の数
const STORE_KEY = 'builder.selected';

type Links = { music_url: string | null; youtube_url: string | null; fallback_url: string };

// 選んだ曲は、このタブを閉じるまで覚えておく（読み込み直しても消えないように）
function loadSelected(): string[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(STORE_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, MAX_SELECTED) : [];
  } catch {
    return [];
  }
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          // コピーできない環境では何もしない（リンクは表示されている）
        }
      }}
    >
      {done ? <Check /> : <Copy />}
      {done ? 'コピーしました' : 'コピー'}
    </Button>
  );
}

export default function Builder() {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [playlists, setPlaylists] = useState<number[]>([]);
  const [channels, setChannels] = useState<number[]>([]);
  const [sort, setSort] = useState<SortKey>('relevance');
  const [seed, setSeed] = useState(1); // 並べ替えの「ランダム」の順（選び直す・シャッフルし直すと変わる）
  const chooseSort = (s: SortKey) => {
    if (s === 'random') setSeed(Math.floor(Math.random() * 2 ** 31));
    setSort(s);
  };
  const [shown, setShown] = useState(PAGE);
  const [selected, setSelected] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [links, setLinks] = useState<Links | null>(null);
  const [making, setMaking] = useState(false);

  useEffect(() => {
    setSelected(loadSelected());
    fetch('/api/catalog', { credentials: 'same-origin' })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        setCatalog((await r.json()) as Catalog);
      })
      .catch((e) => setError(`曲の一覧を読めませんでした（${(e as Error).message}）`));
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify(selected));
    } catch {
      // 保存できない環境では覚えない
    }
    setLinks(null); // 選び直したら、作ったリンクは古くなる
  }, [selected]);

  const haystack = useMemo(() => (catalog ? buildHaystack(catalog) : []), [catalog]);
  const hits = useMemo(
    () => (catalog ? sortHits(catalog, search(catalog, { q, playlists, channels }, haystack), sort, playlists, seed) : []),
    [catalog, haystack, q, playlists, channels, sort, seed],
  );
  useEffect(() => setShown(PAGE), [q, playlists, channels, sort, seed]);
  // 並べ替えに使う値が分かる曲の数（同期で記録するまでは分からない）
  const sortable = useMemo(
    () => (catalog && sort !== 'relevance' && sort !== 'random'
      ? hits.filter((i) => sortValue(catalog, i, sort, playlists) !== null).length : null),
    [catalog, hits, sort, playlists],
  );

  const byId = useMemo(() => new Map((catalog?.videos || []).map((v) => [v.id, v])), [catalog]);
  const chosen = new Set(selected);
  const full = selected.length >= MAX_SELECTED;
  const channelOptions = useMemo(() => {
    if (!catalog) return [];
    const count = new Map<number, number>();
    for (const v of catalog.videos) count.set(v.c, (count.get(v.c) || 0) + 1);
    return catalog.channels.map((name, i) => ({ value: i, label: name || '（不明）', note: `${count.get(i) || 0}` }))
      .sort((a, b) => a.label.localeCompare(b.label, 'ja'));
  }, [catalog]);
  const playlistOptions = useMemo(
    () => (catalog ? catalog.playlists.map((p, i) => ({ value: i, label: p.name, note: `${p.count}` })) : []),
    [catalog],
  );
  // 選んだ曲は、絞り込みに関係なく一覧の先頭に「選択済み」として出す（残りの一致した曲からは除く）
  const index = useMemo(() => new Map((catalog?.videos || []).map((v, i) => [v.id, i])), [catalog]);
  const pinned = selected.map((id) => index.get(id)).filter((i): i is number => i !== undefined);
  const rest = hits.filter((i) => !chosen.has(catalog!.videos[i].id));

  const toggle = (id: string) => {
    setNotice('');
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : s.length >= MAX_SELECTED ? s : [...s, id]));
    if (!chosen.has(id) && full) setNotice(`一度に選べるのは ${MAX_SELECTED} 曲までです`);
  };
  const addHits = (random: boolean) => {
    if (!catalog) return;
    const ids = hits.map((i) => catalog.videos[i].id).filter((id) => !chosen.has(id));
    const { next, skipped } = addAll(selected, random ? shuffle(ids) : ids);
    setSelected(next);
    setNotice(skipped ? `${MAX_SELECTED} 曲に達したため、${skipped} 曲は追加していません` : '');
  };
  const move = (i: number, d: number) =>
    setSelected((s) => {
      const j = i + d;
      if (j < 0 || j >= s.length) return s;
      const t = [...s];
      [t[i], t[j]] = [t[j], t[i]];
      return t;
    });
  const makeLinks = async () => {
    setMaking(true);
    setError('');
    try {
      const r = await fetch(`/make?format=json&v=${selected.map(encodeURIComponent).join(',')}`, { credentials: 'same-origin' });
      const body = (await r.json().catch(() => ({}))) as Links & { error?: string };
      if (!r.ok) throw new Error(body.error || String(r.status));
      setLinks(body);
      if (!body.music_url) recordFailure(`/make?to=music&v=${selected.map(encodeURIComponent).join(',')}`, selected.length);
    } catch (e) {
      setError(`リンクを作れませんでした: ${(e as Error).message}`);
    } finally {
      setMaking(false);
    }
  };
  const android = useAndroid();
  const openHref = (to: 'music' | 'youtube') => withApp(`/make?to=${to}&v=${selected.map(encodeURIComponent).join(',')}`, android);

  return (
    <div className="pb-40">
      <PageHeader title="再生リスト">
        管理している曲を検索・並べ替えて選び（{MAX_SELECTED} 曲まで・選んだ順）、YouTube か YouTube Music の一時リストとして開きます。
        {catalog ? `全 ${catalog.videos.length} 曲${asOf(catalog.generatedAt)}。` : ''}
      </PageHeader>

      <Card className="mb-4 gap-3 py-4">
        <CardContent className="space-y-2 px-4">
          <div className="relative">
            <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2" aria-hidden />
            <Input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="曲名・チャンネル名・再生リスト名で検索（空白で区切ると、すべてを含む曲）"
              className="pl-8"
              aria-label="検索"
            />
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <MultiPicker label="再生リスト" all="すべての再生リスト" options={playlistOptions} value={playlists} onChange={setPlaylists} />
            <MultiPicker label="チャンネル" all="すべてのチャンネル" options={channelOptions} value={channels} onChange={setChannels} />
          </div>
          {catalog && (
            <CombosBar
              playlistIds={playlists.map((i) => catalog.playlists[i].id)}
              names={new Map(catalog.playlists.map((p) => [p.id, p.name]))}
              onApply={(ids) => {
                const at = new Map(catalog.playlists.map((p, i) => [p.id, i]));
                setPlaylists(ids.map((id) => at.get(id)).filter((i): i is number => i !== undefined));
              }}
            />
          )}
          <div className="flex items-center gap-2">
            <ArrowDownUp className="text-muted-foreground size-4 shrink-0" aria-hidden />
            <NativeSelect value={sort} onChange={(e) => chooseSort(e.target.value as SortKey)} aria-label="並べ替え">
              {SORTS.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </NativeSelect>
            {sort === 'random' && (
              <Button size="sm" variant="outline" className="shrink-0" onClick={() => setSeed(Math.floor(Math.random() * 2 ** 31))}>
                <Dices />シャッフルし直す
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="text-muted-foreground text-sm">
              {catalog ? `${hits.length} 曲が一致` : '読み込み中…'}
              {sortable !== null && sortable < hits.length && `（うち並べ替えの値がある曲 ${sortable} 曲。ない曲は最後）`}
            </span>
            <span className="flex-1" />
            <Button size="sm" variant="secondary" disabled={!hits.length || full} onClick={() => addHits(false)}>
              <Plus />一致した曲を追加
            </Button>
            <Button size="sm" variant="secondary" disabled={!hits.length || full} onClick={() => addHits(true)}>
              <Shuffle />ランダムに追加
            </Button>
          </div>
        </CardContent>
      </Card>

      {sortable === 0 && hits.length > 0 && (
        <Alert className="mb-4">
          <AlertDescription>
            この並べ替えに使う情報（追加日・公開日・再生回数）がまだありません。次の毎日の同期で記録され、そのあとのデプロイから使えます。
          </AlertDescription>
        </Alert>
      )}
      {error && (
        <Alert variant="destructive" className="mb-4">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {!catalog && !error ? (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 className="size-4 animate-spin" />曲の一覧を読み込んでいます
        </p>
      ) : (
        <ul className="divide-y rounded-xl border">
          {pinned.length > 0 && (
            <li className="bg-muted/60 text-muted-foreground px-3 py-1.5 text-xs font-medium">選択済み（{pinned.length} 曲。絞り込みに関係なく先頭に表示）</li>
          )}
          {[...pinned, ...(pinned.length && rest.length ? [-1] : []), ...rest.slice(0, shown)].map((i) => {
            if (i === -1) {
              return <li key="rest" className="bg-muted/60 text-muted-foreground px-3 py-1.5 text-xs font-medium">一致した曲</li>;
            }
            const v = catalog!.videos[i];
            const on = chosen.has(v.id);
            return (
              <li key={v.id}>
                <button
                  type="button"
                  onClick={() => toggle(v.id)}
                  disabled={!on && full}
                  aria-pressed={on}
                  className="hover:bg-accent flex w-full items-center gap-3 px-3 py-2 text-left transition-colors disabled:opacity-50 aria-pressed:bg-secondary"
                >
                  <img loading="lazy" alt="" src={`https://i.ytimg.com/vi/${encodeURIComponent(v.id)}/default.jpg`} className="aspect-video w-20 shrink-0 rounded bg-black object-cover" />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-sm font-medium">{v.t}</span>
                    <span className="text-muted-foreground block truncate text-xs">
                      {catalog!.channels[v.c]}・{v.p.map((p) => catalog!.playlists[p].name).join('、')}
                    </span>
                    <span className="text-muted-foreground block text-xs">
                      {[
                        addedOf(v, playlists) && `追加 ${addedOf(v, playlists)}`,
                        v.d && `公開 ${v.d}`,
                        typeof v.n === 'number' && `${v.n.toLocaleString('ja-JP')} 回再生`,
                      ].filter(Boolean).join('・')}
                    </span>
                  </span>
                  <span
                    className={`flex size-7 shrink-0 items-center justify-center rounded-full border ${on ? 'bg-primary text-primary-foreground border-primary' : ''}`}
                    aria-hidden
                  >
                    {on ? <Check className="size-4" /> : <Plus className="size-4" />}
                  </span>
                </button>
              </li>
            );
          })}
          {catalog && rest.length === 0 && <li className="text-muted-foreground px-3 py-6 text-center text-sm">{hits.length ? 'ほかに一致する曲はありません' : '一致する曲がありません'}</li>}
        </ul>
      )}
      {rest.length > shown && (
        <div className="mt-3 text-center">
          <Button variant="outline" onClick={() => setShown((n) => n + PAGE)}>
            さらに表示（残り {rest.length - shown} 曲）
          </Button>
        </div>
      )}

      {/* 選んだ曲（画面の下に固定） */}
      <div className="bg-background/95 fixed inset-x-0 bottom-0 z-20 border-t backdrop-blur">
        <div className="mx-auto max-w-3xl px-4 py-3">
          <details className="group">
            <summary className="flex cursor-pointer list-none items-center gap-2">
              <ListMusic className="size-4" />
              <span className="text-sm font-medium">選んだ曲</span>
              <Badge variant={full ? 'warning' : selected.length ? 'default' : 'secondary'}>
                {selected.length} / {MAX_SELECTED}
              </Badge>
              <span className="text-muted-foreground text-xs group-open:hidden">（押すと一覧と並べ替え）</span>
              <span className="flex-1" />
              {notice && <span className="text-warning-foreground hidden text-xs sm:inline">{notice}</span>}
            </summary>
            <Card className="mt-3 max-h-[45dvh] gap-2 overflow-y-auto py-3">
              <CardHeader className="flex-row items-center gap-2 px-3">
                <CardTitle className="flex-1 text-sm">再生する順</CardTitle>
                <Button size="sm" variant="ghost" disabled={selected.length < 2} onClick={() => setSelected((s) => shuffle(s))}>
                  <Shuffle />シャッフル
                </Button>
                <Button size="sm" variant="ghost" disabled={!selected.length} onClick={() => setSelected([])}>
                  <Trash2 />すべて外す
                </Button>
              </CardHeader>
              <CardContent className="px-3">
                <ol className="space-y-1">
                  {selected.map((id, i) => (
                    <li key={id} className="flex items-center gap-1 text-sm">
                      <span className="text-muted-foreground w-6 text-right text-xs">{i + 1}</span>
                      <span className="min-w-0 flex-1 truncate">{byId.get(id)?.t ?? id}</span>
                      <Button size="icon" variant="ghost" className="size-7" aria-label="上へ" disabled={i === 0} onClick={() => move(i, -1)}>
                        <ArrowUp />
                      </Button>
                      <Button size="icon" variant="ghost" className="size-7" aria-label="下へ" disabled={i === selected.length - 1} onClick={() => move(i, 1)}>
                        <ArrowDown />
                      </Button>
                      <Button size="icon" variant="ghost" className="size-7" aria-label="外す" onClick={() => toggle(id)}>
                        <X />
                      </Button>
                    </li>
                  ))}
                  {!selected.length && <li className="text-muted-foreground text-sm">まだ選んでいません</li>}
                </ol>
              </CardContent>
            </Card>
          </details>
          {notice && <p className="text-warning-foreground mt-1 text-xs sm:hidden">{notice}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            {selected.length ? (
              <>
                <Button asChild size="sm">
                  <a href={openHref('music')}>
                    <ListMusic />YouTube Music で開く
                  </a>
                </Button>
                <Button asChild size="sm" variant="outline">
                  <a href={openHref('youtube')}>
                    <MonitorPlay />YouTube で開く
                  </a>
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" disabled>
                  <ListMusic />YouTube Music で開く
                </Button>
                <Button size="sm" variant="outline" disabled>
                  <MonitorPlay />YouTube で開く
                </Button>
              </>
            )}
            <Button size="sm" variant="ghost" disabled={!selected.length || making} onClick={makeLinks}>
              {making ? <Loader2 className="animate-spin" /> : <Copy />}リンクを作る
            </Button>
          </div>
          {links && (
            <div className="mt-2 space-y-1.5 text-xs">
              {[
                ['YouTube Music', links.music_url],
                ['YouTube', links.youtube_url],
              ].map(([label, url]) =>
                url ? (
                  <div key={label} className="flex items-center gap-2">
                    <span className="w-24 shrink-0 font-medium">{label}</span>
                    <a href={url} className="text-muted-foreground min-w-0 flex-1 truncate underline-offset-4 hover:underline">
                      {url}
                    </a>
                    <CopyButton text={url} />
                  </div>
                ) : null,
              )}
              {!links.music_url && (
                <div className="flex items-center gap-2">
                  <span className="w-24 shrink-0 font-medium">YouTube</span>
                  <a href={links.fallback_url} className="text-muted-foreground min-w-0 flex-1 truncate">{links.fallback_url}</a>
                  <CopyButton text={links.fallback_url} />
                </div>
              )}
              {!links.music_url && (
                <p className="text-warning-foreground">YouTube が一時リストの作成に応じなかったため、YouTube で開くリンクだけです（YouTube 側で一時リストになります）。少し待って作り直すと、YouTube Music のリンクも作れることがあります。</p>
              )}
              <p className="text-muted-foreground">一時リストは時間がたつと使えなくなります。残したいときは、開いた先で再生リストに保存してください。</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
