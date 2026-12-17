// scripts/cloudflare.mjs（デプロイ時の Cloudflare 側の自動設定）を、Cloudflare API の代わりを相手に動かす。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const DEPLOYMENT = join(ROOT, "deployment.json");

function run(cmd, dir, extra = {}) {
  const envFile = join(dir, "env");
  writeFileSync(envFile, "", { flag: "a" });
  const out = execFileSync(process.execPath, ["--import", "./tests/worker/support/fake-cloudflare.mjs", "scripts/cloudflare.mjs", cmd], {
    cwd: ROOT, encoding: "utf8",
    env: {
      PATH: process.env.PATH, FAKE_CF_STATE: join(dir, "cf.json"), RUNNER_TEMP: dir, GITHUB_ENV: envFile,
      CLOUDFLARE_API_TOKEN: "t", ALLOWED_EMAILS: "me@example.com, you@example.com",
      GITHUB_REPOSITORY: "me/playlists", GITHUB_REPOSITORY_ID: "123",
      CF_ACCESS_CLIENT_ID: "cid.access", CF_ACCESS_CLIENT_SECRET: "csecret", MIX_WORKER_NAME: "yt-music-playlist-mix", ...extra,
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
  st.apps = [{ id: "old", name: "yt-music-playlist-mix 同期用API（Worker が GitHub の OIDC で確かめる）" },
    // 以前の版が作った、アプリの中のポリシー（ダッシュボードで「レガシー」）
    { id: "app0", name: "yt-music-playlist-mix", aud: "aud-0", policies: [
      { id: "leg1", name: "ログイン（この Cloudflare アカウントのメンバー）", decision: "allow", include: [] },
      { id: "leg2", name: "同期用のサービストークン", decision: "non_identity", include: [] }] }];
  writeFileSync(join(dir, "cf.json"), JSON.stringify(st));
  r = run("finish", dir);
  assert.deepEqual(r.state.secrets, {
    ALLOWED_EMAILS: "me@example.com,you@example.com", SYNC_CLIENT_ID: "cid.access",
    ALLOWED_REPOSITORY: "me/playlists", ALLOWED_REPOSITORY_ID: "123",
    ACCESS_AUD: r.state.apps[0].aud, ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com",
  });
  assert.ok(r.state.secrets.ACCESS_AUD);
  assert.match(r.out, /Access が効いていることを確かめました/);
  assert.equal(r.state.apps.length, 1);                                             // 素通しのアプリは消す
  const [main] = r.state.apps;
  assert.deepEqual(main.destinations, [{ type: "worker", worker_id: "w1" }]);        // /api/sync/ も含めて Worker 全体
  // ログイン方法は「Cloudflare」の ID プロバイダーだけで、インスタント認証
  assert.deepEqual(main.allowed_idps, ["idp-cf"]);
  assert.equal(main.auto_redirect_to_identity, true);
  // ポリシーは再利用できるもの（アカウントに置く）を ID で付け、レガシーのものは消す
  assert.match(r.out, /レガシーの）ポリシーを 2 件消しました/);
  assert.deepEqual(main.policies.map((p) => Object.keys(p).sort()), [["id", "precedence"], ["id", "precedence"]]);
  const pol = main.policies.map((p) => r.state.policies.find((x) => x.id === p.id));
  assert.deepEqual(pol.map((p) => p.decision), ["allow", "non_identity"]);
  assert.deepEqual(pol.map((p) => p.name), ["yt-music-playlist-mix: ログイン（この Cloudflare アカウントのメンバー）",
    "yt-music-playlist-mix: 同期用のサービストークン"]);
  assert.deepEqual(pol[0].include, [{ cloudflare_account_member: { account_id: "acc1" } }]);   // このアカウントのメンバー
  assert.deepEqual(pol[1].include, [{ service_token: { token_id: "tok1" } }]);
  assert.equal(JSON.parse(readFileSync(DEPLOYMENT, "utf8")).url, "https://yt-music-playlist-mix.me.workers.dev");
  // 2回目も作り直さない。ALLOWED_EMAILS を消したら、Worker 側の絞り込みもなくす
  r = run("finish", dir, { ALLOWED_EMAILS: "" });
  assert.equal(r.state.apps.length, 1);
  assert.equal(r.state.policies.length, 2);                                          // ポリシーも作り直さない（上書き）
  assert.equal(r.state.secrets.ALLOWED_EMAILS, undefined);
  // ID プロバイダーを読めない（トークンの権限が足りない）ときは、絞らずに警告だけ
  const st2 = JSON.parse(readFileSync(join(dir, "cf.json"), "utf8"));
  st2.noIdpPermission = true;
  writeFileSync(join(dir, "cf.json"), JSON.stringify(st2));
  r = run("finish", dir);
  assert.match(r.out, /::warning::ID プロバイダーの一覧を読めませんでした/);
  assert.deepEqual(r.state.apps[0].allowed_idps, []);
  assert.equal(r.state.apps[0].auto_redirect_to_identity, false);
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


test("Worker の名前（MIX_WORKER_NAME）：デプロイでは必須、形を確かめる", async (t) => {
  const { workerName, LOCAL_WORKER_NAME } = await import("../../domain.mjs");
  assert.equal(workerName({ MIX_WORKER_NAME: " my-mix " }), "my-mix");
  assert.equal(workerName({}), LOCAL_WORKER_NAME);
  assert.throws(() => workerName({}, { required: true }), /MIX_WORKER_NAME/);
  for (const bad of ["My-Mix", "-mix", "mix-", "mix_api", "a".repeat(64)]) {
    assert.throws(() => workerName({ MIX_WORKER_NAME: bad }), /MIX_WORKER_NAME の形/);
  }
  const dir = mkdtempSync(join(tmpdir(), "cf-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => run("prepare", dir, { MIX_WORKER_NAME: "" }), (e) => /::error::Variable MIX_WORKER_NAME/.test(e.stdout));
  assert.throws(() => run("prepare", dir, { MIX_WORKER_NAME: "Bad_Name" }), (e) => /::error::MIX_WORKER_NAME の形/.test(e.stdout));
});

test("独自ドメイン（MIX_DOMAIN）：公開先・起動確認・同期が使う URL をそろえる", async (t) => {
  const { publicTargets } = await import("../../domain.mjs");
  assert.deepEqual(publicTargets({}), { domain: null, workersDev: true, routes: [] });
  assert.deepEqual(publicTargets({ MIX_DOMAIN: "https://Mix.Example.com/" }),
    { domain: "mix.example.com", workersDev: true, routes: [{ pattern: "mix.example.com", custom_domain: true }] });
  assert.equal(publicTargets({ MIX_DOMAIN: "mix.example.com", MIX_WORKERS_DEV: "false" }).workersDev, false);
  assert.equal(publicTargets({ MIX_WORKERS_DEV: "false" }).workersDev, true);          // 独自ドメインがなければ閉じない
  assert.throws(() => publicTargets({ MIX_DOMAIN: "mix.example.com/path" }), /MIX_DOMAIN/);
  assert.throws(() => publicTargets({ MIX_DOMAIN: "x.me.workers.dev" }), /MIX_DOMAIN/);

  const dir = mkdtempSync(join(tmpdir(), "cf-"));
  const before = (() => { try { return readFileSync(DEPLOYMENT, "utf8"); } catch { return null; } })();
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    if (before === null) rmSync(DEPLOYMENT, { force: true }); else writeFileSync(DEPLOYMENT, before);
  });
  const env = { MIX_DOMAIN: "mix.example.com", MIX_WORKERS_DEV: "false" };
  let r = run("prepare", dir, env);
  assert.match(r.env, /CF_ACCESS_READINESS_ORIGIN=https:\/\/mix\.example\.com/);
  const st = JSON.parse(readFileSync(join(dir, "cf.json"), "utf8"));
  st.workers = [{ id: "w1", name: "yt-music-playlist-mix" }];
  writeFileSync(join(dir, "cf.json"), JSON.stringify(st));
  r = run("finish", dir, env);
  assert.equal(JSON.parse(readFileSync(DEPLOYMENT, "utf8")).url, "https://mix.example.com");
  assert.ok(r.state.calls.includes("PROBE https://mix.example.com/"));   // ログイン画面に送られるかも独自ドメインで
  // workers.dev を残すときは、起動確認は workers.dev（CF_ACCESS_READINESS_ORIGIN は要らない）
  const dir2 = mkdtempSync(join(tmpdir(), "cf-"));
  t.after(() => rmSync(dir2, { recursive: true, force: true }));
  r = run("prepare", dir2, { MIX_DOMAIN: "mix.example.com" });
  assert.doesNotMatch(r.env, /CF_ACCESS_READINESS_ORIGIN/);
});
