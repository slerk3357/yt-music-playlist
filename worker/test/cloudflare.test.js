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
      GITHUB_REPOSITORY: "me/playlists", GITHUB_REPOSITORY_ID: "123",
      CF_ACCESS_CLIENT_ID: "cid.access", CF_ACCESS_CLIENT_SECRET: "csecret", ...extra,
    },
  });
  return { out, state: JSON.parse(readFileSync(join(dir, "cf.json"), "utf8")), env: readFileSync(envFile, "utf8") };
}

test("デプロイ時の Cloudflare の自動設定：Access（ログイン・同期用サービストークン）とシークレット", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cf-"));
  const before = (() => { try { return readFileSync(DEPLOYMENT, "utf8"); } catch { return null; } })();
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    if (before === null) rmSync(DEPLOYMENT, { force: true }); else writeFileSync(DEPLOYMENT, before);
  });
  // デプロイ前：アカウント ID とサブドメインを void deploy に渡す
  let r = run("prepare", dir);
  assert.match(r.env, /CLOUDFLARE_ACCOUNT_ID=acc1/);
  assert.match(r.env, /CLOUDFLARE_WORKERS_SUBDOMAIN=me/);
  // void deploy で Worker ができた。以前の版の「/api/sync/ の素通し」のアプリも残っている
  const st = JSON.parse(readFileSync(join(dir, "cf.json"), "utf8"));
  st.workers = [{ id: "w1", name: "yt-music-playlist-mix" }];
  st.apps = [{ id: "old", name: "yt-music-playlist-mix 同期用API（Worker が GitHub の OIDC で確かめる）" }];
  writeFileSync(join(dir, "cf.json"), JSON.stringify(st));
  r = run("finish", dir);
  assert.deepEqual(r.state.secrets, {
    ALLOWED_EMAILS: "me@example.com,you@example.com", SYNC_CLIENT_ID: "cid.access",
    ALLOWED_REPOSITORY: "me/playlists", ALLOWED_REPOSITORY_ID: "123",
  });
  assert.equal(r.state.apps.length, 1);                                             // 素通しのアプリは消す
  const [main] = r.state.apps;
  assert.deepEqual(main.destinations, [{ type: "worker", worker_id: "w1" }]);        // /api/sync/ も含めて Worker 全体
  assert.deepEqual(main.policies.map((p) => p.decision), ["allow", "non_identity"]);
  assert.deepEqual(main.policies[0].include, [{ email: { email: "me@example.com" } }, { email: { email: "you@example.com" } }]);
  assert.deepEqual(main.policies[1].include, [{ service_token: { token_id: "tok1" } }]);
  assert.equal(JSON.parse(readFileSync(DEPLOYMENT, "utf8")).url, "https://yt-music-playlist-mix.me.workers.dev");
  // 2回目も作り直さない
  r = run("finish", dir);
  assert.equal(r.state.apps.length, 1);
});

test("サービストークンが Zero Trust にないときは止める", () => {
  const dir = mkdtempSync(join(tmpdir(), "cf-"));
  try {
    assert.throws(() => run("prepare", dir, { CF_ACCESS_CLIENT_ID: "other.access" }), (e) => /::error::.*見つかりません/.test(e.stdout));
    assert.throws(() => run("prepare", dir, { CF_ACCESS_CLIENT_SECRET: "" }), (e) => /::error::.*CF_ACCESS_CLIENT_ID/.test(e.stdout));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ALLOWED_EMAILS がなければ止める", () => {
  const dir = mkdtempSync(join(tmpdir(), "cf-"));
  try {
    assert.throws(() => run("prepare", dir, { ALLOWED_EMAILS: "" }), (e) => /::error::.*ALLOWED_EMAILS/.test(e.stdout));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
