// 各ルート（routes/。画面以外）の処理。画面は pages/（React）にある。Hono の Context（c）を受け取り、Response を返す。
//
// c.get("data")      : { index, sug, review, sugIndex }（ビルド時に組み込んだデータ。middleware/02.context.js）
// c.get("decisions") : DecisionLog（決定の保存先。D1）
// c.get("email")     : ログインした人のメールアドレス（middleware/01.access.js）
//
// YouTube Data API は使わない（クォータ消費 0）。一時リストは watch_videos で作る。
import { ACTIONS, stateLabel } from "./decisions.js";
import {
  MAX_VIDEOS, YT_PACKAGE, escapeHtml, intentUrl, musicUrl, parseWatchRedirect, pickMix, sample, shuffleParam, watchVideosUrl,
} from "./mix.js";
import { mixSources, normalizeMixlist } from "./mixlist.js";
import {
  EMPTY_REVIEW, EMPTY_SUGGESTIONS, catalogView, effectiveMixlists, handIndex, handPending, managedIds, readDecisions, suggestionIndex,
  undecided,
} from "./views.ts";

/** 組み込んだデータから、ルートで使うデータを作る。 */
export function buildData(index, suggestions, review, reports = []) {
  const sug = { ...EMPTY_SUGGESTIONS, ...(suggestions || {}) };
  return {
    index, sug, review: { ...EMPTY_REVIEW, ...(review || {}) }, sugIndex: suggestionIndex(sug), handIndex: handIndex(sug),
    // 「再生リスト」用（組み込みデータから一度だけ作る）
    catalog: catalogView(index), managed: managedIds(index),
    // オリジナルミックスリストの選曲に使う表（再生リスト・チャンネル → 動画）
    sources: mixSources(index),
    reports: reports || [],
  };
}

const NO_STORE = { "Cache-Control": "no-store" };

export const text = (body, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...NO_STORE } });
export const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 2), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...NO_STORE } });
const redirect = (location) => new Response(null, { status: 302, headers: { Location: location, ...NO_STORE } });

const USER_AGENTS = [
  ["android", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"],
  ["pc", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"],
];
// www で断られたときは、モバイル版（m.youtube.com）でも試す
const WATCH_HOSTS = ["www.youtube.com", "m.youtube.com"];

/** リダイレクトせずにページを返したときは、本文から一時リスト（TLGG…）の ID を探す。 */
export function parseWatchBody(body, firstVideo) {
  const m = /(?:[?&;"]|\\u0026)list=(TLGG[0-9A-Za-z_-]{10,})|"playlistId":"(TLGG[0-9A-Za-z_-]{10,})"/.exec(body || "");
  const list = m && (m[1] || m[2]);
  return list && firstVideo ? { v: firstVideo, list } : null;
}

/** 応答の本文から、断られた理由の手がかりを探す（診断用。本文そのものは残さない）。 */
export function bodyHint(body) {
  const b = String(body || "");
  if (!b) return "本文なし";
  if (/consent\.(youtube|google)\.com|before you continue|続行する前に/i.test(b)) return "同意画面";
  if (/google\.com\/sorry|unusual traffic|recaptcha|captcha/i.test(b)) return "ロボット確認（captcha）";
  if (/confirm you.re not a bot|ボットではないことを確認/i.test(b)) return "ロボット確認（ログインを求める）";
  if (/TLGG/.test(b)) return "TLGG あり";
  return `ほかのページ（${b.length} 文字）`;
}

/** Location を、クエリを除いた「ホスト＋パス」にする（診断用。動画 ID などは残さない）。 */
function locationHint(location) {
  if (!location) return null;
  try {
    const u = new URL(location, "https://www.youtube.com");
    return `${u.host}${u.pathname}${u.searchParams.has("list") ? "（list あり）" : ""}`;
  } catch {
    return "（読めない URL）";
  }
}

/** Apps Script のウェブアプリ（gas-temp-list/）に、一時リストを代わりに作ってもらう。 */
async function viaAppsScript(url, videoIds, fetchImpl, trace) {
  const step = { host: "Apps Script", ua: "-" };
  try {
    const u = new URL(url);
    u.searchParams.set("v", videoIds.slice(0, MAX_VIDEOS).join(","));
    const res = await fetchImpl(u.toString(), { redirect: "follow", headers: { Accept: "application/json" } });
    step.status = res.status;
    const body = await res.json().catch(() => null);
    const got = body?.ok && typeof body.list === "string" && /^TLGG[0-9A-Za-z_-]{10,}$/.test(body.list)
      ? { v: typeof body.v === "string" ? body.v : videoIds[0], list: body.list } : null;
    step.ok = !!got;
    if (!got) step.body = String(body?.error || "応答を読めません").slice(0, 200);
    trace?.push(step);
    return got;
  } catch (e) {
    step.error = String(e?.message || e).slice(0, 200);
    trace?.push(step);
    return null;
  }
}

/**
 * watch_videos で一時リスト（TLGG…）を作り、v と list を返す。失敗したら null。
 * 同意画面などで失敗することがあるので、User-Agent とホスト（www / m）を変えて試し、リダイレクトでなければ本文も探す。
 * ロボット確認（www.google.com/sorry）に送られたら、Worker の IP アドレスが止められているので、ほかを試さず
 * Apps Script（opts.appsScriptUrl があれば）に代わりに作ってもらう。
 * trace（配列）を渡すと、試した結果（状態コード・リダイレクト先のホストとパス・本文の手がかり）を入れる。
 */
export async function resolveTemporaryList(videoIds, fetchImpl = fetch, trace = null, opts = {}) {
  const path = watchVideosUrl(videoIds).replace(/^https:\/\/[^/]+/, "");
  let blocked = false;
  attempts: for (const host of WATCH_HOSTS) {
    for (const [uaName, ua] of USER_AGENTS) {
      const step = { host, ua: uaName };
      try {
        const res = await fetchImpl(`https://${host}${path}`, {
          redirect: "manual",
          headers: {
            Cookie: "SOCS=CAI; CONSENT=YES+cb", // 同意画面（consent.youtube.com）へのリダイレクトを避ける
            "User-Agent": ua,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "ja,en;q=0.8",
          },
        });
        step.status = res.status;
        const location = res.headers.get("location");
        step.location = locationHint(location);
        let got = parseWatchRedirect(location);
        if (!got && res.status === 200) {
          const body = await res.text().catch(() => "");
          got = parseWatchBody(body, videoIds[0]);
          step.body = bodyHint(body);
        }
        step.ok = !!got;
        trace?.push(step);
        if (got) return got;
        if (/^www\.google\.com\/sorry/.test(step.location || "")) {
          blocked = true;
          break attempts;
        }
      } catch (e) {
        step.error = String(e?.message || e).slice(0, 200);
        trace?.push(step);
      }
    }
  }
  if (opts.appsScriptUrl) return viaAppsScript(opts.appsScriptUrl, videoIds, fetchImpl, trace);
  if (blocked) trace?.push({ host: "Apps Script", ua: "-", error: "未設定（TEMP_LIST_URL）。ロボット確認を避けるには README の「一時リスト用の Apps Script」を参照" });
  return null;
}

/** 試した結果の短い説明（失敗の画面に出す）。 */
export function traceSummary(trace) {
  return (trace || []).map((t) => `${t.host}${t.ua === "-" ? "" : `（${t.ua}）`}: ${t.error ? (t.host === "Apps Script" && !t.status ? t.error : `接続エラー ${t.error}`) : [t.status, t.location && `→ ${t.location}`, t.body].filter(Boolean).join(" ")}`);
}

const query = (c) => c.req.query() || {};
const wantsJson = (q) => q.format === "json";
const pageOf = (q) => Math.max(0, Number.parseInt(q.p ?? "0", 10) || 0);
const tempList = (c, ids) => {
  const trace = [];
  c.set("tempTrace", trace);
  return (c.get("resolveTemporaryList") || resolveTemporaryList)(ids, fetch, trace, { appsScriptUrl: c.get("tempListUrl") }).catch(() => null);
};

/**
 * 一時リストを作れなかったときの画面。以前は watch_videos（YouTube）へそのまま送っていたため、
 * YouTube Music を選んだのに YouTube が開いていた。どちらで開くかを選べるようにし、もう一度試せるようにする。
 */
export const FAILURE_KEY = "ytpl-temp-failures";
export const FAILURE_MAX = 50;

/** 失敗の記録をブラウザ（localStorage）に足す script。path は開こうとした URL（もう一度試すのに使う）。 */
function failureScript(c, count) {
  const u = new URL(c.req.url);
  u.searchParams.delete("app");
  const entry = JSON.stringify({ path: u.pathname + u.search, count }).replace(/</g, "\\u003c");
  return `try{var k=${JSON.stringify(FAILURE_KEY)},e=${entry};e.at=new Date().toISOString();`
    + `var a=JSON.parse(localStorage.getItem(k)||"[]");if(!Array.isArray(a))a=[];a.unshift(e);`
    + `localStorage.setItem(k,JSON.stringify(a.slice(0,${FAILURE_MAX})))}catch(_){}`;
}

/**
 * YouTube で開く URL。watch_videos を YouTube が開けば、そこで一時リストになるので、こちらでは一時リストを作らない
 * （YouTube Music には watch_videos がないため、Music のときだけ一時リストの ID を取りに行く）。
 */
function youtubeOpen(q, ids) {
  const url = watchVideosUrl(ids);
  return q.app === "intent" ? intentUrl(url, YT_PACKAGE) : url;
}

function traceHtml(trace) {
  const lines = traceSummary(trace);
  return lines.length
    ? `<details style="margin:.5rem 0;font-size:.85rem;color:#555"><summary>YouTube の応答（原因の手がかり）</summary><ul>`
      + lines.map((l) => `<li>${escapeHtml(l)}</li>`).join("") + `</ul></details>`
    : "";
}

/**
 * GET /api/diag/temp-list?v=<動画ID>,… 一時リストを作るときの YouTube の応答を調べる（診断用。既定は管理している曲から5曲）。
 * 結果には動画 ID や一時リストの ID は入れない（状態コード・リダイレクト先のホストとパス・本文の手がかりだけ）。
 */
export async function diagTempListRoute(c) {
  const q = query(c);
  const { managed } = c.get("data");
  const ids = String(q.v || "").split(",").map((s) => s.trim()).filter((id) => managed.has(id)).slice(0, MAX_VIDEOS);
  const use = ids.length ? ids : [...managed].slice(0, 5);
  if (!use.length) return json({ error: "管理している曲がありません" }, 400);
  const trace = [];
  const started = Date.now();
  const got = await resolveTemporaryList(use, fetch, trace, { appsScriptUrl: c.get("tempListUrl") }).catch((e) => ({ error: String(e) }));
  return json({
    ok: !!got?.list, videos: use.length, ms: Date.now() - started,
    colo: c.req.raw?.cf?.colo ?? null, country: c.req.raw?.cf?.country ?? null,
    attempts: trace, summary: traceSummary(trace),
  });
}

/**
 * GET /diag/music-links  YouTube Music で一時リストを開く方法を、スマホで試すためのリンク集（診断用）。
 * Worker からは YouTube にロボット確認で断られるため、端末から一時リストを作れるかを確かめる。
 */
export function diagMusicLinksRoute(c) {
  const { managed, index } = c.get("data");
  const ids = [...managed].slice(0, 5);
  if (!ids.length) return text("管理している曲がありません", 400);
  const list = ids.join(",");
  const tests = [
    ["A", "YouTube Music の watch_videos（普通のリンク）", `https://music.youtube.com/watch_videos?video_ids=${list}`],
    ["B", "YouTube Music の watch_videos（YouTube Music アプリを指定）", intentUrl(`https://music.youtube.com/watch_videos?video_ids=${list}`)],
    ["C", "YouTube の watch_videos を YouTube Music アプリで開く", intentUrl(`https://www.youtube.com/watch_videos?video_ids=${list}`)],
    ["D", "YouTube の watch_videos を YouTube アプリで開く（比較用。今も使える方法）", intentUrl(`https://www.youtube.com/watch_videos?video_ids=${list}`, YT_PACKAGE)],
  ];
  const titles = ids.map((id, k) => `<li>${k + 1}. ${escapeHtml(index.videos?.[id]?.t || id)}</li>`).join("");
  const body = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<title>YouTube Music の一時リストの試験</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:1.5rem auto;padding:0 1rem;line-height:1.6">`
    + `<h1 style="font-size:1.2rem">YouTube Music の一時リストの試験</h1>`
    + `<p>それぞれ押して、YouTube Music（D は YouTube）で、下の ${ids.length} 曲がこの順の一時リストとして再生されるか確かめてください。</p>`
    + `<ol style="font-size:.9rem;color:#444;list-style:none;padding:0">${titles}</ol>`
    + tests.map(([k, label, href]) => `<p><a href="${escapeHtml(href)}" style="display:block;padding:.7rem 1rem;border:1px solid #ccc;border-radius:.6rem;text-decoration:none;color:#111">`
      + `<b>${k}</b>　${escapeHtml(label)}</a></p>`).join("")
    + `<h2 style="font-size:1rem;margin-top:1.5rem">E　ブラウザで作って、YouTube Music に持っていく</h2>`
    + `<p>下の URL をコピーし、Chrome のアドレスバーに貼って開きます（アドレスバーに入力すると、アプリではなくブラウザで開きます）。`
    + `開いたあとの URL（watch?v=…&amp;list=TLGG…）の <code>www.youtube.com</code> か <code>m.youtube.com</code> を <code>music.youtube.com</code> に書き換えて開き、YouTube Music で同じ並びになるか確かめてください。</p>`
    + `<textarea readonly rows="3" style="width:100%;font-size:.8rem" onclick="this.select()">${escapeHtml(`https://www.youtube.com/watch_videos?video_ids=${list}`)}</textarea>`
    + `</body></html>`;
  return new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8", ...NO_STORE } });
}

function fallbackPage(c, q, ids) {
  const music1 = `https://music.youtube.com/watch?v=${encodeURIComponent(ids[0])}`;
  const musicHref = q.app === "intent" ? intentUrl(music1) : music1;
  const yt = watchVideosUrl(ids);
  const ytHref = q.app === "intent" ? intentUrl(yt, YT_PACKAGE) : yt;
  const wantYoutube = q.to === "youtube";
  const link = (href, label, primary) =>
    `<a href="${escapeHtml(href)}" style="display:block;margin:.5rem 0;padding:.7rem 1rem;border-radius:.6rem;text-decoration:none;`
    + `${primary ? "background:#111;color:#fff" : "border:1px solid #ccc;color:#111"}">${escapeHtml(label)}</a>`;
  const body = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">`
    + `<title>一時リストを作れませんでした</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:2rem auto;padding:0 1rem;line-height:1.6">`
    + `<h1 style="font-size:1.2rem">一時リストを作れませんでした</h1>`
    + `<p>YouTube が一時リスト（${ids.length} 曲）の作成に応じませんでした。少し待ってもう一度試すか、開き方を選んでください。</p>`
    + traceHtml(c.get("tempTrace"))
    + link(c.req.url, "もう一度試す", true)
    + (wantYoutube ? "" : link(musicHref, "YouTube Music で1曲目を開く（一時リストなし）", false))
    + link(ytHref, `YouTube で開く（${ids.length} 曲。YouTube 側で一時リストになります）`, false)
    + `<p><a href="javascript:history.back()">戻る</a></p>`
    // YouTube Music 用のリンクを作れなかったことを、このブラウザに残す（画面の上に出る。src/components/temp-failures.tsx）
    + (wantYoutube ? "" : `<script>${failureScript(c, ids.length)}</script>`)
    + `</body></html>`;
  return new Response(body, { status: 502, headers: { "Content-Type": "text/html; charset=utf-8", ...NO_STORE } });
}

// ---- 一時リストへのリダイレクト ----------------------------------------------------------

/**
 * GET /random・/playlists?k=3・/top/<name>・/mixlist/<name> ミックス（YouTube Music の一時リストへ 302）。
 * shuffle=1 なら選んだ曲（必須楽曲も含む）をランダムな順に並べる（既定は shuffle=0：再生リストの順。必須楽曲は先頭）。
 */
export async function mixRoute(c, mode) {
  const q = query(c);
  const { index, sources } = c.get("data");
  const mixlists = mode === "mixlist" ? effectiveMixlists(index, await readDecisions(c)) : undefined;
  const mix = pickMix(index, mode, { ...q, name: c.req.param("name"), mixlists, sources, shuffle: shuffleParam(q.shuffle, false) });
  if (mix.error) return wantsJson(q) ? json(mix, mix.status) : text(mix.error, mix.status);
  if (mix.videos.length === 0) return text("対象の曲がありません", 404);
  // to=youtube なら watch_videos をそのまま開く。それ以外は YouTube Music の一時リスト（作れなければ選ぶ画面）
  if (q.to === "youtube") {
    const target = youtubeOpen(q, mix.videos);
    if (wantsJson(q)) return json({ ...mix, youtube_url: watchVideosUrl(mix.videos), open_url: target });
    return redirect(target);
  }
  const temp = await tempList(c, mix.videos);
  const music = temp ? musicUrl(temp, q.open) : null;
  const target = music ? (q.app === "intent" ? intentUrl(music) : music) : null;
  if (wantsJson(q)) {
    return json({ ...mix, temporary_list: temp?.list ?? null, music_url: music, youtube_url: watchVideosUrl(mix.videos),
      open_url: target, fallback_url: watchVideosUrl(mix.videos) });
  }
  return target ? redirect(target) : fallbackPage(c, q, mix.videos);
}

/**
 * ids を一時リストで開くレスポンス。既定は YouTube Music（一時リストをまとめて再生リストに保存できるのは YouTube Music
 * アプリだけのため）。to=youtube なら watch_videos をそのまま開く。Music の一時リストを作れなかったときは選ぶ画面。
 */
async function openList(c, q, ids, name) {
  // shuffle=1 なら一時リストの曲をランダムな順に並べる（既定はそのままの順）
  if (shuffleParam(q.shuffle, false)) ids = sample(ids, ids.length);
  if (q.to === "youtube") {
    const target = youtubeOpen(q, ids);
    if (wantsJson(q)) return json({ name, videos: ids, temporary_list: null, open_url: target });
    return redirect(target);
  }
  const temp = await tempList(c, ids);
  const target = temp ? (q.app === "intent" ? intentUrl(musicUrl(temp)) : musicUrl(temp)) : null;
  if (wantsJson(q)) return json({ name, videos: ids, temporary_list: temp?.list ?? null, open_url: target });
  return target ? redirect(target) : fallbackPage(c, q, ids);
}

/** GET /suggestions/<n>?p=0&to=youtube n 番目の提案先の未決定の曲を、50曲ずつ一時リストで開く（既定は YouTube Music） */
export async function suggestionsOpenRoute(c) {
  const q = query(c);
  const g = (c.get("data").sug.groups || [])[Number(c.req.param("n"))];
  const page = pageOf(q);
  const decisions = await readDecisions(c);
  const ids = g ? undecided(g, decisions).slice(page * MAX_VIDEOS, (page + 1) * MAX_VIDEOS).map((it) => it.id) : [];
  if (ids.length === 0) return text("提案がありません", 404);
  return openList(c, q, ids, g.name);
}

/**
 * GET /hand/<n>?p=0&to=youtube n 番目の再生リストに手動で追加してほしい曲（「管理しない」にした曲を除く）を、
 * 50曲ずつ一時リストで開く。既定は YouTube Music（アプリで一時リストをまとめて再生リストに保存する）
 */
export async function handOpenRoute(c) {
  const q = query(c);
  const g = (c.get("data").sug.hand || [])[Number(c.req.param("n"))];
  const page = pageOf(q);
  const decisions = await readDecisions(c);
  const ids = g ? handPending(g, decisions).slice(page * MAX_VIDEOS, (page + 1) * MAX_VIDEOS).map((it) => it.id) : [];
  if (ids.length === 0) return text("手動で追加してほしい曲がありません", 404);
  return openList(c, q, ids, g.name);
}

/**
 * GET /cleanup/<n>?p=0&to=music|youtube  整理リスト（n 番目の再生リストから手で消してほしい曲）を、50曲ずつ一時リストで開く。
 * 既定は YouTube（消す作業はアプリの再生リストで行うため、まず曲を確かめる用）。
 */
export async function cleanupOpenRoute(c) {
  const q = query(c);
  const g = (c.get("data").sug.cleanup || [])[Number(c.req.param("n"))];
  const page = pageOf(q);
  const ids = g ? g.items.slice(page * MAX_VIDEOS, (page + 1) * MAX_VIDEOS).map((it) => it.id) : [];
  if (ids.length === 0) return text("整理してほしい曲がありません", 404);
  // 整理リストは消す作業なので、既定は YouTube（to=music で YouTube Music）
  return openList(c, { ...q, to: q.to === "music" ? "music" : "youtube" }, ids, g.name);
}

/**
 * GET /make?v=<動画ID>,<動画ID>,…&to=music|youtube&shuffle=0|1 選んだ曲（管理している曲だけ・50曲まで・選んだ順。
 * shuffle=1 ならランダムな順）の一時リストを開く。
 * app=intent で Android のアプリを指定、format=json で URL だけを返す（画面の「リンクを作る」）。
 */
export async function makeRoute(c) {
  const q = query(c);
  const { managed } = c.get("data");
  const ids = [...new Set(String(q.v || "").split(",").map((s) => s.trim()).filter(Boolean))];
  if (ids.length === 0) return wantsJson(q) ? json({ error: "曲を選んでください" }, 400) : text("曲を選んでください", 400);
  if (ids.length > MAX_VIDEOS) {
    const error = `一度に開けるのは ${MAX_VIDEOS} 曲までです`;
    return wantsJson(q) ? json({ error }, 400) : text(error, 400);
  }
  const unknown = ids.filter((id) => !managed.has(id));
  if (unknown.length) {
    const error = `管理していない曲が含まれています: ${unknown.slice(0, 5).join(", ")}`;
    return wantsJson(q) ? json({ error }, 400) : text(error, 400);
  }
  // shuffle=1 なら選んだ順ではなく、ランダムな順にする
  if (shuffleParam(q.shuffle, false)) ids.splice(0, ids.length, ...sample(ids, ids.length));
  const youtube = watchVideosUrl(ids);   // YouTube は watch_videos をそのまま開く（YouTube 側で一時リストになる）
  if (q.to === "youtube" && !wantsJson(q)) return redirect(youtubeOpen(q, ids));
  // 画面の「リンクを作る」（format=json）は、YouTube Music の一時リストも作って両方を返す
  const temp = await tempList(c, ids);
  const music = temp ? musicUrl(temp, q.open) : null;
  const target = q.to === "youtube" ? youtubeOpen(q, ids) : music ? (q.app === "intent" ? intentUrl(music) : music) : null;
  if (wantsJson(q)) {
    return json({ videos: ids, temporary_list: temp?.list ?? null, music_url: music, youtube_url: youtube, fallback_url: youtube, open_url: target });
  }
  return target ? redirect(target) : fallbackPage(c, q, ids);
}

/** GET /api/catalog 「作成」画面で検索する、管理している曲の一覧 */
export function catalogRoute(c) {
  const { catalog } = c.get("data");
  // 中身はデプロイごとに変わるので、ブラウザには覚えさせない（ログインした人だけのデータなので private）
  return new Response(JSON.stringify(catalog), {
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "private, no-cache" },
  });
}

// ---- API -------------------------------------------------------------------------------

/** POST /api/decide {target, video, action} 画面のボタンから（action: add / misc / reject / none） */
export async function decideRoute(c) {
  const log = c.get("decisions");
  if (!log) return json({ error: "決定の保存先（D1）が使えません" }, 503);
  const { sug, sugIndex, handIndex } = c.get("data");
  // ほかのサイトから送らせない（同じオリジンの画面からの JSON だけを受け付ける）
  if (c.req.header("Origin") !== new URL(c.req.url).origin) return json({ error: "送信元が違います" }, 403);
  if (!String(c.req.header("Content-Type") || "").startsWith("application/json")) {
    return json({ error: "JSON で送ってください" }, 415);
  }
  const body = await c.req.json().catch(() => null);
  const { target, video, action, dest } = body || {};
  if (!ACTIONS.includes(action)) return json({ error: "action は add / misc / other / skip / reject / none のどれかです" }, 400);
  if (action === "misc" && !(sug.misc && sug.misc.id)) return json({ error: "「その他の曲」の再生リストがありません" }, 400);
  // 「別の再生リストに追加」：追加先は、同期が書き出した管理対象の再生リスト（destinations）のどれか。提案先そのものは選べない
  const destPl = action === "other" ? (sug.destinations || []).find((d) => d.id === dest && d.id !== target) : null;
  if (action === "other" && !destPl) return json({ error: "追加先の再生リストが正しくありません" }, 400);
  // 今の提案に含まれている曲と提案先だけを受け付ける。「管理しない」（skip）と、それの取り消し（none）は、
  // 手動で追加してほしい曲にも使える。今どこかの再生リストに入っている提案の曲は「管理しない」にできない
  const sg = sugIndex.get(String(target || ""));
  const hg = handIndex.get(String(target || ""));
  const fromSug = sg?.items.get(String(video || ""));
  const fromHand = ["skip", "none"].includes(action) ? hg?.items.get(String(video || "")) : undefined;
  if (action === "skip" && fromSug && (fromSug.in || []).length && !fromHand) {
    return json({ error: "今入っている再生リストがある曲は「管理しない」にできません（却下を選んでください）" }, 400);
  }
  const it = action === "skip" && fromSug && (fromSug.in || []).length ? fromHand : fromSug || fromHand;
  const g = fromSug && it === fromSug ? sg : hg;
  if (!it) return json({ error: "この曲は今の提案にありません（ページを読み込み直してください）" }, 404);
  const r = await log.decide(target, video, action, {
    target_name: g.group.name, title: it.title ?? null, channel: it.channel ?? null, by: c.get("email") || null,
    ...(destPl ? { dest: destPl.id, dest_name: destPl.name } : {}),
  });
  if (!r.ok) return json({ error: r.error, record: r.record ?? null, label: stateLabel(r.record) }, r.status);
  return json({ record: r.record, label: stateLabel(r.record) });
}

/** GET /api/sync/decisions 毎日の同期が決定を読む（同期用のサービストークンだけ。middleware で確認） */
export async function syncDecisionsRoute(c) {
  const log = c.get("decisions");
  if (!log) return json({ error: "決定の保存先（D1）が使えません" }, 503);
  return json({ version: 1, decisions: await log.list() });
}

/**
 * POST /api/review/channel {channel, action: watch|keep|none, tier, entry}
 * 要確認のチャンネル（ignore_channels に自動で入れたもの）を、監視対象にする（3分類の項目へ）か、確認済みにする。
 * 次の同期が config.yaml に反映する。
 */
export async function reviewChannelRoute(c) {
  const log = c.get("decisions");
  if (!log) return json({ error: "決定の保存先（D1）が使えません" }, 503);
  if (c.req.header("Origin") !== new URL(c.req.url).origin) return json({ error: "送信元が違います" }, 403);
  if (!String(c.req.header("Content-Type") || "").startsWith("application/json")) {
    return json({ error: "JSON で送ってください" }, 415);
  }
  const body = (await c.req.json().catch(() => null)) || {};
  const { review } = c.get("data");
  // 今の要確認の一覧にあるチャンネルだけを受け付ける
  const item = (review.items || []).find((it) => it.kind === "channel" && it.id === body.channel);
  if (!item) return json({ error: "このチャンネルは今の要確認の一覧にありません（ページを読み込み直してください）" }, 404);
  const r = await log.decideChannel(item.id, body.action, {
    name: item.name || null, tier: body.tier, entry: body.entry, by: c.get("email") || null,
  });
  if (!r.ok) return json({ error: r.error, record: r.record ?? null }, r.status);
  return json({ record: r.record, label: stateLabel(r.record) });
}

/** POST /api/review/playlist 要確認の管理外の再生リスト：{playlist, action: keep|song|none, song}（次の同期で config.yaml へ） */
export async function reviewPlaylistRoute(c) {
  const log = c.get("decisions");
  if (!log) return json({ error: "決定の保存先（D1）が使えません" }, 503);
  if (c.req.header("Origin") !== new URL(c.req.url).origin) return json({ error: "送信元が違います" }, 403);
  if (!String(c.req.header("Content-Type") || "").startsWith("application/json")) {
    return json({ error: "JSON で送ってください" }, 415);
  }
  const body = (await c.req.json().catch(() => null)) || {};
  const { review } = c.get("data");
  const item = (review.items || []).find((it) => it.kind === "playlist" && it.id === body.playlist);
  if (!item) return json({ error: "この再生リストは今の要確認の一覧にありません（ページを読み込み直してください）" }, 404);
  const r = await log.decidePlaylist(item.id, body.action, { name: item.name || null, song: body.song, by: c.get("email") || null });
  if (!r.ok) return json({ error: r.error, record: r.record ?? null }, r.status);
  return json({ record: r.record, label: stateLabel(r.record) });
}

/** GET /api/mixlists オリジナルミックスリスト（保存してまだ同期していないものも含む。ID だけの定義と pending） */
export async function mixlistsRoute(c) {
  return json({ mixlists: effectiveMixlists(c.get("data").index, await readDecisions(c)) });
}

/**
 * 同期に渡す定義（config.yaml にそのまま書ける形）。再生リストは ID（名前は同期が config.yaml から付ける）、
 * チャンネルは {id, name}、楽曲・必須楽曲は {id, title}。
 */
export function destDefinition(def, data) {
  const meta = data.index.videos || {};
  const chName = new Map((data.catalog.channelIds || []).map((id, k) => [id, data.catalog.channels[k] || ""]));
  const song = (id) => ({ id, title: meta[id]?.t || id });
  const out = { count: def.count };
  if (def.playlists) out.playlists = { ...def.playlists };
  if (def.channels) out.channels = { ...def.channels, items: def.channels.items.map((id) => ({ id, name: chName.get(id) || id })) };
  if (def.songs) out.songs = def.songs.map(song);
  if (def.required) out.required = { ...def.required, items: def.required.items.map(song) };
  return out;
}

/**
 * POST /api/mixlist オリジナルミックスリストを保存・削除・名前の変更・並べ替えする（次の同期で config.yaml の mixlists へ）
 *   {action: "save", name, definition} / {action: "delete", name} / {action: "rename", name, to} / {action: "order", names}
 */
export async function mixlistRoute(c) {
  const log = c.get("decisions");
  if (!log) return json({ error: "決定の保存先（D1）が使えません" }, 503);
  if (c.req.header("Origin") !== new URL(c.req.url).origin) return json({ error: "送信元が違います" }, 403);
  if (!String(c.req.header("Content-Type") || "").startsWith("application/json")) {
    return json({ error: "JSON で送ってください" }, 415);
  }
  const body = (await c.req.json().catch(() => null)) || {};
  const data = c.get("data");
  const by = c.get("email") || null;
  const now = effectiveMixlists(data.index, await readDecisions(c));
  if (body.action === "order") {
    const names = Array.isArray(body.names) ? body.names.map(String) : [];
    if (names.length !== now.length || names.some((n) => !now.some((m) => m.name === n))) {
      return json({ error: "オリジナルミックスリストの一覧が変わりました（ページを読み込み直してください）" }, 409);
    }
    const r = await log.decideMixlistOrder(names, { by });
    if (!r.ok) return json({ error: r.error }, r.status);
    return json({ record: r.record, label: stateLabel(r.record) });
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (body.action === "rename") {
    const cur = now.find((m) => m.name === name);
    const to = String(body.to || "").trim();
    if (!cur) return json({ error: "このオリジナルミックスリストはありません（ページを読み込み直してください）" }, 404);
    if (now.some((m) => m.name === to)) return json({ error: "同じ名前のオリジナルミックスリストがあります" }, 409);
    // config.yaml にまだない（保存してまだ同期していない）ものは、新しい名前で保存し直して古い名前を消す
    // （同じ名前の記録は1つだけなので、名前の変更の記録で上書きすると、保存が消えてしまうため）
    const synced = (data.index.mixlists || []).some((m) => m.name === name) || (data.index.combos || []).some((m) => m.name === name);
    if (!synced) {
      const saved = await log.decideMixlist(to, "save", destDefinition(cur, data), { by });
      if (!saved.ok) return json({ error: saved.error }, saved.status);
      await log.decideMixlist(name, "delete", null, { by });
      return json({ record: saved.record, label: stateLabel(saved.record) });
    }
    const r = await log.decideMixlist(name, "rename", null, { by, to });
    if (!r.ok) return json({ error: r.error }, r.status);
    return json({ record: r.record, label: stateLabel(r.record) });
  }
  if (body.action === "delete") {
    if (!now.some((m) => m.name === name)) return json({ error: "このオリジナルミックスリストはありません（ページを読み込み直してください）" }, 404);
    const r = await log.decideMixlist(name, "delete", null, { by });
    if (!r.ok) return json({ error: r.error }, r.status);
    return json({ record: r.record, label: stateLabel(r.record) });
  }
  if (body.action !== "save") return json({ error: "action は save / delete / rename / order のどれかです" }, 400);
  const known = {
    playlists: new Set((data.index.playlists || []).map((p) => p.id)), channels: new Set(data.catalog.channelIds || []), videos: data.managed,
  };
  const { definition, error } = normalizeMixlist(body.definition, known);
  if (error) return json({ error }, 400);
  const r = await log.decideMixlist(name, "save", destDefinition(definition, data), { by });
  if (!r.ok) return json({ error: r.error }, r.status);
  return json({ record: r.record, label: stateLabel(r.record), definition });
}

/** POST /api/promotion 昇格を承認・却下する {name, action: approve|reject|none}（却下は次の同期で songs から外し、promotion.ignore に足す） */
export async function promotionRoute(c) {
  const log = c.get("decisions");
  if (!log) return json({ error: "決定の保存先（D1）が使えません" }, 503);
  if (c.req.header("Origin") !== new URL(c.req.url).origin) return json({ error: "送信元が違います" }, 403);
  if (!String(c.req.header("Content-Type") || "").startsWith("application/json")) {
    return json({ error: "JSON で送ってください" }, 415);
  }
  const body = (await c.req.json().catch(() => null)) || {};
  const p = (c.get("data").sug.promotions || []).find((x) => x.name === body.name);
  if (!p) return json({ error: "この曲は今の昇格の一覧にありません（ページを読み込み直してください）" }, 404);
  const r = await log.decidePromotion(p.name, body.action, { playlist: p.playlist_id || null, by: c.get("email") || null });
  if (!r.ok) return json({ error: r.error, record: r.record ?? null }, r.status);
  return json({ record: r.record, label: stateLabel(r.record) });
}

/** POST /api/review/skip 要確認の「管理しない曲」（記録から外した曲）を確認済みにする {video, action: ok|none} */
export async function reviewSkipRoute(c) {
  const log = c.get("decisions");
  if (!log) return json({ error: "決定の保存先（D1）が使えません" }, 503);
  if (c.req.header("Origin") !== new URL(c.req.url).origin) return json({ error: "送信元が違います" }, 403);
  if (!String(c.req.header("Content-Type") || "").startsWith("application/json")) {
    return json({ error: "JSON で送ってください" }, 415);
  }
  const body = (await c.req.json().catch(() => null)) || {};
  const { review } = c.get("data");
  // 今の要確認の一覧にある、記録から外した曲だけを受け付ける（両方に入っている曲は、どちらかから消せば一覧から消える）
  const item = (review.items || []).find((it) => it.kind === "skip" && it.state === "released" && it.id === body.video);
  if (!item) return json({ error: "この曲は今の要確認の一覧にありません（ページを読み込み直してください）" }, 404);
  const r = await log.decideSkipReview(item.id, body.action, { title: item.name || null, by: c.get("email") || null });
  if (!r.ok) return json({ error: r.error, record: r.record ?? null }, r.status);
  return json({ record: r.record, label: stateLabel(r.record) });
}

/** POST /api/sync/ack 毎日の同期が反映結果を返す {results: [...]} */
export async function syncAckRoute(c) {
  const log = c.get("decisions");
  if (!log) return json({ error: "決定の保存先（D1）が使えません" }, 503);
  const body = await c.req.json().catch(() => null);
  if (!body || !Array.isArray(body.results)) return json({ error: "results がありません" }, 400);
  return json({ acknowledged: await log.ack(body.results) });
}
