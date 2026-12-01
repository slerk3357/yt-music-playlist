#!/usr/bin/env node
// デプロイのワークフロー（.github/workflows/deploy-worker.yml）から使う、Cloudflare 側の自動設定。
// Cloudflare の API だけを使う（ダッシュボードでの手作業を減らすため）。
//
//   node scripts/cloudflare.mjs prepare   デプロイの前：起動確認用の一時サービストークンを作る（Access 設定済みのとき）
//   node scripts/cloudflare.mjs finish    デプロイの後：Access（ログインと同期用 API の素通し）・Worker のシークレット・URL の記録
//   node scripts/cloudflare.mjs cleanup   最後に必ず：一時サービストークンを消す
//
// 環境変数
//   CLOUDFLARE_API_TOKEN   デプロイ用の API トークン（必須）
//   CLOUDFLARE_ACCOUNT_ID  アカウント ID（トークンが複数のアカウントを使えるときだけ）
//   ALLOWED_EMAILS         ログインを許すメールアドレス（カンマ区切り。GitHub の Variable）
//   GITHUB_REPOSITORY / GITHUB_REPOSITORY_ID  同期用 API を許すリポジトリ（GitHub Actions が自動で渡す）
//   GITHUB_ENV / GITHUB_OUTPUT                 次の手順に値を渡す（GitHub Actions が自動で渡す）
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const API = "https://api.cloudflare.com/client/v4";
const WORKER = workerName();
const APP_NAME = `${WORKER}`;
const SYNC_APP_NAME = `${WORKER} 同期用API（Worker が GitHub の OIDC で確かめる）`;
const TEMP_TOKEN_PREFIX = `${WORKER}-deploy-check`;
// 一時サービストークンの ID を cleanup に渡す（リポジトリの外）
const STATE_FILE = join(process.env.RUNNER_TEMP || ".void", "cloudflare-deploy-state.json");

/** void.config.ts の cloudflare.name（Worker 名）。 */
function workerName() {
  const src = readFileSync(new URL("../void.config.ts", import.meta.url), "utf8");
  const m = /cloudflare:\s*\{[^}]*?name:\s*['"]([^'"]+)['"]/s.exec(src);
  if (!m) throw new Error("void.config.ts に cloudflare.name がありません");
  return m[1];
}

function fail(msg) {
  console.log(`::error::${msg}`);
  process.exit(1);
}

async function cf(method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${process.env.CLOUDFLARE_API_TOKEN}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    const why = (data.errors || []).map((e) => `${e.code}: ${e.message}`).join(" / ") || `HTTP ${res.status}`;
    const err = new Error(`${method} ${path.replace(/[0-9a-f]{32}/g, "…")} → ${why}`);
    err.status = res.status;
    throw err;
  }
  return data.result;
}

async function accountId() {
  if (process.env.CLOUDFLARE_ACCOUNT_ID) return process.env.CLOUDFLARE_ACCOUNT_ID.trim();
  const accounts = await cf("GET", "/accounts?per_page=50");
  if (accounts.length !== 1) {
    fail(`API トークンで使えるアカウントが ${accounts.length} 個あります。Secret CLOUDFLARE_ACCOUNT_ID にアカウント ID を登録してください`);
  }
  return accounts[0].id;
}

async function subdomain(acc) {
  const r = await cf("GET", `/accounts/${acc}/workers/subdomain`).catch(() => null);
  if (!r?.subdomain) {
    fail("workers.dev のサブドメインがまだありません。Cloudflare のダッシュボードで Workers & Pages を一度開き、サブドメインを決めてください");
  }
  return r.subdomain;
}

async function findWorker(acc) {
  const list = await cf("GET", `/accounts/${acc}/workers/workers?per_page=100`);
  return (list || []).find((w) => w.name === WORKER) || null;
}

async function findApp(acc, name) {
  const apps = await cf("GET", `/accounts/${acc}/access/apps?per_page=100`);
  return (apps || []).find((a) => a.name === name) || null;
}

const emails = () => String(process.env.ALLOWED_EMAILS || "").split(",").map((s) => s.trim()).filter(Boolean);

function setEnv(name, value, { secret = false } = {}) {
  if (secret) console.log(`::add-mask::${value}`);
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `${name}=${value}\n`);
}

function readState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf8"));
  } catch {
    return {};
  }
}

/** ログイン用の Access アプリの本体（Worker 単位。本番と、プレビュー（起動確認に使う）の両方を守る）。 */
function mainApp(workerId, tokenId) {
  const policies = [{
    name: "ログイン（ALLOWED_EMAILS）",
    decision: "allow",
    include: emails().map((email) => ({ email: { email } })),
    precedence: 1,
  }];
  if (tokenId) {
    policies.push({
      name: "デプロイ時の起動確認（一時サービストークン）",
      decision: "non_identity",
      include: [{ service_token: { token_id: tokenId } }],
      precedence: 2,
    });
  }
  return {
    name: APP_NAME,
    type: "self_hosted",
    destinations: [{ type: "worker", worker_id: workerId }],
    session_duration: "720h",
    app_launcher_visible: false,
    policies,
  };
}

/** 同期用 API（/api/sync/…）は Access を素通しにする（Worker が GitHub の OIDC トークンで確かめる）。 */
function syncApp(host) {
  return {
    name: SYNC_APP_NAME,
    type: "self_hosted",
    destinations: [{ type: "public", uri: `${host}/api/sync` }, { type: "public", uri: `${host}/api/sync/*` }],
    app_launcher_visible: false,
    policies: [{ name: "素通し（Worker が OIDC で確認）", decision: "bypass", include: [{ everyone: {} }], precedence: 1 }],
  };
}

async function putApp(acc, existing, body) {
  return existing
    ? cf("PUT", `/accounts/${acc}/access/apps/${existing.id}`, { ...body, id: existing.id })
    : cf("POST", `/accounts/${acc}/access/apps`, body);
}

async function prepare() {
  if (!process.env.CLOUDFLARE_API_TOKEN) fail("Secret CLOUDFLARE_API_TOKEN がありません");
  if (!emails().length) fail("Variable ALLOWED_EMAILS（ログインを許すメールアドレス）がありません");
  const acc = await accountId();
  setEnv("CLOUDFLARE_ACCOUNT_ID", acc);
  setEnv("CLOUDFLARE_WORKERS_SUBDOMAIN", await subdomain(acc));
  const worker = await findWorker(acc);
  const app = worker && (await findApp(acc, APP_NAME));
  const state = {};
  if (app) {
    // Access で守られた Worker の起動確認（Void の readiness）には Access の認証情報が要る。
    // このデプロイの間だけ使うサービストークンを作り、終わったら消す（保存しておく秘密を増やさない）
    const t = await cf("POST", `/accounts/${acc}/access/service_tokens`, {
      name: `${TEMP_TOKEN_PREFIX}-${process.env.GITHUB_RUN_ID || Date.now()}`, duration: "24h",
    });
    state.tokenId = t.id;
    await putApp(acc, app, mainApp(worker.id, t.id));
    setEnv("CF_ACCESS_CLIENT_ID", t.client_id, { secret: true });
    setEnv("CF_ACCESS_CLIENT_SECRET", t.client_secret, { secret: true });
    console.log("起動確認用の一時サービストークンを作りました（デプロイのあとに消します）");
    // Access の設定が行き渡るまで少し待つ
    await new Promise((r) => setTimeout(r, 15_000));
  } else {
    console.log("初回のデプロイです（Access の設定は、デプロイのあとに作ります）");
  }
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(state));
}

async function finish() {
  const acc = await accountId();
  const worker = await findWorker(acc);
  if (!worker) fail(`Worker「${WORKER}」が見つかりません`);
  const host = `${WORKER}.${await subdomain(acc)}.workers.dev`;

  // Worker のシークレット（Worker の中での確認に使う値。値は GitHub 側の設定から入れる）
  const secrets = {
    ALLOWED_EMAILS: emails().join(","),
    ALLOWED_REPOSITORY: process.env.GITHUB_REPOSITORY || "",
    ALLOWED_REPOSITORY_ID: process.env.GITHUB_REPOSITORY_ID || "",
  };
  for (const [name, text] of Object.entries(secrets)) {
    if (!text) fail(`${name} の値がありません`);
    await cf("PUT", `/accounts/${acc}/workers/scripts/${WORKER}/secrets`, { name, text, type: "secret_text" });
  }
  console.log(`Worker のシークレットを設定しました: ${Object.keys(secrets).join(", ")}`);

  // Access：ログイン（Worker 全体）と、同期用 API の素通し
  try {
    await putApp(acc, await findApp(acc, APP_NAME), mainApp(worker.id, null));
    await putApp(acc, await findApp(acc, SYNC_APP_NAME), syncApp(host));
  } catch (e) {
    fail(`Access を設定できませんでした: ${e.message}。Cloudflare Zero Trust をまだ始めていなければ、ダッシュボードの Zero Trust を一度開いてチーム名を決め、Free プランで始めてください。`
      + "API トークンに Access の権限があるかも確認してください（README のセットアップ）");
  }
  console.log(`Access を設定しました: ログインを許すメールアドレス ${emails().length} 件、/api/sync/ は OIDC で確認`);

  // 毎日の同期が Worker の URL を知るための記録（commit する）
  const url = `https://${host}`;
  writeFileSync(new URL("../deployment.json", import.meta.url), `${JSON.stringify({ url, worker: WORKER }, null, 2)}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `url=${url}\n`);
  console.log(`URL: ${url}`);
}

async function cleanup() {
  if (!process.env.CLOUDFLARE_API_TOKEN) return;
  const acc = await accountId();
  const { tokenId } = readState();
  // 名前で探して、このワークフローが作った一時トークンをすべて消す（前回消せなかったものも）
  const tokens = await cf("GET", `/accounts/${acc}/access/service_tokens?per_page=100`).catch(() => []);
  const ids = new Set([tokenId, ...(tokens || []).filter((t) => t.name?.startsWith(TEMP_TOKEN_PREFIX)).map((t) => t.id)].filter(Boolean));
  if (!ids.size) return;
  // 先に Access のポリシーから外す（finish が済んでいれば外れている）
  const worker = await findWorker(acc).catch(() => null);
  const app = worker && (await findApp(acc, APP_NAME).catch(() => null));
  if (app && emails().length) await putApp(acc, app, mainApp(worker.id, null)).catch((e) => console.log(`::warning::${e.message}`));
  for (const id of ids) {
    await cf("DELETE", `/accounts/${acc}/access/service_tokens/${id}`)
      .then(() => console.log("一時サービストークンを消しました"))
      .catch((e) => console.log(`::warning::一時サービストークンを消せませんでした（Zero Trust → Service Tokens で消してください）: ${e.message}`));
  }
}

const commands = { prepare, finish, cleanup };
const cmd = commands[process.argv[2]];
if (!cmd) fail(`使い方: node scripts/cloudflare.mjs ${Object.keys(commands).join("|")}`);
cmd().catch((e) => fail(`${e.message}（API トークンの権限は README のセットアップを参照）`));
