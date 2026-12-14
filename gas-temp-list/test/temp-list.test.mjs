// gas-temp-list/Code.gs を Node で試す（Apps Script の組み込みオブジェクトは代用品）。
//   node --test gas-temp-list/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const CODE = readFileSync(new URL("../Code.gs", import.meta.url), "utf8");

function world(response) {
  const cache = new Map();
  const fetched = [];
  const ctx = {
    Logger: { log() {} },
    Date,
    CacheService: { getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v) }) },
    UrlFetchApp: { fetch: (url, opts) => { fetched.push({ url, opts }); return response; } },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (t) => ({ text: t, setMimeType() { return this; } }) },
  };
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx);
  const get = (v) => JSON.parse(ctx.doGet({ parameter: v === undefined ? {} : { v } }).text);
  return { get, fetched };
}
const redirect = (location, status = 303) => ({ getResponseCode: () => status, getHeaders: () => ({ Location: location }) });
const A = "aaaaaaaaaaa", B = "bbbbbbbbbbb";

test("一時リストの ID を返す（リダイレクトしない・同意画面を避ける Cookie）", () => {
  const w = world(redirect(`https://www.youtube.com/watch?v=${A}&list=TLGGabcdefghijklmn`));
  assert.deepEqual(w.get(`${A},${B}`), { ok: true, v: A, list: "TLGGabcdefghijklmn" });
  assert.equal(w.fetched[0].url, `https://www.youtube.com/watch_videos?video_ids=${A},${B}`);
  assert.equal(w.fetched[0].opts.followRedirects, false);
  assert.match(w.fetched[0].opts.headers.Cookie, /SOCS=/);
});

test("動画 ID の形と数を確かめる（YouTube には問い合わせない）", () => {
  const w = world(redirect("x"));
  for (const v of [undefined, "", "short", `${A},../x`, Array(51).fill(A).join(",")]) assert.equal(w.get(v).ok, false);
  assert.equal(w.fetched.length, 0);
});

test("作れなければ理由（ID は含めない）", () => {
  const w = world(redirect(`https://www.google.com/sorry/index?continue=https://www.youtube.com/watch_videos%3Fvideo_ids%3D${A}`, 302));
  const r = w.get(A);
  assert.equal(r.ok, false);
  assert.match(r.error, /302 → www\.google\.com\/sorry\/index/);
  assert.ok(!r.error.includes(A));
});

test("1分あたりの回数を制限する", () => {
  const w = world(redirect(`https://www.youtube.com/watch?v=${A}&list=TLGGabcdefghijklmn`));
  for (let i = 0; i < 30; i++) assert.equal(w.get(A).ok, true);
  assert.match(w.get(A).error, /上限/);
  assert.equal(w.fetched.length, 30);
});
