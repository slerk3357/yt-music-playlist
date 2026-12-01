// scripts/cloudflare.mjs（デプロイ時の Cloudflare 側の自動設定）を、Cloudflare API の代わりを相手に動かす。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEPLOYMENT = join(ROOT, "deployment.json");

function run(cmd, dir, extra = {}) {
  const envFile = join(dir, "env");
  writeFileSync(envFile, "", { flag: "a" });
  const out = execFileSync(process.execPath, ["--import", "./test/support/fake-cloudflare.mjs", "scripts/cloudflare.mjs", cmd], {
    cwd: ROOT, encoding: "utf8",
    env: {
      PATH: process.env.PATH, FAKE_CF_STATE: join(dir, "cf.json"), RUNNER_TEMP: dir, GITHUB_ENV: envFile,
      CLOUDFLARE_API_TOKEN: "t", ALLOWED_EMAILS: "me@example.com, you@example.com",
      GITHUB_REPOSITORY: "me/playlists", GITHUB_REPOSITORY_ID: "123", ...extra,
    },
  });
  return { out, state: JSON.parse(readFileSync(join(dir, "cf.json"), "utf8")), env: readFileSync(envFile, "utf8") };
}

test("デプロイ時の Cloudflare の自動設定：初回は Access なし → デプロイ後に Access とシークレット", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cf-"));
  const before = (() => { try { return readFileSync(DEPLOYMENT, "utf8"); } catch { return null; } })();
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    if (before === null) rmSync(DEPLOYMENT, { force: true }); else writeFileSync(DEPLOYMENT, before);
  });
  // 初回：Worker も Access もまだない → 一時トークンは作らない
  let r = run("prepare", dir);
  assert.equal(r.state.tokens.length, 0);
  assert.doesNotMatch(r.env, /CF_ACCESS_CLIENT_ID/);
  // void deploy で Worker ができた
  const st = JSON.parse(readFileSync(join(dir, "cf.json"), "utf8"));
  st.workers = [{ id: "w1", name: "yt-music-playlist-mix" }];
  writeFileSync(join(dir, "cf.json"), JSON.stringify(st));
  r = run("finish", dir);
  assert.deepEqual(r.state.secrets, { ALLOWED_EMAILS: "me@example.com,you@example.com", ALLOWED_REPOSITORY: "me/playlists", ALLOWED_REPOSITORY_ID: "123" });
  const [main, sync] = r.state.apps;
  assert.deepEqual(main.destinations, [{ type: "worker", worker_id: "w1" }]);
  assert.deepEqual(main.policies.map((p) => p.decision), ["allow"]);
  assert.deepEqual(main.policies[0].include, [{ email: { email: "me@example.com" } }, { email: { email: "you@example.com" } }]);
  assert.deepEqual(sync.destinations.map((d) => d.uri), ["yt-music-playlist-mix.me.workers.dev/api/sync", "yt-music-playlist-mix.me.workers.dev/api/sync/*"]);
  assert.deepEqual(sync.policies.map((p) => p.decision), ["bypass"]);
  assert.equal(JSON.parse(readFileSync(DEPLOYMENT, "utf8")).url, "https://yt-music-playlist-mix.me.workers.dev");

  // 2回目：Access がある → 一時トークンを作ってポリシーに入れ、環境変数で void deploy に渡す
  r = run("prepare", dir);
  assert.equal(r.state.tokens.length, 1);
  assert.match(r.env, /CF_ACCESS_CLIENT_ID=cid\.access/);
  assert.match(r.out, /::add-mask::csecret/);
  assert.deepEqual(r.state.apps[0].policies.map((p) => p.decision), ["allow", "non_identity"]);
  r = run("finish", dir);
  assert.deepEqual(r.state.apps[0].policies.map((p) => p.decision), ["allow"]);     // 起動確認が終わったら外す
  assert.equal(r.state.apps.length, 2);                                             // 作り直さない
  r = run("cleanup", dir);
  assert.equal(r.state.tokens.length, 0);                                           // 一時トークンは消す
});

test("ALLOWED_EMAILS がなければ止める", () => {
  const dir = mkdtempSync(join(tmpdir(), "cf-"));
  try {
    assert.throws(() => run("prepare", dir, { ALLOWED_EMAILS: "" }), (e) => /::error::.*ALLOWED_EMAILS/.test(e.stdout));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
