#!/usr/bin/env node
// デプロイのワークフロー（.github/workflows/deploy-worker.yml）から使う、Cloudflare 側の自動設定。
// Cloudflare の API だけを使う（ダッシュボードでの手作業を減らすため）。
//
//   node scripts/cloudflare.mjs prepare   デプロイの前：アカウント ID・workers.dev のサブドメインを調べ、設定を確かめる
//   node scripts/cloudflare.mjs finish    デプロイの後：Access（ログイン・同期用サービストークン）・Worker のシークレット・URL の記録
//
// 環境変数
//   CLOUDFLARE_API_TOKEN   デプロイ用の API トークン（必須）
//   CLOUDFLARE_ACCOUNT_ID  アカウント ID（トークンが複数のアカウントを使えるときだけ）
//   ALLOWED_EMAILS         ログインを許すメールアドレス（カンマ区切り。GitHub の Variable）
//   CF_ACCESS_CLIENT_ID    同期用のサービストークンの Client ID（GitHub の Secret。手で作ったもの）
//   GITHUB_REPOSITORY / GITHUB_REPOSITORY_ID  同期用 API を許すリポジトリ（GitHub Actions が自動で渡す）
//   GITHUB_ENV / GITHUB_OUTPUT                 次の手順に値を渡す（GitHub Actions が自動で渡す）
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const API = "https://api.cloudflare.com/client/v4";
const WORKER = workerName();
const APP_NAME = `${WORKER}`;
// 以前の版が作った「/api/sync/ の素通し」のアプリ（あれば消す）
const OLD_SYNC_APP_NAME = `${WORKER} 同期用API（Worker が GitHub の OIDC で確かめる）`;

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
const syncClientId = () => String(process.env.CF_ACCESS_CLIENT_ID || "").trim();

function setEnv(name, value) {
  if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `${name}=${value}\n`);
}

function checkInputs() {
  if (!process.env.CLOUDFLARE_API_TOKEN) fail("Secret CLOUDFLARE_API_TOKEN がありません");
  if (!emails().length) fail("Variable ALLOWED_EMAILS（ログインを許すメールアドレス）がありません");
  if (!syncClientId() || !process.env.CF_ACCESS_CLIENT_SECRET) {
    fail("Secret CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET（同期用のサービストークン）がありません（README のセットアップ 3）");
  }
}

/** 同期用のサービストークン（手で作ったもの）の ID を、Client ID から探す。 */
async function syncTokenId(acc) {
  const tokens = await cf("GET", `/accounts/${acc}/access/service_tokens?per_page=100`);
  const t = (tokens || []).find((x) => x.client_id === syncClientId());
  if (!t) fail("Secret CF_ACCESS_CLIENT_ID のサービストークンが Zero Trust に見つかりません（作り直した場合は Secret も更新してください）");
  return t.id;
}

/**
 * Access アプリ（Worker 単位。本番とプレビューの両方を守る）。
 * - ログイン：ALLOWED_EMAILS のアドレスだけ
 * - 同期用のサービストークン：毎日の同期（/api/sync/…）と、デプロイ時の起動確認に使う。
 *   Worker は、このトークンでは画面や「追加」「却下」を使わせない（メールアドレスのある認証だけ）。
 *   /api/sync/… は、さらに GitHub の OIDC トークンでも確かめる。
 */
function mainApp(workerId, tokenId) {
  return {
    name: APP_NAME,
    type: "self_hosted",
    destinations: [{ type: "worker", worker_id: workerId }],
    session_duration: "720h",
    app_launcher_visible: false,
    policies: [
      { name: "ログイン（ALLOWED_EMAILS）", decision: "allow", include: emails().map((email) => ({ email: { email } })), precedence: 1 },
      { name: "同期用のサービストークン", decision: "non_identity", include: [{ service_token: { token_id: tokenId } }], precedence: 2 },
    ],
  };
}

async function putApp(acc, existing, body) {
  return existing
    ? cf("PUT", `/accounts/${acc}/access/apps/${existing.id}`, { ...body, id: existing.id })
    : cf("POST", `/accounts/${acc}/access/apps`, body);
}

async function prepare() {
  checkInputs();
  const acc = await accountId();
  // void deploy に渡す（起動確認の URL を作るのに使う）
  setEnv("CLOUDFLARE_ACCOUNT_ID", acc);
  setEnv("CLOUDFLARE_WORKERS_SUBDOMAIN", await subdomain(acc));
  await syncTokenId(acc);
}

async function finish() {
  const acc = await accountId();
  const worker = await findWorker(acc);
  if (!worker) fail(`Worker「${WORKER}」が見つかりません`);
  const host = `${WORKER}.${await subdomain(acc)}.workers.dev`;

  // Worker のシークレット（Worker の中での確認に使う値。値は GitHub 側の設定から入れる）
  checkInputs();
  const tokenId = await syncTokenId(acc);
  const secrets = {
    ALLOWED_EMAILS: emails().join(","),
    SYNC_CLIENT_ID: syncClientId(),
    ALLOWED_REPOSITORY: process.env.GITHUB_REPOSITORY || "",
    ALLOWED_REPOSITORY_ID: process.env.GITHUB_REPOSITORY_ID || "",
  };
  for (const [name, text] of Object.entries(secrets)) {
    if (!text) fail(`${name} の値がありません`);
    await cf("PUT", `/accounts/${acc}/workers/scripts/${WORKER}/secrets`, { name, text, type: "secret_text" });
  }
  console.log(`Worker のシークレットを設定しました: ${Object.keys(secrets).join(", ")}`);

  // Access：ログインと同期用のサービストークン（Worker 全体。/api/sync/ も Access の内側）
  try {
    await putApp(acc, await findApp(acc, APP_NAME), mainApp(worker.id, tokenId));
    const old = await findApp(acc, OLD_SYNC_APP_NAME);
    if (old) await cf("DELETE", `/accounts/${acc}/access/apps/${old.id}`);
  } catch (e) {
    fail(`Access を設定できませんでした: ${e.message}。Cloudflare Zero Trust をまだ始めていなければ、ダッシュボードの Zero Trust を一度開いてチーム名を決め、Free プランで始めてください。`
      + "API トークンに Access の権限があるかも確認してください（README のセットアップ）");
  }
  console.log(`Access を設定しました: ログインを許すメールアドレス ${emails().length} 件、同期用のサービストークン 1 件`);

  // 毎日の同期が Worker の URL を知るための記録（commit する）
  const url = `https://${host}`;
  writeFileSync(new URL("../deployment.json", import.meta.url), `${JSON.stringify({ url, worker: WORKER }, null, 2)}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `url=${url}\n`);
  console.log(`URL: ${url}`);
}

const commands = { prepare, finish };
const cmd = commands[process.argv[2]];
if (!cmd) fail(`使い方: node scripts/cloudflare.mjs ${Object.keys(commands).join("|")}`);
cmd().catch((e) => fail(`${e.message}（API トークンの権限は README のセットアップを参照）`));
