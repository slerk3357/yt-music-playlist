import assert from "node:assert/strict";
import test from "node:test";
import {
  clampCount, intentUrl, musicUrl, parseWatchRedirect, pickMix, safeEqual, sample, watchVideosUrl,
} from "../../src/mix.js";
import { PAGE_TABLE, ROUTE_TABLE, createHandler } from "./harness.js";

// 決まった順に値を返す乱数
function seq(...values) {
  let i = 0;
  return () => values[i++ % values.length];
}

const INDEX_DATA = {
  version: 1,
  generated_at: "2026-11-24T04:00:00+09:00",
  playlists: [
    { id: "PL1", name: "Aチャンネル", kind: "channel", videos: ["a1", "a2", "x"] },
    { id: "PL2", name: "その他A", kind: "other", videos: ["x", "o1"] },
    { id: "PL3", name: "特別", kind: "special", videos: ["s1"] },
    { id: "PL4", name: "曲", kind: "song", videos: ["c1", "c2"] },
    { id: "PL5", name: "空", kind: "song", videos: [] },
  ],
  top_favorites: [{ name: "A", playlists: ["PL1", "PL2", "PL3"] }],
};

test("sample は重複なく n 個を選ぶ", () => {
  const out = sample(["a", "b", "c", "d"], 3, seq(0.9, 0.1, 0.5));
  assert.equal(out.length, 3);
  assert.equal(new Set(out).size, 3);
  assert.deepEqual(sample(["a"], 5), ["a"]);
});

test("clampCount は 1〜50 に丸める", () => {
  assert.equal(clampCount("0"), 1);
  assert.equal(clampCount("999"), 50);
  assert.equal(clampCount(undefined), 50);
  assert.equal(clampCount("12"), 12);
});

test("完全ランダムは全再生リストの動画を重複なく対象にする", () => {
  const m = pickMix(INDEX_DATA, "random", { n: "50" });
  assert.deepEqual(new Set(m.videos), new Set(["a1", "a2", "x", "o1", "s1", "c1", "c2"]));
  assert.equal(m.videos.length, 7);
});

test("ランダム再生リストは選んだ k 個の再生リストの動画だけ", () => {
  const m = pickMix(INDEX_DATA, "playlists", { k: "1", n: "50" }, seq(0.99));
  assert.equal(m.playlists.length, 1);
  const chosen = INDEX_DATA.playlists.find((p) => p.name === m.playlists[0]);
  assert.deepEqual(new Set(m.videos), new Set(chosen.videos));
  assert.ok(!m.playlists.includes("空"));            // 空の再生リストは選ばない
});

test("特にお気に入りのミックスは ○○チャンネル＋その他＋特別 の和集合", () => {
  const m = pickMix(INDEX_DATA, "top", { name: "A" });
  assert.deepEqual(new Set(m.videos), new Set(["a1", "a2", "x", "o1", "s1"]));
  assert.deepEqual(pickMix(INDEX_DATA, "top", { name: "0" }).title, "A ミックス");   // 番号でも指定できる
  assert.equal(pickMix(INDEX_DATA, "top", { name: "Z" }).status, 404);
  assert.equal(pickMix(INDEX_DATA, "unknown").status, 404);
});

test("URL の組み立てと解析", () => {
  assert.equal(watchVideosUrl(["a", "b"]), "https://www.youtube.com/watch_videos?video_ids=a,b");
  assert.equal(watchVideosUrl(Array.from({ length: 60 }, (_, i) => `v${i}`)).split(",").length, 50);
  const t = parseWatchRedirect("https://www.youtube.com/watch?v=a1&list=TLGGabc");
  assert.deepEqual(t, { v: "a1", list: "TLGGabc" });
  assert.equal(parseWatchRedirect("/watch?v=a1&list=TLGGabc").list, "TLGGabc");
  assert.equal(parseWatchRedirect("https://consent.youtube.com/m?continue=x"), null);
  assert.equal(musicUrl(t), "https://music.youtube.com/watch?v=a1&list=TLGGabc");
  assert.equal(musicUrl(t, "list"), "https://music.youtube.com/playlist?list=TLGGabc");
  assert.equal(intentUrl(musicUrl(t)),
    "intent://music.youtube.com/watch?v=a1&list=TLGGabc#Intent;scheme=https;package=com.google.android.apps.youtube.music;"
    + "S.browser_fallback_url=https%3A%2F%2Fmusic.youtube.com%2Fwatch%3Fv%3Da1%26list%3DTLGGabc;end");
  assert.ok(safeEqual("abc", "abc") && !safeEqual("abc", "abd") && !safeEqual("abc", "ab"));
});

// ---- Worker 全体（fetch を差し替えて確認。索引は組み込み済みのものを渡す） ----
const worker = createHandler(INDEX_DATA);

function setupWorld({ location = "https://www.youtube.com/watch?v=a1&list=TLGGxyz" } = {}) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).startsWith("https://www.youtube.com/watch_videos")) {
      assert.equal(init.redirect, "manual");
      return new Response(null, { status: 303, headers: location ? { location } : {} });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  return calls;
}

const ENV = { ALLOWED_EMAILS: "me@gmail.com" };
// Cloudflare Access で認証されたときに渡される ctx
const CTX = { access: { aud: "aud", getIdentity: async () => ({ email: "Me@gmail.com" }) } };

test("Cloudflare Access で認証されていなければ 403", async () => {
  setupWorld();
  const res = await worker.fetch(new Request("https://mix.example/random"), ENV, {});
  assert.equal(res.status, 403);
});

test("許可していないメールアドレスなら 403", async () => {
  setupWorld();
  const other = { access: { getIdentity: async () => ({ email: "someone@example.com" }) } };
  assert.equal((await worker.fetch(new Request("https://mix.example/random"), ENV, other)).status, 403);
  const broken = { access: { getIdentity: async () => { throw new Error("x"); } } };
  assert.equal((await worker.fetch(new Request("https://mix.example/random"), ENV, broken)).status, 403);
});

test("URL の先頭に合言葉は使わない（ACCESS_KEY は無視する）", async () => {
  setupWorld();
  const env = { ...ENV, ACCESS_KEY: "secret-key" };
  assert.equal((await worker.fetch(new Request("https://mix.example/random"), env, CTX)).status, 302);
  assert.equal((await worker.fetch(new Request("https://mix.example/secret-key/random"), env, CTX)).status, 404);
});

test("ミックスは YouTube Music の一時リストへ 302", async () => {
  setupWorld();
  const res = await worker.fetch(new Request("https://mix.example/top/A?n=5"), ENV, CTX);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "https://music.youtube.com/watch?v=a1&list=TLGGxyz");
  const intent = await worker.fetch(new Request("https://mix.example/random?app=intent"), ENV, CTX);
  assert.match(intent.headers.get("location"), /^intent:\/\/music\.youtube\.com\/watch\?v=a1&list=TLGGxyz#Intent;/);
});

test("format=json は選曲結果を返す", async () => {
  setupWorld();
  const res = await worker.fetch(new Request("https://mix.example/playlists?k=2&n=3&format=json"), ENV, CTX);
  const body = await res.json();
  assert.equal(body.playlists.length, 2);
  assert.ok(body.videos.length <= 3);
  assert.equal(body.temporary_list, "TLGGxyz");
});

test("一時リストを作れなければ、YouTube へは送らず開き方を選ぶ画面（もう一度試す・YouTube Music で1曲目・YouTube）", async () => {
  const calls = setupWorld({ location: "https://consent.youtube.com/m" });
  const res = await worker.fetch(new Request("https://mix.example/random?n=2"), ENV, CTX);
  assert.equal(res.status, 502);
  assert.equal(res.headers.get("location"), null);
  const html = await res.text();
  assert.match(html, /もう一度試す/);
  assert.match(html, /https:\/\/music\.youtube\.com\/watch\?v=/);
  assert.match(html, /https:\/\/www\.youtube\.com\/watch_videos\?video_ids=/);
  assert.equal(calls.filter((c) => c.url.includes("watch_videos")).length, 4);   // www と m で、User-Agent を変えて2回ずつ試す
  assert.match(html, /YouTube の応答/);
  assert.match(html, /www\.youtube\.com（android）: \d+ → consent\.youtube\.com\/m/);
  // YouTube Music 用のリンクを作れなかったことを、ブラウザ（localStorage）に残す script
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  const store = new Map([["ytpl-temp-failures", JSON.stringify([{ at: "old", path: "/x", count: 1 }])]]);
  const localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  new Function("localStorage", script)(localStorage);
  const saved = JSON.parse(store.get("ytpl-temp-failures"));
  assert.equal(saved.length, 2);
  assert.deepEqual({ path: saved[0].path, count: saved[0].count }, { path: "/random?n=2", count: 2 });
  assert.ok(saved[0].at);
  // to=youtube なら YouTube Music の選択肢は出さず、記録もしない
  const yt = await (await worker.fetch(new Request("https://mix.example/random?n=2&to=youtube"), ENV, CTX)).text();
  assert.doesNotMatch(yt, /music\.youtube\.com/);
  assert.doesNotMatch(yt, /<script>/);
  // JSON では open_url が null、fallback_url に watch_videos
  const j = await (await worker.fetch(new Request("https://mix.example/random?n=2&format=json"), ENV, CTX)).json();
  assert.equal(j.open_url, null);
  assert.match(j.fallback_url, /watch_videos/);
});

test("一時リスト：リダイレクトでなくページを返したときは、本文から TLGG を探す", async () => {
  const { parseWatchBody } = await import("../../src/app.js");
  assert.deepEqual(parseWatchBody('..."playlistId":"TLGGabcdefghijklmnop"...', "v1"), { v: "v1", list: "TLGGabcdefghijklmnop" });
  assert.deepEqual(parseWatchBody('<link href="https://www.youtube.com/watch?v=x&amp;list=TLGGQWERTYUIOPASDF">', "v1"),
    { v: "v1", list: "TLGGQWERTYUIOPASDF" });
  assert.equal(parseWatchBody("<html></html>", "v1"), null);
});
test("一時リスト：ロボット確認（google.com/sorry）に送られたら、ほかは試さず Apps Script に代わりに作ってもらう", async () => {
  const { resolveTemporaryList, traceSummary } = await import("../../src/app.js");
  const GAS = "https://script.google.com/macros/s/XYZ/exec";
  const calls = [];
  const fake = (gasBody) => async (url) => {
    calls.push(url);
    if (url.startsWith(GAS)) return new Response(JSON.stringify(gasBody), { status: 200 });
    return new Response(null, { status: 302, headers: { location: "https://www.google.com/sorry/index?continue=x" } });
  };
  let trace = [];
  assert.deepEqual(await resolveTemporaryList(["a1", "a2"], fake({ ok: true, v: "a1", list: "TLGGabcdefghijklmn" }), trace, { appsScriptUrl: GAS }),
    { v: "a1", list: "TLGGabcdefghijklmn" });
  assert.equal(calls.length, 2);
  assert.equal(calls[1], `${GAS}?v=a1%2Ca2`);
  assert.deepEqual(trace.map((t) => [t.host, t.ok]), [["www.youtube.com", false], ["Apps Script", true]]);
  // Apps Script でも作れない
  calls.length = 0;
  trace = [];
  assert.equal(await resolveTemporaryList(["a1"], fake({ ok: false, error: "上限です" }), trace, { appsScriptUrl: GAS }), null);
  assert.match(traceSummary(trace)[1], /^Apps Script: 200 上限です/);
  // おかしな応答は使わない
  assert.equal(await resolveTemporaryList(["a1"], fake({ ok: true, list: "PLnotatemplist" }), [], { appsScriptUrl: GAS }), null);
  // Apps Script を設定していなければ、その旨を残す
  trace = [];
  assert.equal(await resolveTemporaryList(["a1"], fake({}), trace), null);
  assert.match(traceSummary(trace)[1], /TEMP_LIST_URL/);
});

test("診断：YouTube Music の一時リストを端末で試すリンク集", async () => {
  setupWorld();
  const res = await worker.fetch(new Request("https://mix.example/diag/music-links"), ENV, CTX);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /https:\/\/music\.youtube\.com\/watch_videos\?video_ids=/);
  assert.match(html, /intent:\/\/www\.youtube\.com\/watch_videos\?video_ids=[^"]*package=com\.google\.android\.apps\.youtube\.music;/);
  assert.match(html, /package=com\.google\.android\.youtube;/);
});

test("一時リスト：www で断られたら m.youtube.com でも試し、試した結果（ID は含めない）を残す", async () => {
  const { resolveTemporaryList, bodyHint, traceSummary } = await import("../../src/app.js");
  const calls = [];
  const fake = async (url) => {
    calls.push(new URL(url).host);
    if (url.startsWith("https://www.")) {
      return new Response("<html>Our systems have detected unusual traffic</html>", { status: 200 });
    }
    return new Response(null, { status: 303, headers: { location: "https://m.youtube.com/watch?v=a1&list=TLGGabcdefghijklmn" } });
  };
  const trace = [];
  assert.deepEqual(await resolveTemporaryList(["a1", "a2"], fake, trace), { v: "a1", list: "TLGGabcdefghijklmn" });
  assert.deepEqual(calls, ["www.youtube.com", "www.youtube.com", "m.youtube.com"]);
  assert.equal(trace[0].body, "ロボット確認（captcha）");
  assert.equal(trace[2].location, "m.youtube.com/watch（list あり）");
  assert.ok(!JSON.stringify(trace).includes("TLGGabc") && !JSON.stringify(trace).includes("a1"));
  assert.match(traceSummary(trace)[0], /www\.youtube\.com（android）: 200 ロボット確認/);
  assert.equal(bodyHint('<form action="https://consent.youtube.com/save">'), "同意画面");
  const failing = [];
  assert.equal(await resolveTemporaryList(["a1"], async () => { throw new Error("boom"); }, failing), null);
  assert.equal(failing.length, 4);
  assert.match(failing[0].error, /boom/);
});


// 画面（pages/）は loader の結果を JSON で受け取って確かめる（harness.js）
const props = async (w, path, env = ENV) => {
  const res = await w.fetch(new Request(`https://mix.example${path}`), env, CTX);
  assert.equal(res.status, 200, path);
  return res.json();
};

test("メニューに各ミックスへのリンクがある", async () => {
  setupWorld();
  const m = await props(worker, "/");
  assert.deepEqual(m.tops, [{ name: "A", href: "/top/A", playlists: 3 }]);
  assert.equal(m.playlists, 5);
});


test("ビルド時の組み込み（embed-data.mjs）：data/mix/ がなければ空のデータ", async () => {
  const { embedData } = await import("../../embed-data.mjs");
  const out = embedData({ quiet: true });
  for (const k of ["index.json", "suggestions.json", "review.json"]) assert.ok(out[k] && out[k].version === 1, k);
});

test("ルートのファイル構成（Void の routes/）", () => {
  const paths = ROUTE_TABLE.map((r) => `${Object.keys(r.module).filter((k) => k === k.toUpperCase()).join(",")} ${r.path}`).sort();
  assert.deepEqual(paths, [
    "GET /cleanup/:n", "GET /hand/:n", "GET /make", "GET /playlists", "GET /random", "GET /suggestions/:n", "GET /top/:name", "GET /combo/:name", "GET /mixlist/:name", "GET /api/catalog",
    "GET /api/mixlists", "GET /api/diag/temp-list", "GET /diag/music-links", "GET /api/sync/decisions", "POST /api/mixlist", "POST /api/decide", "POST /api/promotion", "POST /api/review/channel", "POST /api/review/playlist", "POST /api/review/skip", "POST /api/sync/ack",
  ].sort());
  // 画面は pages/（React）
  assert.deepEqual(PAGE_TABLE.map((p) => p.path).sort(), ["/", "/builder", "/cleanup", "/hand", "/ignored", "/promotions", "/reports", "/reports/:id", "/review", "/suggestions"]);
  for (const p of PAGE_TABLE) assert.equal(typeof p.module.loader, "function", p.path);
});

test("ALLOWED_EMAILS が空なら Access の認証だけで使える", async () => {
  setupWorld();
  const res = await worker.fetch(new Request("https://mix.example/random"), {}, CTX);
  assert.equal(res.status, 302);
});

// ---- 追加の提案 ----
const SUG = {
  version: 1,
  generated_at: "2026-11-25T04:00:00+09:00",
  groups: [
    { name: "その他A", id: "PLother", items: Array.from({ length: 60 }, (_, i) => ({
      id: `s${i}`, title: `曲${i}`, channel: "B", reason: "名前（aliases）だけの一致", in: ["その他の曲"] })) },
    { name: "曲X", id: null, items: [{ id: "x1", title: "曲X / C", channel: "C", reason: "曲名の部分一致", in: [] }] },
  ],
};

test("提案ページに提案先ごとの一覧と開くボタンがある", async () => {
  setupWorld();
  const w = createHandler(INDEX_DATA, SUG);
  const v = await props(w, "/suggestions");
  assert.equal(v.total, 61);
  assert.deepEqual(v.groups.map((g) => [g.name, g.items.length]), [["その他A", 60], ["曲X", 1]]);
  assert.equal(v.canDecide, false);                                  // 保存先がなければボタンは出さない
  assert.ok(v.groups[0].items.every((it) => !it.canDecide));
  assert.deepEqual(v.groups[0].opens.map((o) => [o.from, o.to, o.music, o.youtube]), [
    [1, 50, "/suggestions/0?p=0", "/suggestions/0?p=0&to=youtube"],
    [51, 60, "/suggestions/0?p=1", "/suggestions/0?p=1&to=youtube"]]);   // 60曲 → 50曲ずつ2つ。既定は YouTube Music
  assert.match(v.groups[0].playlistUrl, /list=PLother/);
  assert.equal(v.groups[1].playlistUrl, null);
  assert.deepEqual(v.groups[0].items[0].in, ["その他の曲"]);
  assert.equal((await props(w, "/")).counts.suggestions, 61);
});

test("提案を一時リストで開く（50曲ずつ。既定は YouTube Music）", async () => {
  const calls = setupWorld({ location: "https://www.youtube.com/watch?v=s50&list=TLGGsug" });
  const w = createHandler(INDEX_DATA, SUG);
  const res = await w.fetch(new Request("https://mix.example/suggestions/0?p=1"), ENV, CTX);
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "https://music.youtube.com/watch?v=s50&list=TLGGsug");
  const wv = calls.find((c) => c.url.includes("watch_videos"));
  assert.equal(new URL(wv.url).searchParams.get("video_ids").split(",").length, 10);   // 51〜60曲目
  const yt = await w.fetch(new Request("https://mix.example/suggestions/1?to=youtube"), ENV, CTX);
  assert.match(yt.headers.get("location"), /^https:\/\/www\.youtube\.com\/watch/);
  const music = await w.fetch(new Request("https://mix.example/suggestions/1?app=intent"), ENV, CTX);
  assert.match(music.headers.get("location"), /package=com\.google\.android\.apps\.youtube\.music;/);
  const intent = await w.fetch(new Request("https://mix.example/suggestions/1?to=youtube&app=intent"), ENV, CTX);
  assert.match(intent.headers.get("location"), /package=com\.google\.android\.youtube;S\.browser_fallback_url=https%3A%2F%2Fwww\.youtube\.com%2F[^;]+;end$/);
  assert.equal((await w.fetch(new Request("https://mix.example/suggestions/9"), ENV, CTX)).status, 404);
});

// ---- 追加・却下の決定（Durable Object の代わりに Map を使う） ----
import { DecisionLog, memoryRepo, stateLabel } from "../../src/decisions.js";

function fakeNamespace() {
  const repo = memoryRepo();
  let t = 0;
  const log = new DecisionLog(repo, () => `2026-11-25T00:00:${String(t++).padStart(2, "0")}Z`);
  return { map: repo.map, idFromName: (n) => n, get: () => log };
}

const VID = (n) => `vid${String(n).padStart(8, "0")}`;     // 11文字の動画ID
const SUG2 = {
  version: 1, generated_at: "2026-11-25T04:00:00+09:00",
  groups: [{ name: "その他A", id: "PLother", items: [1, 2, 3].map((n) => ({
    id: VID(n), title: `曲${n}`, channel: "B", reason: "名前（aliases）だけの一致", in: ["その他の曲"] })) }],
};

function post(path, body, headers = {}) {
  return new Request(`https://mix.example${path}`, {
    method: "POST", body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", Origin: "https://mix.example", ...headers },
  });
}

test("提案ページに埋め込み再生と追加・却下のボタンがある", async () => {
  setupWorld();
  const env = { ...ENV, DECISIONS: fakeNamespace() };
  const v = await props(createHandler(INDEX_DATA, SUG2), "/suggestions", env);
  const it = v.groups[0].items[0];
  assert.equal(v.canDecide, true);
  assert.equal(it.id, "vid00000001");
  assert.equal(it.canDecide, true);
  assert.equal(it.canMisc, false);                                   // 「その他の曲」の再生リストがない
  assert.equal(it.action, "");
});

test("追加・却下を送ると保存され、ページと一時リストに反映される", async () => {
  setupWorld();
  const ns = fakeNamespace();
  const env = { ...ENV, DECISIONS: ns };
  const w = createHandler(INDEX_DATA, SUG2);
  let res = await w.fetch(post("/api/decide", { target: "PLother", video: VID(1), action: "add" }), env, CTX);
  assert.equal(res.status, 200);
  const r = await res.json();
  assert.equal(r.record.action, "add");
  assert.equal(r.record.by, "me@gmail.com");
  assert.equal(r.label, "追加予定（次回の同期で反映）");
  res = await w.fetch(post("/api/decide", { target: "PLother", video: VID(2), action: "reject" }), env, CTX);
  assert.equal((await res.json()).label, "却下");

  const v = await props(w, "/suggestions", env);
  const byId = Object.fromEntries(v.groups[0].items.map((x) => [x.id, x]));
  assert.equal(byId[VID(1)].action, "add");
  assert.equal(byId[VID(1)].label, "追加予定（次回の同期で反映）");
  assert.equal(byId[VID(2)].action, "reject");
  assert.equal(v.groups[0].opens[0].to, 1);                          // まとめて開くのは、まだ決めていない1曲だけ
  const j = await (await w.fetch(new Request("https://mix.example/suggestions/0?format=json"), env, CTX)).json();
  assert.deepEqual(j.videos, [VID(3)]);                          // まとめて開くのは、まだ決めていない曲だけ

  // 取り消し
  res = await w.fetch(post("/api/decide", { target: "PLother", video: VID(2), action: "none" }), env, CTX);
  assert.equal((await res.json()).record.action, "none");
});

test("決定の送信は同じ画面からの、今の提案にある曲だけ", async () => {
  setupWorld();
  const env = { ...ENV, DECISIONS: fakeNamespace() };
  const w = createHandler(INDEX_DATA, SUG2);
  const ok = { target: "PLother", video: VID(1), action: "add" };
  assert.equal((await w.fetch(post("/api/decide", ok, { Origin: "https://evil.example" }), env, CTX)).status, 403);
  assert.equal((await w.fetch(post("/api/decide", ok, { "Content-Type": "text/plain" }), env, CTX)).status, 415);
  assert.equal((await w.fetch(post("/api/decide", { ...ok, video: VID(9) }), env, CTX)).status, 404);
  assert.equal((await w.fetch(post("/api/decide", { ...ok, target: "PLelse" }), env, CTX)).status, 404);
  assert.equal((await w.fetch(post("/api/decide", { ...ok, action: "delete" }), env, CTX)).status, 400);
  assert.equal((await w.fetch(post("/api/decide", ok), env, {})).status, 403);          // Access なし
  assert.equal((await w.fetch(post("/api/decide", ok), { ...env, DECISIONS: undefined }, CTX)).status, 503);
});

// GitHub の OIDC トークンの代わり：テスト用の鍵で署名し、公開鍵は JWKS_FETCH で返す
const { publicKey: PUB, privateKey: PRIV } = await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
const JWK = { ...(await crypto.subtle.exportKey("jwk", PUB)), kid: "k1" };
const JWKS_FETCH = async () => new Response(JSON.stringify({ keys: [JWK] }));
let jtiN = 0;
async function oidc(over = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: "https://token.actions.githubusercontent.com", aud: "https://mix.example", exp: now + 300, iat: now, nbf: now,
    repository: "me/playlists", repository_id: "123", ref: "refs/heads/main",
    workflow_ref: "me/playlists/.github/workflows/sync.yml@refs/heads/main", runner_environment: "github-hosted",
    jti: `j${++jtiN}`, ...over,
  };
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const input = `${b64({ alg: "RS256", kid: "k1", typ: "JWT" })}.${b64(claims)}`;
  const sig = Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", PRIV, new TextEncoder().encode(input))).toString("base64url");
  return `${input}.${sig}`;
}

test("同期用 API：Access を通った同期用のサービストークン＋GitHub の OIDC トークンで確かめる", async () => {
  setupWorld();
  const ns = fakeNamespace();
  const env = { ...ENV, DECISIONS: ns, SYNC_CLIENT_ID: "abc.access", ALLOWED_REPOSITORY: "me/playlists", ALLOWED_REPOSITORY_ID: "123", JWKS_FETCH };
  const w = createHandler(INDEX_DATA, SUG2);
  await w.fetch(post("/api/decide", { target: "PLother", video: VID(1), action: "add" }), env, CTX);
  // Access が通したサービストークンのリクエスト（メールアドレスなし、common_name が Client ID）
  const svc = (cn = "abc.access") => ({ access: { getIdentity: async () => ({ common_name: cn }) } });
  const get = (token) => new Request("https://mix.example/api/sync/decisions", {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const status = async (token, e = env, ctx = svc()) => (await w.fetch(get(token), e, ctx)).status;
  // サービストークンの確認
  assert.equal(await status(await oidc(), env, {}), 403);                                    // Access を通っていない
  assert.equal(await status(await oidc(), env, svc("other.access")), 403);                   // 別のサービストークン
  assert.equal(await status(await oidc(), env, CTX), 403);                                   // ログインした人
  assert.equal(await status(await oidc(), { ...env, SYNC_CLIENT_ID: "" }), 403);             // 設定なし
  // OIDC の確認（サービストークンだけでは使えない）
  assert.equal(await status(null), 403);                                                     // OIDC トークンなし
  assert.equal(await status(await oidc({ repository: "evil/playlists" })), 403);              // 別のリポジトリ
  assert.equal(await status(await oidc({ repository_id: "999" })), 403);                      // 作り直された同名のリポジトリ
  assert.equal(await status(await oidc({ ref: "refs/heads/dev" })), 403);                     // main 以外
  assert.equal(await status(await oidc({ workflow_ref: "me/playlists/.github/workflows/tools.yml@refs/heads/main" })), 403);
  assert.equal(await status(await oidc({ runner_environment: "self-hosted" })), 403);
  assert.equal(await status(await oidc({ aud: "https://other.example" })), 403);              // 別の宛先
  assert.equal(await status(await oidc({ exp: Math.floor(Date.now() / 1000) - 600 })), 403); // 期限切れ
  assert.equal(await status(await oidc(), { ...env, ALLOWED_REPOSITORY_ID: "" }), 403);       // 設定なし
  const forged = (await oidc()).replace(/\.[^.]+$/, ".AAAA");
  assert.equal(await status(forged), 403);                                                   // 署名が違う
  const once = await oidc();
  assert.equal(await status(once), 200);
  assert.equal(await status(once), 403);                                                     // 使い回し
  // サービストークン（＋OIDC）では、画面や /api/decide は使えない
  const bearer = { Authorization: `Bearer ${await oidc()}` };
  assert.equal((await w.fetch(new Request("https://mix.example/suggestions", { headers: bearer }), env, svc())).status, 403);
  assert.equal((await w.fetch(post("/api/decide", { target: "PLother", video: VID(2), action: "add" }, bearer), env, svc())).status, 403);
  const { decisions } = await (await w.fetch(get(await oidc()), env, svc())).json();
  assert.equal(decisions.length, 1);
  const d = decisions[0];
  assert.equal(d.target_name, "その他A");

  const ack = async (results) => new Request("https://mix.example/api/sync/ack", {
    method: "POST",
    headers: { Authorization: `Bearer ${await oidc()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ results }),
  });
  // 古い decided_at の結果は無視する
  let r = await (await w.fetch(await ack([{ ...d, decided_at: "old", result: "added" }]), env, svc())).json();
  assert.equal(r.acknowledged, 0);
  r = await (await w.fetch(await ack([{ target: d.target, video: d.video, decided_at: d.decided_at, result: "added" }]), env, svc())).json();
  assert.equal(r.acknowledged, 1);
  const v = await props(w, "/suggestions", env);
  assert.equal(v.groups[0].items.find((x) => x.id === VID(1)).label, "追加済み");
  // 反映済みの追加は取り消せない（このシステムは曲を消さない）
  const res = await w.fetch(post("/api/decide", { target: "PLother", video: VID(1), action: "none" }), env, CTX);
  assert.equal(res.status, 409);
});

test("stateLabel", () => {
  assert.equal(stateLabel(null), "");
  assert.equal(stateLabel({ action: "add", applied_at: "x", result: "failed", error: "videoNotFound" }),
    "追加できませんでした（videoNotFound）");
});

test("「その他の曲に追加」のボタンと決定", async () => {
  setupWorld();
  const env = { ...ENV, DECISIONS: fakeNamespace() };
  const sug = { ...SUG2, misc: { id: "PLmiscX", name: "その他の曲" },
    groups: [{ ...SUG2.groups[0], items: [
      { ...SUG2.groups[0].items[0], in: ["夜の曲"] },
      { ...SUG2.groups[0].items[1], in: ["その他の曲"] } ] }] };   // すでに「その他の曲」にある曲にはボタンを出さない
  const w = createHandler(INDEX_DATA, sug);
  const v = await props(w, "/suggestions", env);
  assert.deepEqual(v.misc, { id: "PLmiscX", name: "その他の曲" });
  assert.deepEqual(v.groups[0].items.map((x) => x.canMisc), [true, false]);
  const res = await w.fetch(post("/api/decide", { target: "PLother", video: VID(1), action: "misc" }), env, CTX);
  assert.equal(res.status, 200);
  const r = await res.json();
  assert.equal(r.record.action, "misc");
  assert.equal(r.label, "「その他の曲」に追加予定（次回の同期で反映）");
  // その他の曲の再生リストがないときは受け付けない
  const w2 = createHandler(INDEX_DATA, SUG2);
  assert.equal((await w2.fetch(post("/api/decide", { target: "PLother", video: VID(2), action: "misc" }), env, CTX)).status, 400);
  assert.ok((await props(w2, "/suggestions", env)).groups[0].items.every((x) => !x.canMisc));
});

test("stateLabel：その他の曲に追加", () => {
  assert.equal(stateLabel({ action: "misc", applied_at: "x", result: "added" }), "「その他の曲」に追加済み");
});

test("手動で追加してほしい曲：メニューのお知らせ・手順・YouTube Music で開く", async () => {
  setupWorld();
  const ids = Array.from({ length: 51 }, (_, i) => VID(100 + i));
  const sug = { ...SUG2, hand: [{ name: "未仕分け", id: "PLunsortedX", items: ids.map((id) => ({ id, title: `曲${id}`, channel: "B" })) }] };
  const w = createHandler(INDEX_DATA, sug);
  assert.equal((await props(w, "/")).counts.hand, 51);
  const h = await props(w, "/hand");
  assert.equal(h.total, 51);
  assert.deepEqual(h.groups[0].opens.map((o) => [o.from, o.to, o.music, o.youtube]), [
    [1, 50, "/hand/0?p=0", "/hand/0?p=0&to=youtube"], [51, 51, "/hand/0?p=1", "/hand/0?p=1&to=youtube"]]);
  assert.match(h.groups[0].playlistUrl, /list=PLunsortedX/);
  const j = await (await w.fetch(new Request("https://mix.example/hand/0?p=1&format=json"), ENV, CTX)).json();
  assert.deepEqual(j.videos, [VID(150)]);
  assert.match(j.open_url, /^https:\/\/music\.youtube\.com\//);
  const a = await (await w.fetch(new Request("https://mix.example/hand/0?app=intent&format=json"), ENV, CTX)).json();
  assert.match(a.open_url, /^intent:\/\/.*package=com\.google\.android\.apps\.youtube\.music;/);
  const y = await (await w.fetch(new Request("https://mix.example/hand/0?to=youtube&format=json"), ENV, CTX)).json();
  assert.match(y.open_url, /^https:\/\/www\.youtube\.com\//);
  assert.equal((await w.fetch(new Request("https://mix.example/hand/5"), ENV, CTX)).status, 404);
  // ないときはお知らせを出さない
  assert.equal((await props(createHandler(INDEX_DATA, SUG2), "/")).counts.hand, 0);
});

test("要確認：メニューのお知らせと一覧（チャンネル・再生リスト）", async () => {
  setupWorld();
  const review = { version: 1, generated_at: "2026-11-27T04:17:00+09:00", items: [
    { kind: "channel", section: "ignore_channels", id: "UCxxxxxxxxxxxxxxxxxxxxxx", name: "新しい人", note: "2026-11-27 自動追加：「その他の曲」の「曲」" },
    { kind: "playlist", section: "ignore_playlists", id: "PLyyyy", name: "作業用 <BGM>", note: "2026-11-27 自動追加" }] };
  const w = createHandler(INDEX_DATA, SUG2, review);
  assert.equal((await props(w, "/")).counts.review, 2);
  const r = await props(w, "/review");
  assert.deepEqual(r.sections.map((x) => [x.kind, x.items.length]), [["channel", 1], ["playlist", 1]]);
  assert.equal(r.sections[0].items[0].url, "https://www.youtube.com/channel/UCxxxxxxxxxxxxxxxxxxxxxx");
  assert.equal(r.sections[1].items[0].name, "作業用 <BGM>");          // エスケープは React が行う
  assert.match(r.sections[0].todo, /「# 要確認…」のコメントを消します/);
  assert.deepEqual((await props(createHandler(INDEX_DATA, SUG2), "/review")).sections, []);
});

// ---- 一時リストを作る ----
test("曲の一覧（/api/catalog）：管理している曲を重複なく、曲名・チャンネル・再生リストつきで", async () => {
  setupWorld();
  const index = { ...INDEX_DATA, videos: { a1: { t: "曲A1", c: "A" }, x: { t: "曲X", c: "A" }, o1: { t: "曲O", c: "B" } } };
  const res = await createHandler(index).fetch(new Request("https://mix.example/api/catalog"), ENV, CTX);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Cache-Control"), /private/);
  const c = await res.json();
  assert.deepEqual(c.playlists.map((p) => p.name), ["Aチャンネル", "その他A", "特別", "曲"]);   // 空の再生リストは除く
  assert.equal(c.videos.length, 7);
  const x = c.videos.find((v) => v.id === "x");
  assert.deepEqual(x.p, [0, 1]);                                          // 2つの再生リストに入っている
  assert.equal(c.channels[x.c], "A");
  assert.equal(c.videos.find((v) => v.id === "s1").t, "s1");             // 曲名がなければ動画ID
  assert.deepEqual(x.a, ["", ""]);                                         // 入れた日が分からない（前の版のデータ）
  // ログインしていなければ読めない
  assert.equal((await createHandler(index).fetch(new Request("https://mix.example/api/catalog"), ENV, {})).status, 403);
});

test("選んだ曲の一時リスト（/make）：管理している曲だけ・50曲まで・選んだ順", async () => {
  const seen = [];
  globalThis.fetch = async (url) => {
    seen.push(new URL(url).searchParams.get("video_ids"));
    return new Response(null, { status: 303, headers: { location: "https://www.youtube.com/watch?v=c1&list=TLGGabc" } });
  };
  const w = createHandler(INDEX_DATA);
  const get = async (qs) => w.fetch(new Request(`https://mix.example/make?${qs}`), ENV, CTX);
  let res = await get("v=c1,a1,c1");
  assert.equal(res.status, 302);
  assert.match(res.headers.get("Location"), /^https:\/\/music\.youtube\.com\/.*list=TLGGabc/);
  assert.equal(seen.at(-1), "c1,a1");                                     // 重複を除き、選んだ順
  res = await get("v=c1&to=youtube");
  assert.match(res.headers.get("Location"), /^https:\/\/www\.youtube\.com\//);
  const j = await (await get("v=c1,a1&format=json")).json();
  assert.match(j.music_url, /music\.youtube\.com/);
  assert.match(j.youtube_url, /www\.youtube\.com/);
  assert.equal((await get("v=c1,zz")).status, 400);                       // 管理していない曲
  assert.equal((await get("v=")).status, 400);
  const many = Array.from({ length: 51 }, (_, i) => `m${i}`).join(",");
  assert.equal((await get(`v=${many}`)).status, 400);
  assert.equal((await w.fetch(new Request("https://mix.example/make?v=c1"), ENV, {})).status, 403);
});

test("一時リストを作る画面の検索：語の AND・再生リスト・チャンネルで絞り込み、上限までまとめて追加", async () => {
  const { addAll, search, shuffle, MAX_SELECTED } = await import("../../src/builder.ts");
  const catalog = {
    generatedAt: null,
    playlists: [{ name: "夜の曲", kind: "song", count: 2 }, { name: "Aチャンネル", kind: "channel", count: 2 }],
    channels: ["歌い手Ａ", "B"],
    videos: [
      { id: "v1", t: "星の歌 / 歌い手A", c: 0, p: [1] },
      { id: "v2", t: "Hoshi no Uta (cover)", c: 1, p: [0] },
      { id: "v3", t: "夜の歌 / 歌い手A", c: 0, p: [0, 1] },
    ],
  };
  const f = (o) => search(catalog, { q: "", playlists: [], channels: [], ...o });
  assert.deepEqual(f({}), [0, 1, 2]);
  assert.deepEqual(f({ q: "歌い手a" }), [0, 2]);                          // 全角・大文字の違いは問わない
  assert.deepEqual(f({ q: "HOSHI uta" }), [1]);                           // すべての語を含む
  assert.deepEqual(f({ q: "夜の曲" }), [1, 2]);                           // 再生リスト名でも
  assert.deepEqual(f({ playlists: [0] }), [1, 2]);
  assert.deepEqual(f({ playlists: [1], channels: [0], q: "夜" }), [2]);
  assert.deepEqual(f({ channels: [0, 1] }), [0, 1, 2]);                 // 複数選べば、どれかに当てはまる曲
  assert.deepEqual(f({ playlists: [0, 1], channels: [1] }), [1]);
  const { next, skipped } = addAll(Array.from({ length: MAX_SELECTED - 1 }, (_, i) => `s${i}`), ["s0", "n1", "n2"]);
  assert.equal(next.length, MAX_SELECTED);
  assert.equal(next.at(-1), "n1");
  assert.equal(skipped, 1);
  assert.deepEqual(shuffle([1, 2, 3], () => 0).sort(), [1, 2, 3]);
});

// ---- Access の JWT（静的ファイルを持つ Worker では ctx.access が渡らないため、ヘッダーの JWT を確かめる） ----
async function accessJwt(over = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: "https://team.cloudflareaccess.com", aud: ["aud-tag"], exp: now + 300, iat: now, ...over };
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const input = `${b64({ alg: "RS256", kid: "k1" })}.${b64(claims)}`;
  const sig = Buffer.from(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", PRIV, new TextEncoder().encode(input))).toString("base64url");
  return `${input}.${sig}`;
}

test("Access の JWT（Cf-Access-Jwt-Assertion）で、ログインした人とサービストークンを確かめる", async () => {
  setupWorld();
  const certsAsked = [];
  const ACCESS_CERTS_FETCH = async (url) => (certsAsked.push(url), new Response(JSON.stringify({ keys: [JWK] })));
  const env = {
    ...ENV, ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud-tag", ACCESS_CERTS_FETCH,
    DECISIONS: fakeNamespace(), SYNC_CLIENT_ID: "abc.access", ALLOWED_REPOSITORY: "me/playlists", ALLOWED_REPOSITORY_ID: "123", JWKS_FETCH,
  };
  const w = createHandler(INDEX_DATA, SUG2);
  const page = async (jwt, e = env) => (await w.fetch(new Request("https://mix.example/suggestions", {
    headers: jwt ? { "Cf-Access-Jwt-Assertion": jwt } : {} }), e, {})).status;   // ctx.access はない
  assert.equal(await page(await accessJwt({ email: "Me@gmail.com" })), 200);
  assert.equal(certsAsked[0], "https://team.cloudflareaccess.com/cdn-cgi/access/certs");
  assert.equal(await page(await accessJwt({ email: "other@gmail.com" })), 403);                       // ALLOWED_EMAILS にない
  assert.equal(await page(await accessJwt({ email: "me@gmail.com", aud: ["other-app"] })), 403);       // 別のアプリ
  assert.equal(await page(await accessJwt({ email: "me@gmail.com", iss: "https://evil.cloudflareaccess.com" })), 403);
  assert.equal(await page(await accessJwt({ email: "me@gmail.com", exp: Math.floor(Date.now() / 1000) - 600 })), 403);
  assert.equal(await page((await accessJwt({ email: "me@gmail.com" })).replace(/\.[^.]+$/, ".AAAA")), 403);
  assert.equal(await page(null), 403);
  assert.equal(await page(await accessJwt({ common_name: "abc.access" })), 403);                       // サービストークンでは画面は使えない
  // 同期用 API：サービストークンの JWT ＋ OIDC
  const sync = async (jwt) => (await w.fetch(new Request("https://mix.example/api/sync/decisions", {
    headers: { "Cf-Access-Jwt-Assertion": jwt, Authorization: `Bearer ${await oidc()}` } }), env, {})).status;
  assert.equal(await sync(await accessJwt({ common_name: "abc.access" })), 200);
  assert.equal(await sync(await accessJwt({ common_name: "other.access" })), 403);
  assert.equal(await sync(await accessJwt({ email: "me@gmail.com" })), 403);
  // チームのドメインが分からなくても、発行元と AUD で確かめる
  const env2 = { ...env, ACCESS_TEAM_DOMAIN: "" };
  assert.equal(await page(await accessJwt({ email: "me@gmail.com" }), env2), 200);
  assert.equal(await page(await accessJwt({ email: "me@gmail.com", iss: "https://evil.example.com" }), env2), 403);
  assert.equal(await page(await accessJwt({ email: "me@gmail.com", aud: ["other-app"] }), env2), 403);
});

test("別の再生リストに追加：追加先は destinations のどれか（提案先そのものは不可）。記録と表示に追加先が入る", async () => {
  setupWorld();
  const env = { ...ENV, DECISIONS: fakeNamespace() };
  const sug = { ...SUG2, destinations: [{ id: "PLother", name: "その他A" }, { id: "PLnight", name: "夜の曲" }] };
  const w = createHandler(INDEX_DATA, sug);
  const decide = async (body) => w.fetch(post("/api/decide", { target: "PLother", video: VID(1), ...body }), env, CTX);
  assert.equal((await decide({ action: "other" })).status, 400);                         // 追加先なし
  assert.equal((await decide({ action: "other", dest: "PLunknown" })).status, 400);      // 一覧にない
  assert.equal((await decide({ action: "other", dest: "PLother" })).status, 400);        // 提案先そのもの
  const r = await (await decide({ action: "other", dest: "PLnight" })).json();
  assert.equal(r.record.action, "other");
  assert.equal(r.record.dest, "PLnight");
  assert.equal(r.record.dest_name, "夜の曲");
  assert.equal(r.label, "「夜の曲」に追加予定（次回の同期で反映）");
  const v = await props(w, "/suggestions", env);
  assert.deepEqual(v.destinations, sug.destinations);
  assert.equal(v.groups[0].items[0].dest, "PLnight");
  // 別の決定に変えたら追加先は消える
  const r2 = await (await decide({ action: "add" })).json();
  assert.equal(r2.record.dest, null);
});

test("ミックスは YouTube Music（既定）と YouTube（to=youtube）のどちらでも開ける", async () => {
  const calls = setupWorld();
  const open = async (path) => (await worker.fetch(new Request(`https://mix.example${path}`), ENV, CTX)).headers.get("Location");
  for (const path of ["/random", "/playlists?k=2", "/top/A"]) {
    assert.match(await open(path), /^https:\/\/music\.youtube\.com\/.*list=TLGGxyz/, path);
    // YouTube は一時リストの ID を取りに行かず、watch_videos をそのまま開く
    const before = calls.length;
    const yt = await open(`${path}${path.includes("?") ? "&" : "?"}to=youtube`);
    assert.match(yt, /^https:\/\/www\.youtube\.com\/watch_videos\?video_ids=/, path);
    assert.equal(calls.length, before, path);
  }
  assert.match(await open("/random?to=youtube&app=intent"), /^intent:\/\/www\.youtube\.com\/watch_videos.*package=com\.google\.android\.youtube;/);
  const j = await (await worker.fetch(new Request("https://mix.example/random?format=json"), ENV, CTX)).json();
  assert.match(j.youtube_url, /www\.youtube\.com\/watch_videos/);
});

test("要確認：理由になった曲のリンク", async () => {
  setupWorld();
  const review = { version: 1, generated_at: null, items: [
    { kind: "channel", id: "UCxxxxxxxxxxxxxxxxxxxxxx", name: "X", note: "自動追加", video: "vid00000001" },
    { kind: "playlist", id: "PLy", name: "Y", note: "" },
  ] };
  const r = await props(createHandler(INDEX_DATA, SUG2, review), "/review");
  assert.equal(r.sections[0].items[0].videoUrl, "https://youtu.be/vid00000001");
  assert.equal(r.sections[1].items[0].videoUrl, null);
});

test("整理リスト：手で消してほしい曲を、再生リストごとに一覧し、50曲ずつ一時リストで開ける", async () => {
  setupWorld();
  const items = Array.from({ length: 51 }, (_, i) => ({ id: VID(i), title: `曲${i}`, channel: "c", reason: "お気に入りの曲「星」に入っています" }));
  const sug = { ...SUG2, cleanup: [{ name: "その他の曲", id: "PLmiscX", items }] };
  const w = createHandler(INDEX_DATA, sug);
  assert.equal((await props(w, "/")).counts.cleanup, 51);
  const v = await props(w, "/cleanup");
  assert.equal(v.total, 51);
  assert.deepEqual(v.groups[0].opens.map((o) => [o.from, o.to, o.youtube, o.music]), [
    [1, 50, "/cleanup/0?p=0&to=youtube", "/cleanup/0?p=0&to=music"], [51, 51, "/cleanup/0?p=1&to=youtube", "/cleanup/0?p=1&to=music"]]);
  assert.equal(v.groups[0].items[0].reason, "お気に入りの曲「星」に入っています");
  const open = async (qs) => (await w.fetch(new Request(`https://mix.example/cleanup/0?${qs}`), ENV, CTX)).headers.get("Location");
  assert.match(await open("p=0&to=youtube"), /^https:\/\/www\.youtube\.com\//);
  assert.match(await open("p=0&to=music"), /^https:\/\/music\.youtube\.com\//);
  // Android：開くアプリを指定し、入っていなければブラウザで開く
  const intent = await open("p=1&to=music&app=intent");
  assert.match(intent, /^intent:\/\/music\.youtube\.com\/.*package=com\.google\.android\.apps\.youtube\.music;S\.browser_fallback_url=https%3A%2F%2Fmusic\.youtube\.com/);
  assert.equal((await w.fetch(new Request("https://mix.example/cleanup/5"), ENV, CTX)).status, 404);
});

test("実行レポート：日時の名前のファイルを新しい順に組み込み、一覧と1件ずつ表示する", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { collectReports } = await import("../../embed-data.mjs");
  const root = mkdtempSync(join(tmpdir(), "rep-"));
  try {
    mkdirSync(join(root, "2026", "12"), { recursive: true });
    mkdirSync(join(root, "2026", "11"), { recursive: true });
    writeFileSync(join(root, "2026/12/2026-12-04T0417-sync.md"), "# 同期レポート 2026-12-04 04:17 JST（通常）\n\n## 警告（1）\n- x\n");
    writeFileSync(join(root, "2026/12/2026-12-03T2210-create.md"), "# 同期レポート 2026-12-03 22:10 JST（作成のみ）\n");
    writeFileSync(join(root, "2026/11/2026-11-30T0417-sync.md"), "# 同期レポート 2026-11-30 04:17 JST（通常）\n<script>x</script>\n");
    writeFileSync(join(root, "2026/12/memo.md"), "関係ないファイル");
    const reports = collectReports(root);
    assert.deepEqual(reports.map((r) => [r.id, r.kind, r.at]), [
      ["2026-12-04T0417-sync", "sync", "2026-12-04 04:17"],
      ["2026-12-03T2210-create", "create", "2026-12-03 22:10"],
      ["2026-11-30T0417-sync", "sync", "2026-11-30 04:17"]]);
    const w = createHandler(INDEX_DATA, SUG2, undefined, reports);
    const list = await props(w, "/reports");
    assert.deepEqual(list.reports.map((r) => [r.id, r.kind, r.warnings]), [
      ["2026-12-04T0417-sync", "毎日の同期", 1], ["2026-12-03T2210-create", "再生リストの作成のみ", 0], ["2026-11-30T0417-sync", "毎日の同期", 0]]);
    const one = await props(w, "/reports/2026-12-03T2210-create");
    assert.equal(one.newer, "2026-12-04T0417-sync");
    assert.equal(one.older, "2026-11-30T0417-sync");
    assert.match(one.report.body, /作成のみ/);
    assert.equal((await props(w, "/reports/nothing")).report, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("要確認のチャンネル：監視対象にする・確認済みにするを記録し、同期に渡し、反映結果を受け取る", async () => {
  setupWorld();
  const ns = fakeNamespace();
  const env = { ...ENV, DECISIONS: ns };
  const X = "UCxxxxxxxxxxxxxxxxxxxxxx", Y = "UCyyyyyyyyyyyyyyyyyyyyyy";
  const review = { version: 1, generated_at: null, entries: [{ tier: "favorites", name: "ボブ" }], items: [
    { kind: "channel", id: X, name: "新人X", note: "" }, { kind: "playlist", id: "PLz", name: "Z", note: "" }] };
  const w = createHandler(INDEX_DATA, SUG2, review);
  const send = async (body, headers) => w.fetch(post("/api/review/channel", body, headers), env, CTX);
  assert.equal((await send({ channel: Y, action: "keep" })).status, 404);                     // 一覧にない
  assert.equal((await send({ channel: "PLz", action: "keep" })).status, 404);                 // 再生リストは対象外
  assert.equal((await send({ channel: X, action: "watch", tier: "bad", entry: "新人X" })).status, 400);
  assert.equal((await send({ channel: X, action: "watch", tier: "occasional", entry: "" })).status, 400);
  assert.equal((await send({ channel: X, action: "watch", tier: "occasional", entry: 'a"b' })).status, 400);
  const r = await (await send({ channel: X, action: "watch", tier: "occasional", entry: " 新人X " })).json();
  assert.equal(r.record.dest, "occasional");
  assert.equal(r.record.dest_name, "新人X");
  assert.match(r.label, /「新人X」（ときどき）で監視する予定/);
  const v = await props(w, "/review", env);
  assert.deepEqual(v.entries, [{ tier: "favorites", name: "ボブ" }]);
  assert.equal(v.sections[0].items[0].action, "watch");
  // 同期に渡り、反映結果を受け取れる（チャンネルIDでも）
  const log = ns.get();
  const recs = await log.list();
  assert.equal(recs.length, 1);
  assert.equal(await log.ack([{ ...recs[0], result: "applied" }]), 1);
  const after = await props(w, "/review", env);
  assert.match(after.sections[0].items[0].label, /反映済み/);
  assert.equal((await send({ channel: X, action: "keep" })).status, 409);                   // 反映済みは変えられない
});


// ---- 管理しない曲 ----
const SKIP = { id: "PLskipX", name: "管理しない曲", checked_at: "2026-12-03T19:17:00+00:00", checked_count: 2, recorded: 5 };

test("管理しない曲：最終確認の日時をメニュー・提案・手動で追加に出す", async () => {
  setupWorld();
  const hand = [{ name: "未仕分け", id: "PLunsortedX", items: [{ id: VID(7), title: "曲7" }] }];
  const w = createHandler(INDEX_DATA, { ...SUG2, hand, skip: SKIP });
  for (const path of ["/", "/suggestions", "/hand"]) {
    const s = (await props(w, path)).skip;
    assert.deepEqual(s, { name: "管理しない曲", playlistUrl: "https://www.youtube.com/playlist?list=PLskipX",
      checkedAt: "2026-12-04 04:17", checkedCount: 2, recorded: 5 }, path);
  }
  assert.equal((await props(createHandler(INDEX_DATA, SUG2), "/")).skip, null);   // 前の版のデータ
});

test("管理しない：どこにも入っていない提案の曲と、手動で追加の曲だけ。一時リストから外れる", async () => {
  setupWorld();
  const env = { ...ENV, DECISIONS: fakeNamespace() };
  const sug = { ...SUG2,
    groups: [{ ...SUG2.groups[0], items: [{ ...SUG2.groups[0].items[0], in: [] }, SUG2.groups[0].items[1]] }],
    hand: [{ name: "未仕分け", id: "PLunsortedX", items: [VID(7), VID(8)].map((id) => ({ id, title: id })) }] };
  const w = createHandler(INDEX_DATA, sug);
  const v = await props(w, "/suggestions", env);
  assert.deepEqual(v.groups[0].items.map((x) => x.canSkip), [true, false]);
  let res = await w.fetch(post("/api/decide", { target: "PLother", video: VID(1), action: "skip" }), env, CTX);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).label, "管理しない予定（次回の同期で記録）");
  // 今どこかに入っている曲は「却下」を使う
  res = await w.fetch(post("/api/decide", { target: "PLother", video: VID(2), action: "skip" }), env, CTX);
  assert.equal(res.status, 400);
  // 手動で追加の曲
  res = await w.fetch(post("/api/decide", { target: "PLunsortedX", video: VID(7), action: "skip" }), env, CTX);
  assert.equal(res.status, 200);
  const h = await props(w, "/hand", env);
  assert.equal(h.canDecide, true);
  assert.deepEqual(h.groups[0].items.map((x) => x.action), ["skip", ""]);
  assert.equal(h.groups[0].opens[0].to, 1);
  const j = await (await w.fetch(new Request("https://mix.example/hand/0?format=json"), env, CTX)).json();
  assert.deepEqual(j.videos, [VID(8)]);
  // 手動で追加の曲には、ほかの決定（追加など）は送れない
  res = await w.fetch(post("/api/decide", { target: "PLunsortedX", video: VID(8), action: "add" }), env, CTX);
  assert.equal(res.status, 404);
  // 取り消し
  res = await w.fetch(post("/api/decide", { target: "PLunsortedX", video: VID(7), action: "none" }), env, CTX);
  assert.equal((await res.json()).record.action, "none");
  // 記録済み（反映済み）は戻せない
  const log = env.DECISIONS.get();
  await log.ack([{ target: "PLother", video: VID(1), decided_at: (await log.get("PLother", VID(1))).decided_at, result: "recorded" }]);
  res = await w.fetch(post("/api/decide", { target: "PLother", video: VID(1), action: "none" }), env, CTX);
  assert.equal(res.status, 409);
  assert.equal(stateLabel(await log.get("PLother", VID(1))), "管理しない曲として記録済み");
});


test("要確認：管理しない曲の食い違い（両方に入っている・記録から外した）と、確認済みにする", async () => {
  setupWorld();
  const env = { ...ENV, DECISIONS: fakeNamespace() };
  const review = { version: 1, generated_at: null, items: [
    { kind: "skip", id: VID(1), name: "曲1", channel: "A", where: ["その他の曲"], state: "both" },
    { kind: "skip", id: VID(2), name: "曲2", where: ["夜の曲"], state: "released", since: "2026-12-04" } ] };
  const w = createHandler(INDEX_DATA, SUG2, review);
  const v = await props(w, "/review", env);
  const sec = v.sections.find((s) => s.kind === "skip");
  assert.deepEqual(sec.items.map((x) => [x.id, x.state, x.where, x.url]), [
    [VID(1), "both", ["その他の曲"], `https://youtu.be/${VID(1)}`], [VID(2), "released", ["夜の曲"], `https://youtu.be/${VID(2)}`]]);
  const send = (body) => w.fetch(post("/api/review/skip", body), env, CTX);
  assert.equal((await send({ video: VID(1), action: "ok" })).status, 404);   // 両方に入っている曲は、消せば一覧から消える
  assert.equal((await send({ video: VID(2), action: "delete" })).status, 400);
  const res = await send({ video: VID(2), action: "ok" });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).label, "確認済みにする（次回の同期で反映）");
  const v2 = await props(w, "/review", env);
  assert.equal(v2.sections.find((s) => s.kind === "skip").items[1].action, "ok");
});


test("再生リスト：追加日・公開日・再生回数で並べ替える（分からない曲は最後）", async () => {
  const { sortHits, addedOf } = await import("../../src/builder.ts");
  const catalog = {
    generatedAt: null, playlists: [{ name: "P0", kind: "misc", count: 3 }, { name: "P1", kind: "misc", count: 2 }], channels: ["A"],
    videos: [
      { id: "v0", t: "0", c: 0, p: [0], a: ["2026-01-05"], d: "2025-01-01", n: 500 },
      { id: "v1", t: "1", c: 0, p: [0, 1], a: ["2026-01-10", "2026-01-01"], d: "2026-01-01", n: 9000 },
      { id: "v2", t: "2", c: 0, p: [0, 1], a: ["", "2026-01-20"] },
    ],
  };
  const all = [0, 1, 2];
  assert.deepEqual(sortHits(catalog, all, "relevance"), [0, 1, 2]);
  assert.deepEqual(sortHits(catalog, all, "added-desc"), [2, 0, 1]);          // 最初に入れた日：v2 01-20・v0 01-05・v1 01-01
  assert.equal(addedOf(catalog.videos[1], null), "2026-01-01");
  assert.deepEqual(sortHits(catalog, all, "added-asc"), [1, 0, 2]);
  assert.deepEqual(sortHits(catalog, all, "added-desc", [0]), [1, 0, 2]);       // P0 に入れた日（v2 は分からないので最後）
  assert.deepEqual(sortHits(catalog, all, "published-desc"), [1, 0, 2]);
  assert.deepEqual(sortHits(catalog, all, "published-asc"), [0, 1, 2]);
  assert.deepEqual(sortHits(catalog, all, "views-desc"), [1, 0, 2]);
  assert.deepEqual(sortHits(catalog, all, "views-asc"), [0, 1, 2]);
  assert.deepEqual(sortHits(catalog, all, "added-asc", [0, 1]), [1, 0, 2]);   // 選んだ再生リストのうち最初に入れた日
  // ランダム：同じ種なら同じ順、すべての曲を含む
  const r1 = sortHits(catalog, all, "random", [], 42);
  assert.deepEqual(r1, sortHits(catalog, all, "random", [], 42));
  assert.deepEqual([...r1].sort(), all);
});

test("曲の一覧：公開日・再生回数・再生リストに入れた日を渡す", async () => {
  setupWorld();
  const index = { generated_at: null, top_favorites: [],
    playlists: [{ id: "PL1", name: "P", kind: "misc", videos: ["a", "b"], added: ["2026-01-02", "2026-01-03"] }],
    videos: { a: { t: "A", c: "X", d: "2025-05-05", n: 1230 }, b: { t: "B", c: "X" } } };
  const c = await (await createHandler(index).fetch(new Request("https://mix.example/api/catalog"), ENV, CTX)).json();
  assert.deepEqual(c.videos.map((v) => [v.id, v.a, v.d ?? null, v.n ?? null]),
    [["a", ["2026-01-02"], "2025-05-05", 1230], ["b", ["2026-01-03"], null, null]]);
});


test("昇格した曲：一覧と却下（作成済みの再生リストは削除するよう要確認に出す）", async () => {
  setupWorld();
  const env = { ...ENV, DECISIONS: fakeNamespace() };
  const promotions = [
    { name: "アーティスト名", promoted_at: "2026-12-05", versions: 5, playlist_id: "PLpromo", playlist_name: "アーティスト名", count: 12,
      examples: [{ id: VID(1), title: "曲1", channel: "A" }] },
    { name: "未作成の曲", promoted_at: "2026-12-04", versions: 6, playlist_id: null, count: 0, examples: [] }];
  const w = createHandler(INDEX_DATA, { ...SUG2, promotions });
  assert.equal((await props(w, "/")).counts.promotions, 2);
  const v = await props(w, "/promotions", env);
  assert.equal(v.canDecide, true);
  assert.deepEqual(v.items.map((x) => [x.name, x.playlistUrl, x.count, x.examples.length]), [
    ["アーティスト名", "https://www.youtube.com/playlist?list=PLpromo", 12, 1], ["未作成の曲", null, 0, 0]]);
  let res = await w.fetch(post("/api/promotion", { name: "知らない曲", action: "reject" }), env, CTX);
  assert.equal(res.status, 404);
  res = await w.fetch(post("/api/promotion", { name: "アーティスト名", action: "reject" }), env, CTX);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).label, "却下する（次回の同期で反映）");
  const rec = (await props(w, "/promotions", env)).items[0];
  assert.equal(rec.action, "reject");
  // 同期が読む決定に入る（target promotion:review、video は曲名、dest は再生リストID）
  const log = env.DECISIONS.get();
  const saved = await log.get("promotion:review", "アーティスト名");
  assert.equal(saved.dest, "PLpromo");
  await log.ack([{ target: "promotion:review", video: "アーティスト名", decided_at: saved.decided_at, result: "applied" }]);
  res = await w.fetch(post("/api/promotion", { name: "アーティスト名", action: "none" }), env, CTX);
  assert.equal(res.status, 409);
  // 却下した曲の再生リスト（削除待ち）は要確認に出る
  const review = { version: 1, generated_at: null, items: [{ kind: "promotion", id: "PLpromo", name: "アーティスト名", since: "2026-12-06" }] };
  const r = await props(createHandler(INDEX_DATA, SUG2, review), "/review");
  const sec = r.sections.find((s) => s.kind === "promotion");
  assert.match(sec.title, /YouTube で削除/);
  assert.equal(sec.items[0].url, "https://www.youtube.com/playlist?list=PLpromo");
});


test("管理しない記録から外れた曲は、また決められる（提案・手動で追加の一時リストに戻る）", async () => {
  const { undecided, handPending } = await import("../../src/views.ts");
  const { stateLabel } = await import("../../src/decisions.js");
  const g = { name: "G", id: "PLg", items: [{ id: VID(1) }, { id: VID(2) }] };
  const rec = (id, result) => ({ target: "PLg", video: id, action: "skip", applied_at: "x", result });
  const d = new Map([[`PLg:${VID(1)}`, rec(VID(1), "recorded")], [`PLg:${VID(2)}`, rec(VID(2), "released")]]);
  assert.deepEqual(undecided(g, d).map((x) => x.id), [VID(2)]);
  assert.deepEqual(handPending(g, d).map((x) => x.id), [VID(2)]);
  assert.match(stateLabel(rec(VID(2), "released")), /記録から外れました/);
  assert.match(stateLabel({ target: "promotion:review", video: "X", action: "reject", applied_at: "x", result: "expired" }), /却下できませんでした/);
});


test("昇格の承認と、管理外の一覧", async () => {
  setupWorld();
  const env = { ...ENV, DECISIONS: fakeNamespace() };
  const promotions = [{ name: "正しい曲", promoted_at: "2026-12-05", versions: 5, playlist_id: "PLp", count: 3, examples: [] }];
  const review = { version: 1, generated_at: "2026-12-05T04:17:00+09:00", items: [], ignored: {
    playlists: [{ id: "PLig", name: "作業用", review: true }], channels: [{ id: "UCig", name: "C" }],
    videos: [{ id: VID(3), title: "動画3" }], songs: ["アーティスト名"],
    skipped: [{ id: VID(4), title: "曲4", channel: "D", since: "2026-12-01", by: "worker" }] } };
  const w = createHandler(INDEX_DATA, { ...SUG2, promotions }, review);
  const res = await w.fetch(post("/api/promotion", { name: "正しい曲", action: "approve" }), env, CTX);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).label, "承認（次回の同期で記録）");
  assert.equal((await props(w, "/promotions", env)).items[0].action, "approve");
  const v = await props(w, "/ignored");
  assert.deepEqual(v.playlists, [{ id: "PLig", name: "作業用", review: true, url: "https://www.youtube.com/playlist?list=PLig" }]);
  assert.equal(v.channels[0].url, "https://www.youtube.com/channel/UCig");
  assert.equal(v.videos[0].url, `https://youtu.be/${VID(3)}`);
  assert.deepEqual(v.songs, ["アーティスト名"]);
  assert.equal(v.skipped[0].by, "画面で選択");
  assert.deepEqual((await props(createHandler(INDEX_DATA, SUG2), "/ignored")).playlists, []);   // 前の版のデータ
});


test("記録の名前（開こうとしたもの）", async () => {
  const { failureLabel } = await import("../../src/temp-failures.ts");
  assert.equal(failureLabel("/random?n=2"), "ランダムなミックス");
  assert.equal(failureLabel("/top/%E6%98%9F"), "お気に入り「星」");
  assert.equal(failureLabel("/make?to=music&v=a,b"), "作成画面で選んだ曲");
});


const ML_INDEX = {
  ...INDEX_DATA,
  videos: {
    a1: { t: "曲a1", c: "A", ci: "UCa" }, a2: { t: "曲a2", c: "A", ci: "UCa" }, x: { t: "曲x", c: "X", ci: "UCx" },
    o1: { t: "曲o1", c: "A", ci: "UCa" }, s1: { t: "曲s1", c: "S", ci: "UCs" }, c1: { t: "曲c1", c: "C" }, c2: { t: "曲c2", c: "C" },
  },
};

test("オリジナルミックスリスト：定義の検査", async () => {
  const { normalizeMixlist } = await import("../../src/mixlist.js");
  const known = { playlists: new Set(["PL1", "PL2"]), channels: new Set(["UCa"]), videos: new Set(["a1", "a2", "x"]) };
  assert.deepEqual(normalizeMixlist({ playlists: { items: ["PL1", "PL1", "PL2"], pick: 1 } }, known).definition,
    { count: 50, playlists: { items: ["PL1", "PL2"], pick: 1 } });
  assert.match(normalizeMixlist({}, known).error, /いずれか1つ/);
  assert.match(normalizeMixlist({ count: 51, songs: ["a1"] }, known).error, /1〜50/);
  assert.match(normalizeMixlist({ count: 0, songs: ["a1"] }, known).error, /1〜50/);
  assert.match(normalizeMixlist({ playlists: { items: ["PL1", "PL2"], pick: 2 } }, known).error, /ピック/);   // 指定した数未満
  assert.match(normalizeMixlist({ channels: { items: ["UCa"], pick: 1 } }, known).error, /ピック/);
  assert.match(normalizeMixlist({ playlists: { items: ["PLnotmine"] } }, known).error, /管理していない/);
  assert.match(normalizeMixlist({ songs: ["zz"] }, known).error, /管理していない/);
  assert.match(normalizeMixlist({ count: 2, required: { items: ["a1", "a2", "x"] } }, known).error, /曲数（2）より多い/);
  assert.ok(normalizeMixlist({ count: 2, required: { items: ["a1", "a2", "x"], pick: 2 } }, known).definition);
});

test("オリジナルミックスリスト：母集合・ピック・必須楽曲・曲数・重複なし", async () => {
  const { generateMixlist, mixSources } = await import("../../src/mixlist.js");
  const src = mixSources(ML_INDEX);
  assert.deepEqual(src.channel.get("UCa"), ["a1", "a2", "o1"]);
  assert.deepEqual(src.channel.get("name:C"), ["c1", "c2"]);
  // 再生リスト（すべて）＝完全ランダム。重複は1つ
  let g = generateMixlist({ count: 50, playlists: { items: ["PL1", "PL2"] } }, src, { shuffle: false });
  assert.deepEqual(g.videos, ["a1", "a2", "x", "o1"]);
  assert.equal(g.pool, 4);
  // チャンネル＋楽曲、曲数で切る
  g = generateMixlist({ count: 3, channels: { items: ["UCs"] }, songs: ["c1", "c2", "s1"] }, src, { shuffle: false });
  assert.deepEqual(g.videos, ["s1", "c1", "c2"]);
  // ピック：再生リストを1つだけ選ぶ
  for (let k = 0; k < 10; k++) {
    g = generateMixlist({ count: 50, playlists: { items: ["PL1", "PL4"], pick: 1 } }, src);
    assert.equal(g.playlists.length, 1);
    assert.deepEqual(new Set(g.videos), new Set(g.playlists[0] === "PL1" ? ["a1", "a2", "x"] : ["c1", "c2"]));
  }
  // 必須楽曲は指定の順で先頭、残りは母集合から（必須楽曲とは重ならない）
  for (let k = 0; k < 10; k++) {
    g = generateMixlist({ count: 4, playlists: { items: ["PL1", "PL2"] }, required: { items: ["c2", "x", "c1"] } }, src);
    assert.deepEqual(g.videos.slice(0, 3), ["c2", "x", "c1"]);
    assert.equal(g.videos.length, 4);
    assert.equal(new Set(g.videos).size, 4);
  }
  // 必須楽曲のピック：その数だけ（順は指定のまま）
  for (let k = 0; k < 10; k++) {
    g = generateMixlist({ count: 50, required: { items: ["c2", "x", "c1"], pick: 2 } }, src);
    assert.equal(g.videos.length, 2);
    assert.deepEqual(g.videos, ["c2", "x", "c1"].filter((id) => g.videos.includes(id)));
  }
});

test("オリジナルミックスリスト：保存するとすぐトップと /mixlist から開ける。config.yaml の分（以前の組み合わせも）と未同期の保存・削除を重ねる", async () => {
  setupWorld();
  const env = { ...ENV, DECISIONS: fakeNamespace() };
  const index = { ...ML_INDEX, mixlists: [{ name: "既存", count: 50, playlists: { items: ["PL1"] } }], combos: [{ name: "旧", playlists: ["PL4"] }] };
  const w = createHandler(index, SUG2);
  const definition = { count: 3, playlists: { items: ["PL1", "PL2"], pick: 1 }, channels: { items: ["UCa"] }, songs: ["s1"], required: { items: ["c1"] } };
  let res = await w.fetch(post("/api/mixlist", { action: "save", name: "作業用", definition }), env, CTX);
  assert.equal(res.status, 200);
  assert.match((await res.json()).label, /次回の同期/);
  // 同期が読む記録は、config.yaml にそのまま書ける形（チャンネル名・曲名つき）
  const rec = await env.DECISIONS.get().get("mixlist:save", "作業用");
  assert.deepEqual(JSON.parse(rec.dest), {
    count: 3, playlists: { items: ["PL1", "PL2"], pick: 1 }, channels: { items: [{ id: "UCa", name: "A" }] },
    songs: [{ id: "s1", title: "曲s1" }], required: { items: [{ id: "c1", title: "曲c1" }] },
  });
  for (const bad of [{ playlists: { items: ["PLnotmine"] } }, {}, { count: 99, songs: ["a1"] }, { channels: { items: ["UCa"], pick: 1 } }]) {
    assert.equal((await w.fetch(post("/api/mixlist", { action: "save", name: "x", definition: bad }), env, CTX)).status, 400);
  }
  assert.equal((await w.fetch(post("/api/mixlist", { action: "save", name: " ", definition }), env, CTX)).status, 400);
  const list = await (await w.fetch(new Request("https://mix.example/api/mixlists"), env, CTX)).json();
  assert.deepEqual(list.mixlists.map((m) => [m.name, m.pending]), [["既存", false], ["旧", false], ["作業用", true]]);
  assert.deepEqual(list.mixlists[2].channels, { items: ["UCa"] });
  const top = await props(w, "/", env);
  assert.deepEqual(top.mixlists.map((m) => [m.name, m.href]), [["既存", "/mixlist/%E6%97%A2%E5%AD%98"], ["旧", "/mixlist/%E6%97%A7"], ["作業用", "/mixlist/%E4%BD%9C%E6%A5%AD%E7%94%A8"]]);
  assert.match(top.mixlists[2].summary, /再生リスト 2 から 1・チャンネル 1・楽曲 1・必須 1・3 曲/);
  // 開く（必須楽曲が先頭、曲数まで）
  for (let k = 0; k < 5; k++) {
    const j = await (await w.fetch(new Request("https://mix.example/mixlist/%E4%BD%9C%E6%A5%AD%E7%94%A8?format=json&to=youtube"), env, CTX)).json();
    assert.equal(j.videos[0], "c1");
    assert.equal(j.videos.length, 3);
    assert.equal(j.playlists.length, 1);
  }
  assert.equal((await w.fetch(new Request("https://mix.example/mixlist/nothing"), env, CTX)).status, 404);
  // 以前のリンク
  res = await w.fetch(new Request("https://mix.example/combo/%E6%97%A7?to=youtube"), env, CTX);
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("location"), "/mixlist/%E6%97%A7?to=youtube");
  // 削除（config.yaml の分も、未同期のうちは画面から消える）
  await w.fetch(post("/api/mixlist", { action: "delete", name: "既存" }), env, CTX);
  const after = await (await w.fetch(new Request("https://mix.example/api/mixlists"), env, CTX)).json();
  assert.deepEqual(after.mixlists.map((m) => m.name), ["旧", "作業用"]);
  assert.equal((await w.fetch(post("/api/mixlist", { action: "delete", name: "既存" }), env, CTX)).status, 404);
});

test("オリジナルミックスリスト：名前の変更と並べ替え（トップで。同期前もすぐ反映）", async () => {
  setupWorld();
  const env = { ...ENV, DECISIONS: fakeNamespace() };
  const pl = (...items) => ({ count: 50, playlists: { items } });
  const index = { ...ML_INDEX, mixlists: [{ name: "A", ...pl("PL1") }, { name: "B", ...pl("PL2") }, { name: "C", ...pl("PL1", "PL2") }] };
  const w = createHandler(index, SUG2);
  const names = async () => (await (await w.fetch(new Request("https://mix.example/api/mixlists"), env, CTX)).json()).mixlists.map((m) => m.name);
  let res = await w.fetch(post("/api/mixlist", { action: "rename", name: "A", to: "朝" }), env, CTX);
  assert.equal(res.status, 200);
  assert.match((await res.json()).label, /「朝」に名前を変更/);
  assert.equal((await w.fetch(post("/api/mixlist", { action: "rename", name: "B", to: "C" }), env, CTX)).status, 409);
  assert.equal((await w.fetch(post("/api/mixlist", { action: "rename", name: "X", to: "Y" }), env, CTX)).status, 404);
  assert.deepEqual(await names(), ["朝", "B", "C"]);
  res = await w.fetch(post("/api/mixlist", { action: "order", names: ["C", "朝", "B"] }), env, CTX);
  assert.equal(res.status, 200);
  assert.deepEqual(await names(), ["C", "朝", "B"]);
  assert.equal((await w.fetch(post("/api/mixlist", { action: "order", names: ["C", "朝"] }), env, CTX)).status, 409);
  const j = await (await w.fetch(new Request(`https://mix.example/mixlist/${encodeURIComponent("朝")}?format=json&to=youtube`), env, CTX)).json();
  assert.ok(j.videos.length > 0);
  // 保存してまだ同期していないものの名前を変えても、消えない
  await w.fetch(post("/api/mixlist", { action: "save", name: "新", definition: { songs: ["a1"] } }), env, CTX);
  res = await w.fetch(post("/api/mixlist", { action: "rename", name: "新", to: "新2" }), env, CTX);
  assert.equal(res.status, 200);
  assert.ok((await names()).includes("新2"));
  assert.ok(!(await names()).includes("新"));
  const log = env.DECISIONS.get();
  assert.equal((await log.get("mixlist:save", "A")).dest_name, "朝");
  assert.deepEqual(JSON.parse((await log.get("mixlist:order", "all")).dest), ["C", "朝", "B"]);
  assert.deepEqual(JSON.parse((await log.get("mixlist:save", "新2")).dest), { count: 50, songs: [{ id: "a1", title: "曲a1" }] });
});

test("一時リストのシャッフル：既定はどこもオフ（ミックスは再生リストの順、ほかはそのまま）。shuffle=1 なら必須楽曲も含めてランダム", async () => {
  setupWorld();
  const env = { ...ENV, DECISIONS: fakeNamespace() };
  const index = { ...ML_INDEX, mixlists: [{ name: "M", count: 4, playlists: { items: ["PL1"] }, required: { items: ["c2", "c1"] } }] };
  const w = createHandler(index, SUG2);
  const get = async (path) => (await (await w.fetch(new Request(`https://mix.example${path}`), env, CTX)).json()).videos;
  for (let k = 0; k < 5; k++) assert.deepEqual(await get("/random?format=json&to=youtube"), ["a1", "a2", "x", "o1", "s1", "c1", "c2"]);
  const seen = new Set();
  for (let k = 0; k < 30; k++) seen.add((await get("/random?format=json&to=youtube&shuffle=1")).join());
  assert.ok(seen.size > 1);
  for (let k = 0; k < 5; k++) {
    const v = await get("/mixlist/M?format=json&to=youtube");
    assert.deepEqual(v.slice(0, 2), ["c2", "c1"]);   // 必須楽曲は指定の順で先頭、残りは再生リストの順
    assert.deepEqual(v.slice(2), ["a1", "a2", "x"].filter((id) => v.includes(id)));
  }
  const heads = new Set();
  for (let k = 0; k < 40; k++) {
    const v = await get("/mixlist/M?format=json&to=youtube&shuffle=1");
    assert.ok(v.includes("c1") && v.includes("c2") && v.length === 4);
    heads.add(v.slice(0, 2).join());
  }
  assert.ok(heads.size > 1);   // 必須楽曲も並べ替わる
  for (let k = 0; k < 5; k++) assert.deepEqual(await get("/make?format=json&v=c2,a1,x"), ["c2", "a1", "x"]);
  const made = new Set();
  for (let k = 0; k < 30; k++) made.add((await get("/make?format=json&v=c2,a1,x,o1&shuffle=1")).join());
  assert.ok(made.size > 1);
});

test("要確認の管理外の再生リスト：管理外のまま確認済み・お気に入りの曲にする", async () => {
  setupWorld();
  const env = { ...ENV, DECISIONS: fakeNamespace() };
  const review = { version: 1, generated_at: null, items: [{ kind: "playlist", id: "PLreviewaaaa", name: "作業用" }] };
  const w = createHandler(INDEX_DATA, SUG2, review);
  const send = (body) => w.fetch(post("/api/review/playlist", body), env, CTX);
  assert.equal((await send({ playlist: "PLnothere000", action: "keep" })).status, 404);
  assert.equal((await send({ playlist: "PLreviewaaaa", action: "song", song: " " })).status, 400);
  let res = await send({ playlist: "PLreviewaaaa", action: "song", song: "夜の曲" });
  assert.equal(res.status, 200);
  assert.match((await res.json()).label, /お気に入りの曲「夜の曲」にする/);
  const v = await props(w, "/review", env);
  const it = v.sections.find((s) => s.kind === "playlist").items[0];
  assert.deepEqual([it.action, it.entry], ["song", "夜の曲"]);
  res = await send({ playlist: "PLreviewaaaa", action: "keep" });
  assert.match((await res.json()).label, /管理外のまま確認済みにする/);
  const log = env.DECISIONS.get();
  const rec = await log.get("playlist:review", "PLreviewaaaa");
  await log.ack([{ target: "playlist:review", video: "PLreviewaaaa", decided_at: rec.decided_at, result: "applied" }]);
  assert.equal((await send({ playlist: "PLreviewaaaa", action: "none" })).status, 409);
});


test("要確認のチャンネル：理由の曲をすべて出す", async () => {
  setupWorld();
  const review = { version: 1, generated_at: null, items: [{ kind: "channel", id: "UCx", name: "X", video: "v1",
    videos: [{ id: "v1", title: "曲1", playlist: "その他の曲" }, { id: "v2", title: "曲2", playlist: "ボブ" }] }] };
  const v = await props(createHandler(INDEX_DATA, SUG2, review), "/review");
  const it = v.sections.find((s) => s.kind === "channel").items[0];
  assert.deepEqual(it.reasons.map((r) => [r.title, r.playlist, r.url]),
    [["曲1", "その他の曲", "https://youtu.be/v1"], ["曲2", "ボブ", "https://youtu.be/v2"]]);
});
