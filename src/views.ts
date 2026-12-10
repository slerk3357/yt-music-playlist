// 画面（pages/ の React コンポーネント）に渡すデータを作る。ページの loader（*.server.ts）から使う。
// React に依存しない普通の関数なので、node --test でそのまま確かめられる。
import {
  ADD_ACTIONS, CHANNEL_TARGET, COMBO_ORDER_TARGET, COMBO_TARGET, MIXLIST_ORDER_TARGET, MIXLIST_TARGET, PLAYLIST_TARGET, PROMOTION_TARGET,
  SKIP_REVIEW_TARGET, isFixed, stateLabel,
} from "./decisions.js";
import { MAX_VIDEOS } from "./mix.js";
import { channelKey, describeMixlist, normalizeMixlist, orderByNames } from "./mixlist.js";

// 同期が書き出すデータ（data/mix/suggestions.json・review.json・index.json）の形
export type SugItem = { id: string; title?: string; channel?: string; published_at?: string; reason?: string; in?: string[] };
export type SugGroup = { name: string; id: string | null; items: SugItem[] };
// waiting：書き込み待ち（システムが入れる予定だったが、クォータの都合で入れられなかった曲）
export type HandGroup = { name: string; id: string; items: { id: string; title?: string; channel?: string; waiting?: boolean }[] };
export type Suggestions = {
  version: number; generated_at: string | null; groups: SugGroup[]; hand: HandGroup[];
  misc: { id: string; name: string } | null;
  // 「別の再生リストに追加」で選べる追加先（管理している再生リスト。未仕分け・却下は除く）
  destinations?: { id: string; name: string }[];
  // 整理リスト：元の再生リストから手で消してほしい曲（同期が書き出す）
  cleanup?: { name: string; id: string; items: { id: string; title?: string; channel?: string; reason?: string }[] }[];
  // 「管理しない曲」の再生リストと、その中身を記録した日時（checked_at。この時点までに入っていた曲は空にしてよい）
  skip?: SkipInfo | null;
  // 昇格した曲（新しい順）。examples はその再生リストの曲（入っている曲と、入れる予定の曲）の一部
  promotions?: Promotion[];
};
export type Promotion = {
  name: string; promoted_at: string; versions?: number | null; playlist_id?: string | null; playlist_name?: string;
  count?: number; examples?: { id: string; title?: string; channel?: string | null }[];
};
export type SkipInfo = { id: string | null; name: string; checked_at: string | null; checked_count?: number; recorded?: number };
// 管理外・対象外にしたもの（config.yaml の ignore_playlists・ignore_channels・ignore_video_ids・promotion.ignore と、管理しない曲）
export type Ignored = {
  playlists?: { id: string; name?: string; review?: boolean }[];
  channels?: { id: string; name?: string; review?: boolean }[];
  videos?: { id: string; title?: string; channel?: string }[];
  songs?: string[];
  skipped?: { id: string; title?: string; channel?: string; since?: string; by?: string }[];
};
export type ReviewItem = {
  kind: string; id: string; name?: string; note?: string; section?: string; video?: string;
  // kind skip（管理しない曲）：入っている管理中の再生リスト、both（両方に入っている）/ released（記録から外した）、外した日
  channel?: string; where?: string[]; state?: string; since?: string;
  // kind channel：理由の曲（管理している再生リストに入っている、そのチャンネルの曲）すべて
  videos?: { id: string; title?: string; playlist?: string }[];
};
export type Review = {
  version: number; generated_at: string | null; items: ReviewItem[]; entries?: { tier: string; name: string }[]; ignored?: Ignored;
};
export type MixIndex = {
  generated_at?: string | null;
  // added は videos と同じ順の、再生リストに入れた日（YYYY-MM-DD）
  playlists?: { id: string; name: string; kind?: string; videos?: string[]; added?: string[] }[];
  top_favorites?: { name: string; playlists: string[] }[];
  // オリジナルミックスリスト（config.yaml の mixlists。ID だけ）
  mixlists?: MixlistDef[];
  // 以前の「再生リストの組み合わせ」（同期で mixlists に移す前の index.json）
  combos?: { name: string; playlists: string[] }[];
  // t 曲名・c チャンネル名・ci チャンネルID・d 公開日（YYYY-MM-DD）・n 再生回数（上から3桁に丸めたもの）
  videos?: Record<string, { t?: string; c?: string; ci?: string; d?: string; n?: number }>;
};

/**
 * 「再生リスト」画面で検索・並べ替える曲の一覧（GET /api/catalog）。p は playlists の番号、c は channels の番号、
 * a は p と同じ順の、その再生リストに入れた日（YYYY-MM-DD。分からなければ ""）、d は公開日、n は再生回数（分からなければなし）
 */
export type CatalogVideo = { id: string; t: string; c: number; p: number[]; a: string[]; d?: string; n?: number };
export type Catalog = {
  generatedAt: string | null;
  playlists: { id: string; name: string; kind: string; count: number }[];
  channels: string[];
  // channels と同じ順の、チャンネルの ID（分からなければ "name:チャンネル名"。src/mixlist.js の channelKey）
  channelIds: string[];
  videos: CatalogVideo[];
};
export type DecisionRecord = {
  target: string; video: string; action: string; applied_at?: string | null; dest?: string | null; [k: string]: unknown;
};
export type Decisions = Map<string, DecisionRecord>;

export const EMPTY_SUGGESTIONS: Suggestions = { version: 1, generated_at: null, groups: [], hand: [], misc: null, destinations: [], cleanup: [] };
export const EMPTY_REVIEW: Review = { version: 1, generated_at: null, items: [] };

/** 提案先の再生リストID -> {group, n, items: Map(動画ID -> 提案)} */
export function suggestionIndex(sug: Suggestions) {
  const m = new Map<string, { group: SugGroup; n: number; items: Map<string, SugItem> }>();
  (sug.groups || []).forEach((g, n) => {
    if (g.id) m.set(g.id, { group: g, n, items: new Map(g.items.map((it) => [it.id, it])) });
  });
  return m;
}

/** 手動で追加してほしい曲の再生リストID -> {group, items: Map(動画ID -> 曲)} */
export function handIndex(sug: Suggestions) {
  const m = new Map<string, { group: HandGroup; items: Map<string, HandGroup['items'][number]> }>();
  for (const g of sug.hand || []) if (g.id) m.set(g.id, { group: g, items: new Map(g.items.map((it) => [it.id, it])) });
  return m;
}

/** 手動で追加してほしい曲のうち、「管理しない」にしていないもの。 */
export function handPending(g: HandGroup, decisions: Decisions | null) {
  if (!decisions) return g.items;
  return g.items.filter((it) => {
    const r = decisions.get(`${g.id}:${it.id}`);
    return !r || r.action !== "skip" || r.result === "released";
  });
}

/** 日時（ISO 8601）を日本時間の「2026-12-04 04:17」に。 */
export function jst(iso: string | null | undefined) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
}

/** 「管理しない曲」の再生リストの状態（いつ中身を記録したか。それまでに入れた曲は空にしてよい） */
export function skipView(sug: Suggestions) {
  const s = sug.skip;
  if (!s) return null;
  return {
    name: s.name || "管理しない曲",
    playlistUrl: s.id ? `https://www.youtube.com/playlist?list=${encodeURIComponent(s.id)}` : null,
    checkedAt: jst(s.checked_at),
    checkedCount: Number(s.checked_count || 0),
    recorded: Number(s.recorded || 0),
  };
}

export function decisionMap(records: DecisionRecord[] | null | undefined): Decisions {
  const m: Decisions = new Map();
  for (const r of records || []) m.set(`${r.target}:${r.video}`, r);
  return m;
}

/** まだ決めていない提案（取り消したものも含む）。 */
export function undecided(g: SugGroup, decisions: Decisions | null): SugItem[] {
  if (!decisions || !g.id) return g.items;
  return g.items.filter((it) => {
    const r = decisions.get(`${g.id}:${it.id}`);
    return !r || r.action === "none" || (ADD_ACTIONS.includes(r.action) && r.applied_at && !isFixed(r))
      || (r.action === "skip" && r.result === "released");   // 管理しない記録から外れた曲は、決め直す
  });
}

/** 決定の保存先（D1）から決定を読む。使えなければ null。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Part = { items: string[]; pick?: number };
export type MixlistDef = { name: string; count?: number; playlists?: Part; channels?: Part; songs?: string[]; required?: Part };
export type Mixlist = MixlistDef & { count: number; pending: boolean };

/** D1 の記録（dest は定義の JSON。以前の組み合わせはカンマ区切りの再生リストID）から、ID だけの定義を読む。 */
function definitionFromRecord(r: DecisionRecord): unknown {
  if (r.target === COMBO_TARGET) return { playlists: { items: String(r.dest || "").split(",").filter(Boolean) } };
  try {
    return JSON.parse(String(r.dest || ""));
  } catch {
    return null;
  }
}

/**
 * オリジナルミックスリスト：config.yaml の分（index.mixlists。移す前の index.combos も）に、まだ同期で反映していない
 * 保存・削除・名前の変更・並べ替え（D1）を重ねたもの。保存したらすぐにトップから再生できるようにする。
 * 管理していない再生リストは除き、条件がなくなったものは出さない。
 */
export function effectiveMixlists(index: MixIndex, decisions: Decisions | null): Mixlist[] {
  const known = new Set((index.playlists || []).map((p) => p.id));
  const clean = (name: string, def: unknown, pending: boolean): Mixlist | null => {
    const d = (def && typeof def === "object" ? def : {}) as Record<string, unknown>;
    const pls = d.playlists as { items?: unknown[]; pick?: number } | undefined;
    const items = (pls?.items || []).map((x) => (typeof x === "string" ? x : (x as { id?: string })?.id)).filter((id): id is string => !!id && known.has(id));
    const fixed = { ...d, playlists: items.length ? { items, ...(pls?.pick && pls.pick < items.length ? { pick: pls.pick } : {}) } : undefined };
    const r = normalizeMixlist(fixed);
    return r.definition ? { name, ...r.definition, pending } as Mixlist : null;
  };
  let list: Mixlist[] = [];
  for (const m of index.mixlists || []) {
    const x = clean(m.name, m, false);
    if (x) list.push(x);
  }
  for (const c of index.combos || []) {
    const x = !list.some((y) => y.name === c.name) && clean(c.name, { playlists: { items: c.playlists } }, false);
    if (x) list.push(x);
  }
  const targets = [MIXLIST_TARGET, MIXLIST_ORDER_TARGET, COMBO_TARGET, COMBO_ORDER_TARGET];
  const recs = [...(decisions?.values() || [])]
    .filter((r) => targets.includes(r.target) && !r.applied_at)
    .sort((a, b) => String(a.decided_at).localeCompare(String(b.decided_at)));
  for (const r of recs) {
    if (r.target === MIXLIST_ORDER_TARGET || r.target === COMBO_ORDER_TARGET) {
      let names: string[] = [];
      try {
        names = JSON.parse(String(r.dest || "[]")).map(String);
      } catch {
        names = [];
      }
      list = orderByNames(list, names);
      continue;
    }
    const at = list.findIndex((m) => m.name === r.video);
    if (r.action === "delete") {
      if (at >= 0) list.splice(at, 1);
    } else if (r.action === "rename") {
      const to = String(r.dest_name || "");
      if (at >= 0 && to && !list.some((m) => m.name === to)) list[at] = { ...list[at], name: to, pending: true };
    } else if (r.action === "save") {
      const m = clean(r.video, definitionFromRecord(r), true);
      if (!m) continue;
      if (at >= 0) list[at] = m;
      else list.push(m);
    }
  }
  return list;
}

export async function readDecisions(c: any): Promise<Decisions | null> {
  const log = c.get("decisions");
  if (!log) return null;
  try {
    return decisionMap(await log.list());
  } catch {
    return null;
  }
}

/** n 曲を 50 曲ずつに分けたときの区切り [{p, from, to}] */
export function chunks(n: number) {
  return Array.from({ length: Math.ceil(n / MAX_VIDEOS) }, (_, p) => ({
    p, from: p * MAX_VIDEOS + 1, to: Math.min(n, (p + 1) * MAX_VIDEOS),
  }));
}

const count = (groups: { items: unknown[] }[] | undefined) => (groups || []).reduce((n, g) => n + g.items.length, 0);

/** メニュー */
export function menuView({ index, sug, review }: { index: MixIndex; sug: Suggestions; review: Review }, decisions: Decisions | null = null) {
  const names = new Map((index.playlists || []).map((p) => [p.id, p.name]));
  return {
    generatedAt: index.generated_at || null,
    playlists: (index.playlists || []).length,
    videos: (index.playlists || []).reduce((s, p) => s + (p.videos || []).length, 0),
    tops: (index.top_favorites || []).map((g) => ({
      name: g.name, href: `/top/${encodeURIComponent(g.name)}`, playlists: g.playlists.length,
    })),
    mixlists: effectiveMixlists(index, decisions).map((m) => ({
      name: m.name, href: `/mixlist/${encodeURIComponent(m.name)}`, pending: m.pending, summary: describeMixlist(m),
      playlists: (m.playlists?.items || []).map((id) => names.get(id) || id),
    })),
    counts: {
      suggestions: count(sug.groups), hand: count(sug.hand), review: (review.items || []).length, cleanup: count(sug.cleanup),
      promotions: (sug.promotions || []).length,
    },
    skip: skipView(sug),
  };
}

/** 管理外・対象外にしたものの一覧（「管理外」画面） */
export function ignoredView(review: Review) {
  const ig: Ignored = review.ignored || {};
  const yt = (id: string) => `https://youtu.be/${encodeURIComponent(id)}`;
  return {
    generatedAt: review.generated_at || null,
    playlists: (ig.playlists || []).map((p) => ({
      id: p.id, name: p.name || p.id, review: !!p.review, url: `https://www.youtube.com/playlist?list=${encodeURIComponent(p.id)}`,
    })),
    channels: (ig.channels || []).map((c) => ({
      id: c.id, name: c.name || c.id, review: !!c.review, url: `https://www.youtube.com/channel/${encodeURIComponent(c.id)}`,
    })),
    videos: (ig.videos || []).map((v) => ({ id: v.id, title: v.title || v.id, channel: v.channel || "", url: yt(v.id) })),
    songs: (ig.songs || []).map(String),
    skipped: (ig.skipped || []).map((v) => ({
      id: v.id, title: v.title || v.id, channel: v.channel || "", since: v.since || "",
      by: v.by === "worker" ? "画面で選択" : "再生リストから", url: yt(v.id),
    })),
  };
}

/** 昇格した曲。誤った昇格（アーティスト名など）は却下できる。decisions は decisionMap（D1 が使えなければ null） */
export function promotionsView(sug: Suggestions, decisions: Decisions | null) {
  return {
    generatedAt: sug.generated_at || null,
    canDecide: !!decisions,
    items: (sug.promotions || []).map((p) => {
      const rec = decisions ? decisions.get(`${PROMOTION_TARGET}:${p.name}`) : null;
      return {
        name: p.name,
        promotedAt: String(p.promoted_at || ""),
        versions: Number(p.versions || 0),
        playlistUrl: p.playlist_id ? `https://www.youtube.com/playlist?list=${encodeURIComponent(p.playlist_id)}` : null,
        playlistName: p.playlist_name || p.name,
        count: Number(p.count || 0),
        examples: (p.examples || []).map((e) => ({ id: e.id, title: e.title || e.id, channel: e.channel || "" })),
        action: rec?.action || "",
        applied: !!rec?.applied_at,
        label: stateLabel(rec),
      };
    }),
  };
}

/** 追加の提案。decisions は decisionMap（D1 が使えなければ null） */
export function suggestionsView(sug: Suggestions, decisions: Decisions | null) {
  const groups = sug.groups || [];
  // 同じ曲が複数の再生リストに提案されている場合に、ほかの提案先も表示する
  const targetsOf = new Map<string, string[]>();
  for (const g of groups) for (const it of g.items) targetsOf.set(it.id, [...(targetsOf.get(it.id) || []), g.name]);
  const misc = sug.misc && sug.misc.id ? { id: sug.misc.id, name: sug.misc.name } : null;
  return {
    generatedAt: sug.generated_at || null,
    total: count(groups),
    canDecide: !!decisions,
    misc,
    skip: skipView(sug),
    destinations: (sug.destinations || []).map((d) => ({ id: d.id, name: d.name })),
    groups: groups.map((g, n) => ({
      n,
      id: g.id || null,
      name: g.name,
      playlistUrl: g.id ? `https://www.youtube.com/playlist?list=${encodeURIComponent(g.id)}` : null,
      opens: chunks(undecided(g, decisions).length).map(({ p, from, to }) => ({
        from, to, music: `/suggestions/${n}?p=${p}`, youtube: `/suggestions/${n}?p=${p}&to=youtube`,
      })),
      items: g.items.map((it) => {
        const rec = decisions && g.id ? decisions.get(`${g.id}:${it.id}`) : null;
        return {
          id: it.id,
          title: it.title || it.id,
          channel: it.channel || "",
          date: it.published_at ? String(it.published_at).slice(0, 10) : "",
          reason: it.reason || "",
          in: it.in || [],
          others: (targetsOf.get(it.id) || []).filter((x) => x !== g.name),
          action: rec?.action || "",
          dest: rec?.action === "other" ? rec.dest || null : null,
          fixed: isFixed(rec),
          label: stateLabel(rec),
          canDecide: !!(g.id && decisions),
          // 「その他の曲に追加」：その他の曲の再生リストがあり、提案先がその他の曲ではなく、まだ入っていない曲だけ
          canMisc: !!(misc && g.id !== misc.id && !(it.in || []).includes(misc.name)),
          // 「管理しない」：どの再生リストにも入っていない曲だけ（入っている曲は「却下」）
          canSkip: !!(g.id && decisions && !(it.in || []).length),
        };
      }),
    })),
  };
}

/** 手動で追加してほしい曲。一時リストは既定で YouTube Music で開く（アプリでまとめて保存できるのは YouTube Music だけ） */
export function handView(sug: Suggestions, decisions: Decisions | null = null) {
  const groups = sug.hand || [];
  return {
    generatedAt: sug.generated_at || null,
    total: count(groups),
    canDecide: !!decisions,
    skip: skipView(sug),
    groups: groups.map((g, n) => ({
      n,
      id: g.id,
      name: g.name,
      playlistUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(g.id)}`,
      opens: chunks(handPending(g, decisions).length).map(({ p, from, to }) => ({
        from, to, music: `/hand/${n}?p=${p}`, youtube: `/hand/${n}?p=${p}&to=youtube`,
      })),
      items: g.items.map((it) => {
        const rec = decisions ? decisions.get(`${g.id}:${it.id}`) : null;
        return {
          id: it.id, title: it.title || it.id, channel: it.channel || "", waiting: !!it.waiting,
          action: rec?.action || "", fixed: isFixed(rec), label: stateLabel(rec),
        };
      }),
    })),
  };
}

export const REVIEW_KINDS = {
  channel: {
    title: "チャンネル（ignore_channels）",
    about: "管理している再生リストに動画が入っていたものの、監視対象（3分類）にも ignore_channels にも書かれていなかったチャンネルです。"
      + "自動で ignore_channels（監視しない）に入れてあります。",
    todo: "監視したいなら、config.yaml の top_favorites・favorites・occasional のどれか（同じ人の channels に足す など）に移します。"
      + "監視しないままでよければ、ignore_channels のその行の「# 要確認…」のコメントを消します。",
    link: (id: string) => `https://www.youtube.com/channel/${encodeURIComponent(id)}`,
  },
  playlist: {
    title: "再生リスト（ignore_playlists）",
    about: "YouTube にあったものの、config.yaml のどこにも書かれていなかった再生リストです。自動で ignore_playlists（管理外）に入れてあります。",
    todo: "管理外のままでよければ「管理外のまま確認済みにする」、曲名の再生リストなら「お気に入りの曲にする」を選びます（次の同期で config.yaml に反映）。"
      + "3分類の項目の再生リストや特別再生リストにしたいときは、config.yaml の正しい場所へ手で移します。",
    link: (id: string) => `https://www.youtube.com/playlist?list=${encodeURIComponent(id)}`,
  },
  missing: {
    title: "見つからない再生リスト（config.yaml にある再生リスト）",
    about: "config.yaml に id がある再生リストが、自分の再生リストの一覧にも、ID で探しても見つかりません（削除した・ほかのチャンネルのもの など）。"
      + "id は config.yaml に残し、作り直しません（新旧の重複を防ぐため）。その再生リストへの追加は止めています。",
    todo: "削除したなら、config.yaml のその再生リストの id を消すと次の同期で作り直します（要らなければ項目ごと消します）。"
      + "ほかのチャンネルのものなら、同期に使うアカウント（認可したチャンネル。レポートに出ます）を確かめてください。見つかるようになれば、この一覧から消えます。",
    link: (id: string) => `https://www.youtube.com/playlist?list=${encodeURIComponent(id)}`,
  },
  promotion: {
    title: "昇格を却下した曲の再生リスト（YouTube で削除してください）",
    about: "昇格を却下したため、この再生リストはもう管理していません。このシステムは再生リストを消さないので、そのまま残っています。",
    todo: "YouTube で再生リストを削除してください（入っている曲は、ほかの再生リストにも入っています）。削除すると、次の同期でこの一覧から消えます。",
    link: (id: string) => `https://www.youtube.com/playlist?list=${encodeURIComponent(id)}`,
  },
  skip: {
    title: "管理しない曲（管理している再生リストにも入っている曲）",
    about: "「管理しない曲」の再生リストに入れた曲が、管理している再生リスト（未仕分け以外）にも入っていました。"
      + "要らない曲は元の再生リストから消せば二度と入れないので、「管理しない曲」に入れたのは操作ミスとみなし、管理しない曲としては記録していません（記録済みだったものは外しました）。",
    todo: "「両方に入っています」の曲は、残したいなら「管理しない曲」から、要らないなら元の再生リストから消します（次の同期で一覧から消えます）。"
      + "「記録から外しました」の曲は、そのままでよければ「確認済みにする」を押します。",
    link: (id: string) => `https://youtu.be/${encodeURIComponent(id)}`,
  },
};

/** 要確認（config.yaml で「# 要確認」が付いている項目と、管理しない曲の食い違い） */
export function reviewView(review: Review, decisions: Decisions | null = null) {
  const items = review.items || [];
  return {
    generatedAt: review.generated_at || null,
    total: items.length,
    // チャンネルを監視対象にするときの追加先（既存の項目）。新しい項目も作れる
    entries: (review.entries || []).map((e) => ({ tier: e.tier, name: e.name })),
    canDecide: !!decisions,
    sections: Object.entries(REVIEW_KINDS).map(([kind, k]) => ({
      kind, title: k.title, about: k.about, todo: k.todo,
      items: items.filter((it) => it.kind === kind).map((it) => ({
        id: it.id, name: it.name || it.id, note: it.note || "", url: k.link(it.id),
        // 理由になった曲（config.yaml のコメントにあるリンク）
        videoUrl: it.video ? `https://youtu.be/${encodeURIComponent(it.video)}` : null,
        reasons: (it.videos || []).map((v) => ({
          id: v.id, title: v.title || v.id, playlist: v.playlist || "", url: `https://youtu.be/${encodeURIComponent(v.id)}`,
        })),
        ...(() => {
          const target = kind === "channel" ? CHANNEL_TARGET : kind === "skip" ? SKIP_REVIEW_TARGET
            : kind === "playlist" ? PLAYLIST_TARGET : null;
          const rec = target && decisions ? decisions.get(`${target}:${it.id}`) : null;
          return { action: rec?.action || "", tier: String(rec?.dest || ""), entry: String(rec?.dest_name || ""), label: stateLabel(rec) };
        })(),
        channel: String(it.channel || ""),
        where: (it.where || []).map(String),
        state: String(it.state || ""),
        since: String(it.since || ""),
      })),
    })).filter((s) => s.items.length),
  };
}

/** 管理している曲（ミックスの対象と同じ）を、検索しやすい形にする。 */
export function catalogView(index: MixIndex): Catalog {
  const playlists = (index.playlists || []).filter((p) => (p.videos || []).length > 0);
  const meta = index.videos || {};
  const chIndex = new Map<string, number>();
  const channels: string[] = [];
  const channelIds: string[] = [];
  const byId = new Map<string, CatalogVideo>();
  playlists.forEach((pl, n) => {
    (pl.videos || []).forEach((id, k) => {
      let v = byId.get(id);
      if (!v) {
        const ch = channelKey(meta[id]);
        if (!chIndex.has(ch)) {
          chIndex.set(ch, channels.length);
          channels.push(meta[id]?.c || "");
          channelIds.push(ch);
        }
        v = { id, t: meta[id]?.t || id, c: chIndex.get(ch)!, p: [], a: [] };
        if (meta[id]?.d) v.d = meta[id]!.d;
        if (typeof meta[id]?.n === "number") v.n = meta[id]!.n;
        byId.set(id, v);
      }
      v.p.push(n);
      v.a.push(pl.added?.[k] || "");
    });
  });
  return {
    generatedAt: index.generated_at || null,
    playlists: playlists.map((p) => ({ id: p.id, name: p.name, kind: p.kind || "other", count: (p.videos || []).length })),
    channels,
    channelIds,
    videos: [...byId.values()],
  };
}

/** 管理している曲の動画ID の集合（GET /make で、管理している曲だけを受け付けるため）。 */
export function managedIds(index: MixIndex): Set<string> {
  const s = new Set<string>();
  for (const p of index.playlists || []) for (const v of p.videos || []) s.add(v);
  return s;
}

/** 整理リスト（元の再生リストから手で消してほしい曲） */
export function cleanupView(sug: Suggestions) {
  const groups = sug.cleanup || [];
  return {
    generatedAt: sug.generated_at || null,
    total: count(groups),
    groups: groups.map((g, n) => ({
      n,
      name: g.name,
      playlistUrl: `https://www.youtube.com/playlist?list=${encodeURIComponent(g.id)}`,
      opens: chunks(g.items.length).map(({ p, from, to }) => ({
        from, to, youtube: `/cleanup/${n}?p=${p}&to=youtube`, music: `/cleanup/${n}?p=${p}&to=music`,
      })),
      items: g.items.map((it) => ({
        id: it.id, title: it.title || it.id, channel: it.channel || "", reason: it.reason || "",
        url: `https://youtu.be/${encodeURIComponent(it.id)}`,
      })),
    })),
  };
}

export type ReportFile = { id: string; kind: string; at: string; title: string; body: string };
export const REPORT_KIND_LABEL: Record<string, string> = { sync: "毎日の同期", create: "再生リストの作成のみ" };

/** 実行レポートの一覧（新しい順） */
export function reportsView(reports: ReportFile[]) {
  return {
    reports: reports.map((r) => ({
      id: r.id, at: r.at, kind: REPORT_KIND_LABEL[r.kind] || r.kind, title: r.title,
      warnings: (r.body.match(/^## 警告/m) ? 1 : 0),
    })),
  };
}

/** 実行レポート1件（なければ null） */
export function reportView(reports: ReportFile[], id: string) {
  const i = reports.findIndex((r) => r.id === id);
  if (i < 0) return { report: null, newer: null, older: null };
  const r = reports[i];
  return {
    report: { id: r.id, at: r.at, kind: REPORT_KIND_LABEL[r.kind] || r.kind, body: r.body },
    newer: i > 0 ? reports[i - 1].id : null,
    older: i < reports.length - 1 ? reports[i + 1].id : null,
  };
}
