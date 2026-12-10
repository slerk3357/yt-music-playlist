// 作成：オリジナルミックスリストを定義する（再生リスト・チャンネル・楽曲・必須楽曲と、それぞれのピック、曲数）。
// 編集中にも一時リストとして生成して開け、名前を付けて保存すると、トップから開ける（D1 → 次の同期で config.yaml の mixlists）。
import {
  ArrowDown, ArrowDownUp, ArrowUp, Check, Copy, Dices, FilePlus2, ListMusic, Loader2, MonitorPlay, Plus, RefreshCw, Save, Search, Shuffle, Trash2,
  Wand2, X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Alert, AlertDescription } from '../src/components/ui/alert';
import { Badge } from '../src/components/ui/badge';
import { Button } from '../src/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../src/components/ui/card';
import { Input } from '../src/components/ui/input';
import { NativeSelect } from '../src/components/ui/native-select';
import { MultiPicker, SearchSelect } from '../src/components/multi-picker';
import { postMixlist } from '../src/components/mixlists';
import { ShuffleToggle, useShuffle } from '../src/components/shuffle';
import { recordFailure } from '../src/components/temp-failures';
import { PageHeader, asOf } from '../src/components/page-header';
import { useAndroid, withApp } from '../src/components/app-link';
import { MAX_SELECTED, SORTS, addAll, addedOf, buildHaystack, search, shuffle, sortHits, sortValue, type SortKey } from '../src/builder.ts';
import { NAME_MAX, SONGS_MAX, generateMixlist, normalizeMixlist } from '../src/mixlist.js';
import type { Catalog, Mixlist } from '../src/views.ts';

const PAGE = 100; // 一度に表示する検索結果の数
const DRAFT_KEY = 'builder.draft';
const OLD_KEY = 'builder.selected'; // 以前の「再生リスト」画面で選んだ曲（必須楽曲に読み替える）

type Links = { music_url: string | null; youtube_url: string | null; fallback_url: string };
// 下書き。再生リスト・チャンネルは ID で持つ（曲の一覧が変わっても、選んだものがずれないように）
type Draft = {
  name: string; count: string;
  playlists: string[]; plPick: string;
  channels: string[]; chPick: string;
  songs: string[];
  required: string[]; reqPick: string;
};
type Target = 'required' | 'songs';
const EMPTY: Draft = { name: '', count: '50', playlists: [], plPick: '', channels: [], chPick: '', songs: [], required: [], reqPick: '' };

function loadDraft(): Draft {
  try {
    const v = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null');
    if (v && typeof v === 'object') return { ...EMPTY, ...v };
    const old = JSON.parse(sessionStorage.getItem(OLD_KEY) || '[]');
    if (Array.isArray(old)) return { ...EMPTY, required: old.filter((x) => typeof x === 'string').slice(0, MAX_SELECTED) };
  } catch {
    // 読めなければ空から
  }
  return EMPTY;
}

/** 下書き → 定義（src/mixlist.js の形）。 */
function toDefinition(d: Draft) {
  const part = (items: string[], pick: string) => (items.length ? { items, ...(pick.trim() ? { pick: Number(pick) } : {}) } : undefined);
  return {
    count: d.count.trim() === '' ? undefined : Number(d.count),
    playlists: part(d.playlists, d.plPick),
    channels: part(d.channels, d.chPick),
    songs: d.songs.length ? d.songs : undefined,
    required: part(d.required, d.reqPick),
  };
}

/** 保存済みの定義 → 下書き（今の曲の一覧にないものは外し、その数を返す）。 */
function fromMixlist(m: Mixlist, catalog: Catalog): { draft: Draft; dropped: number } {
  const pls = new Set(catalog.playlists.map((p) => p.id));
  const chs = new Set(catalog.channelIds);
  const vids = new Set(catalog.videos.map((v) => v.id));
  let dropped = 0;
  const keep = (ids: string[] | undefined, set: Set<string>) => {
    const out = (ids || []).filter((id) => set.has(id));
    dropped += (ids || []).length - out.length;
    return out;
  };
  const playlists = keep(m.playlists?.items, pls);
  const channels = keep(m.channels?.items, chs);
  const required = keep(m.required?.items, vids);
  const pick = (p: number | undefined, n: number) => (p && p < n ? String(p) : '');
  return {
    draft: {
      name: m.name, count: String(m.count || MAX_SELECTED),
      playlists, plPick: pick(m.playlists?.pick, playlists.length),
      channels, chPick: pick(m.channels?.pick, channels.length),
      songs: keep(m.songs, vids),
      required, reqPick: pick(m.required?.pick, required.length),
    },
    dropped,
  };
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

/** ピック（ランダムに選ぶ数）の入力欄。n は指定した数（ピックは n 未満）。 */
function PickInput({ value, onChange, n, what }: { value: string; onChange: (v: string) => void; n: number; what: string }) {
  const disabled = n < 2;
  return (
    <label className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted-foreground">ピック</span>
      <Input
        type="number"
        inputMode="numeric"
        min={1}
        max={Math.max(1, n - 1)}
        value={disabled ? '' : value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        placeholder="すべて"
        aria-label={`${what}のピック`}
        className="h-8 w-24"
      />
      <span className="text-muted-foreground text-xs">
        {disabled ? `（2つ以上指定すると、そのうちいくつかをランダムに選べます）` : `（1〜${n - 1}。空ならすべて。生成のたびに${what}をランダムに選ぶ）`}
      </span>
    </label>
  );
}

function Section({ title, count, children, description }: { title: string; count: string; children: ReactNode; description: string }) {
  return (
    <div className="space-y-2 border-t pt-3 first:border-t-0 first:pt-0">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        <Badge variant="secondary">{count}</Badge>
      </div>
      <p className="text-muted-foreground text-xs">{description}</p>
      {children}
    </div>
  );
}

export default function Builder() {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<Mixlist[] | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [loaded, setLoaded] = useState(''); // 開いている保存済みのオリジナルミックスリストの名前
  const [target, setTarget] = useState<Target>('required');
  // 検索
  const [q, setQ] = useState('');
  const [fPlaylists, setFPlaylists] = useState<number[]>([]);
  const [fChannels, setFChannels] = useState<number[]>([]);
  const [sort, setSort] = useState<SortKey>('relevance');
  const [seed, setSeed] = useState(1);
  const chooseSort = (s: SortKey) => {
    if (s === 'random') setSeed(Math.floor(Math.random() * 2 ** 31));
    setSort(s);
  };
  const [shown, setShown] = useState(PAGE);
  // 生成
  const [preview, setPreview] = useState<{ videos: string[]; pool: number; playlists: string[]; channels: string[] } | null>(null);
  const [links, setLinks] = useState<Links | null>(null);
  const [making, setMaking] = useState(false);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [shuffled] = useShuffle('builder', false);
  const android = useAndroid();

  const loadSaved = async () => {
    try {
      const r = await fetch('/api/mixlists', { credentials: 'same-origin' });
      setSaved(((await r.json()) as { mixlists: Mixlist[] }).mixlists || []);
    } catch {
      setSaved([]);
    }
  };
  useEffect(() => {
    setDraft(loadDraft());
    fetch('/api/catalog', { credentials: 'same-origin' })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        setCatalog((await r.json()) as Catalog);
      })
      .catch((e) => setError(`曲の一覧を読めませんでした（${(e as Error).message}）`));
    loadSaved();
  }, []);
  useEffect(() => {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
    } catch {
      // 保存できない環境では覚えない
    }
    setPreview(null); // 条件を変えたら、生成した一時リストは古くなる
    setLinks(null);
  }, [draft, shuffled]);
  const update = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  // ---- 曲の一覧から作る表 ----
  const haystack = useMemo(() => (catalog ? buildHaystack(catalog) : []), [catalog]);
  const hits = useMemo(
    () => (catalog ? sortHits(catalog, search(catalog, { q, playlists: fPlaylists, channels: fChannels }, haystack), sort, fPlaylists, seed) : []),
    [catalog, haystack, q, fPlaylists, fChannels, sort, seed],
  );
  useEffect(() => setShown(PAGE), [q, fPlaylists, fChannels, sort, seed]);
  const sortable = useMemo(
    () => (catalog && sort !== 'relevance' && sort !== 'random'
      ? hits.filter((i) => sortValue(catalog, i, sort, fPlaylists) !== null).length : null),
    [catalog, hits, sort, fPlaylists],
  );
  const byId = useMemo(() => new Map((catalog?.videos || []).map((v) => [v.id, v])), [catalog]);
  const vIndex = useMemo(() => new Map((catalog?.videos || []).map((v, i) => [v.id, i])), [catalog]);
  const plIndex = useMemo(() => new Map((catalog?.playlists || []).map((p, i) => [p.id, i])), [catalog]);
  const chIndex = useMemo(() => new Map((catalog?.channelIds || []).map((id, i) => [id, i])), [catalog]);
  const channelCounts = useMemo(() => {
    const count = new Map<number, number>();
    for (const v of catalog?.videos || []) count.set(v.c, (count.get(v.c) || 0) + 1);
    return count;
  }, [catalog]);
  const channelOptions = useMemo(
    () => (catalog ? catalog.channels.map((name, i) => ({ value: i, label: name || '（不明）', note: `${channelCounts.get(i) || 0}` }))
      .sort((a, b) => a.label.localeCompare(b.label, 'ja')) : []),
    [catalog, channelCounts],
  );
  const playlistOptions = useMemo(
    () => (catalog ? catalog.playlists.map((p, i) => ({ value: i, label: p.name, note: `${p.count}` })) : []),
    [catalog],
  );
  // 選曲に使う表（src/mixlist.js の mixSources と同じ形）。並びは曲の一覧の順
  const sources = useMemo(() => {
    const playlist = new Map<string, string[]>();
    const channel = new Map<string, string[]>();
    for (const v of catalog?.videos || []) {
      for (const p of v.p) {
        const id = catalog!.playlists[p].id;
        if (!playlist.has(id)) playlist.set(id, []);
        playlist.get(id)!.push(v.id);
      }
      const cid = catalog!.channelIds[v.c];
      if (cid) {
        if (!channel.has(cid)) channel.set(cid, []);
        channel.get(cid)!.push(v.id);
      }
    }
    return { playlist, channel };
  }, [catalog]);

  // ---- 定義の検査 ----
  const definition = useMemo(() => toDefinition(draft), [draft]);
  const checked = useMemo(() => {
    if (!catalog) return { error: '読み込み中' } as { error?: string; definition?: ReturnType<typeof toDefinition> };
    return normalizeMixlist(definition, {
      playlists: new Set(catalog.playlists.map((p) => p.id)), channels: new Set(catalog.channelIds), videos: new Set(catalog.videos.map((v) => v.id)),
    });
  }, [catalog, definition]);
  const valid = !!checked.definition;
  // 母集合（ピックしないときの最大）
  const poolMax = useMemo(() => {
    const s = new Set<string>();
    for (const id of draft.playlists) for (const v of sources.playlist.get(id) || []) s.add(v);
    for (const id of draft.channels) for (const v of sources.channel.get(id) || []) s.add(v);
    for (const v of draft.songs) s.add(v);
    return s.size;
  }, [draft, sources]);

  // ---- 検索結果の追加先（必須楽曲・楽曲） ----
  const list = draft[target];
  const max = target === 'required' ? MAX_SELECTED : SONGS_MAX;
  const inList = new Set(list);
  const inRequired = new Set(draft.required);
  const inSongs = new Set(draft.songs);
  const full = list.length >= max;
  const setList = (next: string[]) => update(target === 'required' ? { required: next } : { songs: next });
  const toggle = (id: string) => {
    setNotice('');
    if (inList.has(id)) return setList(list.filter((x) => x !== id));
    if (full) return setNotice(`${target === 'required' ? '必須楽曲' : '楽曲'}は ${max} 曲までです`);
    setList([...list, id]);
  };
  const addHits = (random: boolean) => {
    if (!catalog) return;
    const ids = hits.map((i) => catalog.videos[i].id).filter((id) => !inList.has(id));
    const { next, skipped } = addAll(list, random ? shuffle(ids) : ids, max);
    setList(next);
    setNotice(skipped ? `${max} 曲に達したため、${skipped} 曲は追加していません` : '');
  };
  const pinned = list.map((id) => vIndex.get(id)).filter((i): i is number => i !== undefined);
  const rest = hits.filter((i) => !inList.has(catalog!.videos[i].id));
  const moveRequired = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= draft.required.length) return;
    const t = [...draft.required];
    [t[i], t[j]] = [t[j], t[i]];
    update({ required: t });
  };

  // ---- 生成して開く ----
  const generate = () => {
    if (!checked.definition) return null;
    const g = generateMixlist(checked.definition, sources, { shuffle: shuffled });
    const p = { videos: g.videos, pool: g.pool, playlists: g.playlists, channels: g.channels };
    setPreview(p);
    setLinks(null);
    return p;
  };
  const makeUrl = (to: 'music' | 'youtube', ids: string[]) => `/make?to=${to}&shuffle=0&v=${ids.map(encodeURIComponent).join(',')}`;
  const open = (to: 'music' | 'youtube') => {
    const p = preview ?? generate();
    if (!p || !p.videos.length) return setNotice('対象の曲がありません');
    window.location.assign(withApp(makeUrl(to, p.videos), android));
  };
  const makeLinks = async () => {
    const p = preview ?? generate();
    if (!p || !p.videos.length) return setNotice('対象の曲がありません');
    setMaking(true);
    setError('');
    try {
      const r = await fetch(`/make?format=json&shuffle=0&v=${p.videos.map(encodeURIComponent).join(',')}`, { credentials: 'same-origin' });
      const body = (await r.json().catch(() => ({}))) as Links & { error?: string };
      if (!r.ok) throw new Error(body.error || String(r.status));
      setLinks(body);
      if (!body.music_url) recordFailure(makeUrl('music', p.videos), p.videos.length);
    } catch (e) {
      setError(`リンクを作れませんでした: ${(e as Error).message}`);
    } finally {
      setMaking(false);
    }
  };

  // ---- 保存・開く・消す ----
  const save = async () => {
    const name = draft.name.trim();
    if (!name || !checked.definition) return;
    if (name !== loaded && saved?.some((m) => m.name === name) && !window.confirm(`「${name}」はもうあります。今の条件で上書きしますか？`)) return;
    setBusy(true);
    setNotice('');
    try {
      await postMixlist({ action: 'save', name, definition: checked.definition });
      setLoaded(name);
      setNotice(`「${name}」を保存しました（トップから開けます。config.yaml には次の同期で記録します）`);
      await loadSaved();
    } catch (e) {
      setNotice(`保存できませんでした: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!loaded || !window.confirm(`オリジナルミックスリスト「${loaded}」を消しますか？`)) return;
    setBusy(true);
    try {
      await postMixlist({ action: 'delete', name: loaded });
      setNotice(`「${loaded}」を消しました（config.yaml からは次の同期で消します）。条件は残しています`);
      setLoaded('');
      await loadSaved();
    } catch (e) {
      setNotice(`消せませんでした: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const openSaved = (name: string) => {
    const m = saved?.find((x) => x.name === name);
    if (!m || !catalog) return;
    const { draft: d, dropped } = fromMixlist(m, catalog);
    setDraft(d);
    setLoaded(name);
    setNotice(dropped ? `今は管理していない ${dropped} 件を外しました（保存し直すまで、保存済みの定義は変わりません）` : '');
  };
  const reset = () => {
    setDraft(EMPTY);
    setLoaded('');
    setNotice('');
  };

  const nPl = draft.playlists.length;
  const nCh = draft.channels.length;
  const nReq = draft.required.length;
  const count = Number(draft.count) || MAX_SELECTED;
  const touched = !!(nPl || nCh || draft.songs.length || nReq || draft.count !== EMPTY.count);

  return (
    <div className="pb-48">
      <PageHeader title="作成">
        オリジナルミックスリストを作ります。再生リスト・チャンネル・楽曲から母集合を作り、必須楽曲を先頭に置いて、残りを母集合から
        {MAX_SELECTED} 曲まで（重複なし）選んで一時リストにします。開くたびに選び直します。
        {catalog ? `管理している曲 ${catalog.videos.length} 曲${asOf(catalog.generatedAt)}。` : ''}
      </PageHeader>

      <Card className="mb-4 gap-3 py-4">
        <CardHeader className="px-4">
          <CardTitle className="text-base">オリジナルミックスリスト</CardTitle>
          <CardDescription>保存したものはトップから開けます（名前を付けて保存。config.yaml の mixlists には次の同期で記録）。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 px-4">
          <div className="flex flex-wrap items-center gap-2">
            <SearchSelect
              label="保存済みのオリジナルミックスリスト"
              placeholder={saved === null ? '読み込み中…' : saved.length ? '保存済みを開く' : '保存済みはありません'}
              options={(saved || []).map((m) => ({ value: m.name, label: m.name, note: m.pending ? '未同期' : undefined }))}
              value={loaded}
              onChange={openSaved}
              disabled={!saved?.length || !catalog}
              className="min-w-0 flex-1"
            />
            <Button size="sm" variant="outline" onClick={reset}>
              <FilePlus2 />新規
            </Button>
            {loaded && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={remove}>
                <Trash2 />「{loaded}」を消す
              </Button>
            )}
          </div>
          <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
            <label className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground w-10 shrink-0">名前</span>
              <Input value={draft.name} maxLength={NAME_MAX} onChange={(e) => update({ name: e.target.value })} placeholder="例：作業用" aria-label="名前" className="h-8" />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground w-10 shrink-0 sm:w-auto">曲数</span>
              <Input
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_SELECTED}
                value={draft.count}
                onChange={(e) => update({ count: e.target.value })}
                aria-label="曲数"
                className="h-8 w-20"
              />
              <span className="text-muted-foreground text-xs">曲まで（1〜{MAX_SELECTED}）</span>
            </label>
          </div>
        </CardContent>
      </Card>

      <Card className="mb-4 gap-3 py-4">
        <CardHeader className="px-4">
          <CardTitle className="text-base">条件</CardTitle>
          <CardDescription>4つのうち、いずれか1つは指定してください。</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 px-4">
          <Section
            title="再生リスト"
            count={`${nPl} 件`}
            description="入っている曲すべてを母集合に加えます。すべて選ぶと「完全ランダム」、さらにピックを 3 にすると「ランダム再生リスト」と同じです。"
          >
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1">
                <MultiPicker
                  label="再生リスト"
                  all="指定しない"
                  verb="を指定する"
                  hint={(n) => (n ? `${n} 件を指定` : '指定しない')}
                  options={playlistOptions}
                  value={draft.playlists.map((id) => plIndex.get(id)).filter((i): i is number => i !== undefined)}
                  onChange={(v) => update({ playlists: v.map((i) => catalog!.playlists[i].id) })}
                />
              </div>
              <Button size="sm" variant="ghost" disabled={!catalog} onClick={() => update({ playlists: catalog!.playlists.map((p) => p.id) })}>
                すべて
              </Button>
            </div>
            <PickInput value={draft.plPick} onChange={(v) => update({ plPick: v })} n={nPl} what="再生リスト" />
          </Section>

          <Section title="チャンネル" count={`${nCh} 件`} description="そのチャンネルが公開した（管理している）曲すべてを母集合に加えます。">
            <MultiPicker
              label="チャンネル"
              all="指定しない"
              verb="を指定する"
              hint={(n) => (n ? `${n} 件を指定` : '指定しない')}
              options={channelOptions}
              value={draft.channels.map((id) => chIndex.get(id)).filter((i): i is number => i !== undefined)}
              onChange={(v) => update({ channels: v.map((i) => catalog!.channelIds[i]) })}
            />
            <PickInput value={draft.chPick} onChange={(v) => update({ chPick: v })} n={nCh} what="チャンネル" />
          </Section>

          <Section title="楽曲" count={`${draft.songs.length} 曲`} description={`指定した曲を母集合に加えます（${SONGS_MAX} 曲まで）。下の検索で「追加先：楽曲」にして選びます。`}>
            {draft.songs.length > 0 && (
              <details className="text-sm">
                <summary className="text-muted-foreground cursor-pointer">一覧</summary>
                <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto">
                  {draft.songs.map((id) => (
                    <li key={id} className="flex items-center gap-1">
                      <span className="min-w-0 flex-1 truncate">{byId.get(id)?.t ?? id}</span>
                      <Button size="icon" variant="ghost" className="size-7" aria-label="外す" onClick={() => update({ songs: draft.songs.filter((x) => x !== id) })}>
                        <X />
                      </Button>
                    </li>
                  ))}
                </ul>
                <Button size="sm" variant="ghost" onClick={() => update({ songs: [] })}>
                  <Trash2 />すべて外す
                </Button>
              </details>
            )}
          </Section>

          <Section
            title="必須楽曲"
            count={`${nReq} / ${MAX_SELECTED} 曲`}
            description="指定した順で必ず先頭に置き、残りを母集合から選びます（母集合を指定しなければ、この曲だけの一時リスト）。下の検索で「追加先：必須楽曲」にして選びます。"
          >
            {nReq > 0 && (
              <div className="rounded-lg border p-2">
                <div className="mb-1 flex items-center gap-2">
                  <span className="text-muted-foreground flex-1 text-xs">先頭に置く順</span>
                  <Button size="sm" variant="ghost" disabled={nReq < 2} onClick={() => update({ required: shuffle(draft.required) })}>
                    <Shuffle />シャッフル
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => update({ required: [] })}>
                    <Trash2 />すべて外す
                  </Button>
                </div>
                <ol className="max-h-64 space-y-1 overflow-y-auto">
                  {draft.required.map((id, i) => (
                    <li key={id} className="flex items-center gap-1 text-sm">
                      <span className="text-muted-foreground w-6 text-right text-xs">{i + 1}</span>
                      <span className="min-w-0 flex-1 truncate">{byId.get(id)?.t ?? id}</span>
                      <Button size="icon" variant="ghost" className="size-7" aria-label="上へ" disabled={i === 0} onClick={() => moveRequired(i, -1)}>
                        <ArrowUp />
                      </Button>
                      <Button size="icon" variant="ghost" className="size-7" aria-label="下へ" disabled={i === nReq - 1} onClick={() => moveRequired(i, 1)}>
                        <ArrowDown />
                      </Button>
                      <Button size="icon" variant="ghost" className="size-7" aria-label="外す" onClick={() => update({ required: draft.required.filter((x) => x !== id) })}>
                        <X />
                      </Button>
                    </li>
                  ))}
                </ol>
              </div>
            )}
            <PickInput value={draft.reqPick} onChange={(v) => update({ reqPick: v })} n={nReq} what="必須楽曲" />
          </Section>
        </CardContent>
      </Card>

      <Card className="mb-4 gap-3 py-4">
        <CardHeader className="px-4">
          <CardTitle className="text-base">曲を検索して追加</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 px-4">
          <div className="flex flex-wrap items-center gap-2 text-sm" role="radiogroup" aria-label="追加先">
            <span className="text-muted-foreground">追加先</span>
            {(['required', 'songs'] as Target[]).map((t) => (
              <Button key={t} size="sm" role="radio" aria-checked={target === t} variant={target === t ? 'default' : 'outline'} onClick={() => setTarget(t)}>
                {t === 'required' ? `必須楽曲（${nReq}）` : `楽曲（${draft.songs.length}）`}
              </Button>
            ))}
          </div>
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
            <MultiPicker label="再生リスト" all="すべての再生リスト" options={playlistOptions} value={fPlaylists} onChange={setFPlaylists} />
            <MultiPicker label="チャンネル" all="すべてのチャンネル" options={channelOptions} value={fChannels} onChange={setFChannels} />
          </div>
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
            <li className="bg-muted/60 text-muted-foreground px-3 py-1.5 text-xs font-medium">
              {target === 'required' ? '必須楽曲' : '楽曲'}に追加済み（{pinned.length} 曲。絞り込みに関係なく先頭に表示）
            </li>
          )}
          {[...pinned, ...(pinned.length && rest.length ? [-1] : []), ...rest.slice(0, shown)].map((i) => {
            if (i === -1) {
              return <li key="rest" className="bg-muted/60 text-muted-foreground px-3 py-1.5 text-xs font-medium">一致した曲</li>;
            }
            const v = catalog!.videos[i];
            const on = inList.has(v.id);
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
                        inRequired.has(v.id) && '必須楽曲',
                        inSongs.has(v.id) && '楽曲',
                        addedOf(v, fPlaylists) && `追加 ${addedOf(v, fPlaylists)}`,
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

      {/* 生成・保存（画面の下に固定） */}
      <div className="bg-background/95 fixed inset-x-0 bottom-0 z-20 border-t backdrop-blur">
        <div className="mx-auto max-w-3xl space-y-2 px-4 py-3">
          <details className="group">
            <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1">
              <ListMusic className="size-4" />
              <span className="text-sm font-medium">{draft.name.trim() || '（名前なし）'}</span>
              <Badge variant={valid ? 'default' : 'secondary'}>
                {valid ? `母集合 最大 ${poolMax} 曲・必須 ${nReq} 曲 → ${count} 曲まで` : '条件を指定してください'}
              </Badge>
              {preview && <Badge variant="outline">生成済み {preview.videos.length} 曲</Badge>}
              <span className="text-muted-foreground text-xs group-open:hidden">（押すと生成した曲）</span>
            </summary>
            <Card className="mt-2 max-h-[40dvh] gap-2 overflow-y-auto py-3">
              <CardContent className="px-3 text-sm">
                {preview ? (
                  <>
                    <p className="text-muted-foreground mb-1 text-xs">
                      母集合 {preview.pool} 曲から
                      {preview.playlists.length && draft.plPick ? `（再生リスト：${preview.playlists.map((id) => catalog?.playlists[plIndex.get(id) ?? -1]?.name ?? id).join('、')}）` : ''}
                      {preview.channels.length && draft.chPick ? `（チャンネル：${preview.channels.map((id) => catalog?.channels[chIndex.get(id) ?? -1] ?? id).join('、')}）` : ''}
                    </p>
                    <ol className="space-y-0.5">
                      {preview.videos.map((id, i) => (
                        <li key={id} className="flex gap-2">
                          <span className="text-muted-foreground w-6 shrink-0 text-right text-xs">{i + 1}</span>
                          <span className="min-w-0 flex-1 truncate">{byId.get(id)?.t ?? id}</span>
                          {inRequired.has(id) && i < nReq && <Badge variant="outline" className="px-1 py-0 text-[10px]">必須</Badge>}
                        </li>
                      ))}
                    </ol>
                  </>
                ) : (
                  <p className="text-muted-foreground">まだ生成していません（「生成」か、開くボタンで生成します）</p>
                )}
              </CardContent>
            </Card>
          </details>
          {!valid && catalog && checked.error && touched && <p className="text-destructive text-xs">{checked.error}</p>}
          {notice && <p className="text-muted-foreground text-xs">{notice}</p>}
          <ShuffleToggle scope="builder" fallback={false} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={!valid} onClick={generate}>
              {preview ? <RefreshCw /> : <Wand2 />}
              {preview ? '作り直す' : '生成'}
            </Button>
            <Button size="sm" disabled={!valid} onClick={() => open('music')}>
              <ListMusic />YouTube Music で開く
            </Button>
            <Button size="sm" variant="outline" disabled={!valid} onClick={() => open('youtube')}>
              <MonitorPlay />YouTube で開く
            </Button>
            <Button size="sm" variant="ghost" disabled={!valid || making} onClick={makeLinks}>
              {making ? <Loader2 className="animate-spin" /> : <Copy />}リンクを作る
            </Button>
            <Button size="sm" variant="outline" disabled={!valid || !draft.name.trim() || busy} onClick={save}>
              {busy ? <Loader2 className="animate-spin" /> : <Save />}
              {loaded && loaded === draft.name.trim() ? '上書き保存' : '名前を付けて保存'}
            </Button>
          </div>
          {links && (
            <div className="space-y-1.5 text-xs">
              {[
                ['YouTube Music', links.music_url],
                ['YouTube', links.youtube_url ?? links.fallback_url],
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
