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
//   ALLOWED_EMAILS         （任意）さらに絞るメールアドレス（カンマ区切り。GitHub の Variable）。
//                          ログインできるのは、もともとこの Cloudflare アカウントのメンバーだけ
//   CF_ACCESS_CLIENT_ID    同期用のサービストークンの Client ID（GitHub の Secret。手で作ったもの）
//   MIX_DOMAIN / MIX_WORKERS_DEV  独自ドメインと、workers.dev を閉じるか（GitHub の Variable。domain.mjs）
//   GITHUB_REPOSITORY / GITHUB_REPOSITORY_ID  同期用 API を許すリポジトリ（GitHub Actions が自動で渡す）
//   GITHUB_ENV / GITHUB_OUTPUT                 次の手順に値を渡す（GitHub Actions が自動で渡す）
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { publicTargets } from "../domain.mjs";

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

function targets() {
  try {
    return publicTargets();
  } catch (e) {
    return fail(e.message);
  }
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
 * - ログイン：この Cloudflare アカウントのメンバー（Cloudflare アカウントでログイン）。
 *   ALLOWED_EMAILS があれば、そのアドレスに限る（Access と Worker の両方で）
 * - 同期用のサービストークン：毎日の同期（/api/sync/…）と、デプロイ時の起動確認に使う。
 *   Worker は、このトークンでは画面や「追加」「却下」を使わせない（メールアドレスのある認証だけ）。
 *   /api/sync/… は、さらに GitHub の OIDC トークンでも確かめる。
 */
// ポリシーは、アカウントに1つずつ置く「再利用できるポリシー」にする（アプリの中に置くポリシーは、ダッシュボードで「レガシー」）。
// ほかのアプリのポリシーと見分けられるよう、名前に Worker の名前を付ける
const LOGIN_POLICY = `${WORKER}: ログイン（この Cloudflare アカウントのメンバー）`;
const SYNC_POLICY = `${WORKER}: 同期用のサービストークン`;
// 以前、アプリの中に作っていた（レガシーの）ポリシーの名前
const LEGACY_POLICY_NAMES = ["ログイン（この Cloudflare アカウントのメンバー）", "同期用のサービストークン"];

function policyBodies(acc, tokenId) {
  // ALLOWED_EMAILS による絞り込みは Worker 側で行う（Access ではアカウントのメンバーかどうかだけを見る）
  return [
    { name: LOGIN_POLICY, decision: "allow", include: [{ cloudflare_account_member: { account_id: acc } }] },
    { name: SYNC_POLICY, decision: "non_identity", include: [{ service_token: { token_id: tokenId } }] },
  ];
}

/** 再利用できるポリシーを名前で探して、作るか上書きする。ID を返す。 */
async function ensurePolicies(acc, bodies) {
  const existing = (await cf("GET", `/accounts/${acc}/access/policies?per_page=100`)) || [];
  const ids = [];
  for (const body of bodies) {
    const found = existing.find((p) => p.name === body.name && p.reusable !== false);
    const saved = found
      ? await cf("PUT", `/accounts/${acc}/access/policies/${found.id}`, body)
      : await cf("POST", `/accounts/${acc}/access/policies`, body);
    ids.push(saved?.id || found?.id);
  }
  return ids;
}

/**
 * ログインに使う ID プロバイダー：「Cloudflare」（Cloudflare アカウントでのログイン。type cloudflare）だけ。
 * 読むには API トークンに「Access: Organizations, Identity Providers, and Groups Read」が要る。
 * 読めない・ないときは null（すべての ID プロバイダーを受け入れたまま。警告を出す）。
 */
async function cloudflareIdp(acc) {
  let list;
  try {
    list = (await cf("GET", `/accounts/${acc}/access/identity_providers?per_page=100`)) || [];
  } catch (e) {
    console.log(`::warning::ID プロバイダーの一覧を読めませんでした（${e.message}）。API トークンに「Access: Organizations, Identity Providers, and Groups Read」を足してください。`
      + "それまでは、ログイン方法を「Cloudflare」だけに絞らず、インスタント認証も使いません");
    return null;
  }
  const idp = list.find((p) => p.type === "cloudflare");
  if (!idp) {
    console.log("::warning::ID プロバイダー「Cloudflare」がありません。Zero Trust → Integrations → Identity providers で「Cloudflare」を追加してください。"
      + "それまでは、ログイン方法を絞らず、インスタント認証も使いません");
    return null;
  }
  return idp;
}

function mainApp(workerId, policyIds, idp) {
  return {
    name: APP_NAME,
    type: "self_hosted",
    destinations: [{ type: "worker", worker_id: workerId }],
    session_duration: "720h",
    app_launcher_visible: false,
    // 再利用できるポリシーを ID で付ける（precedence は評価の順）
    policies: policyIds.map((id, i) => ({ id, precedence: i + 1 })),
    // ログイン方法は「Cloudflare」だけ。1つだけなので、選ぶ画面を出さずにそのログインへ進む（インスタント認証）
    ...(idp ? { allowed_idps: [idp.id], auto_redirect_to_identity: true } : { allowed_idps: [], auto_redirect_to_identity: false }),
  };
}

/** アプリに残っている、以前の（アプリの中に作った・レガシーの）ポリシーを消す。 */
async function removeLegacyPolicies(acc, appId) {
  const list = (await cf("GET", `/accounts/${acc}/access/apps/${appId}/policies`).catch(() => [])) || [];
  let n = 0;
  for (const p of list) {
    if (p.reusable === true || !LEGACY_POLICY_NAMES.includes(p.name)) continue;
    await cf("DELETE", `/accounts/${acc}/access/apps/${appId}/policies/${p.id}`).catch(() => null);
    n++;
  }
  if (n) console.log(`以前のアプリ単位の（レガシーの）ポリシーを ${n} 件消しました`);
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
  // workers.dev を閉じるときは、独自ドメインで起動確認をする（Access の認証情報をそこへ送ってよいと Void に伝える）
  const t = targets();
  if (t.domain && !t.workersDev) setEnv("CF_ACCESS_READINESS_ORIGIN", `https://${t.domain}`);
  if (t.domain) console.log(`独自ドメイン: ${t.domain}${t.workersDev ? "（workers.dev も使う）" : "（workers.dev は閉じる）"}`);
  await syncTokenId(acc);
}

async function finish() {
  const acc = await accountId();
  const worker = await findWorker(acc);
  if (!worker) fail(`Worker「${WORKER}」が見つかりません`);
  // 同期が使う URL（OIDC の宛先にもなる）は、独自ドメインがあればそちら
  const t = targets();
  const host = t.domain || `${WORKER}.${await subdomain(acc)}.workers.dev`;

  checkInputs();
  const tokenId = await syncTokenId(acc);

  // Access：ログインと同期用のサービストークン（Worker 全体。/api/sync/ も Access の内側）
  let app;
  let idp = null;
  try {
    const policyIds = await ensurePolicies(acc, policyBodies(acc, tokenId));
    idp = await cloudflareIdp(acc);
    app = await putApp(acc, await findApp(acc, APP_NAME), mainApp(worker.id, policyIds, idp));
    await removeLegacyPolicies(acc, app.id);
    const old = await findApp(acc, OLD_SYNC_APP_NAME);
    if (old) await cf("DELETE", `/accounts/${acc}/access/apps/${old.id}`);
  } catch (e) {
    fail(`Access を設定できませんでした: ${e.message}。Cloudflare Zero Trust をまだ始めていなければ、ダッシュボードの Zero Trust を一度開いてチーム名を決め、Free プランで始めてください。`
      + "API トークンに Access の権限があるかも確認してください（README のセットアップ）");
  }
  console.log(`Access を設定しました: ログインはこのアカウントのメンバー${emails().length ? `（さらに Worker で ${emails().length} 件のアドレスに限る）` : ""}、同期用のサービストークン 1 件`
    + (idp ? `。ログイン方法は「${idp.name}」だけ（インスタント認証）` : ""));
  // Access の JWT を Worker が確かめるための値（静的ファイルを持つ Worker には ctx.access が渡らないため）
  const team = await cf("GET", `/accounts/${acc}/access/organizations`).then((o) => o?.auth_domain || "").catch(() => "");
  if (!team) console.log("::warning::Zero Trust のチームのドメインを読めませんでした（Worker は JWT の発行元から判断します）");

  // Worker のシークレット（Worker の中での確認に使う値。値は GitHub 側の設定と Access から入れる）
  const secrets = {
    SYNC_CLIENT_ID: syncClientId(),
    ALLOWED_REPOSITORY: process.env.GITHUB_REPOSITORY || "",
    ALLOWED_REPOSITORY_ID: process.env.GITHUB_REPOSITORY_ID || "",
    ACCESS_AUD: app?.aud || "",
  };
  if (team) secrets.ACCESS_TEAM_DOMAIN = team;
  // ALLOWED_EMAILS がなければ、アカウントのメンバーなら誰でも使える（Worker 側の追加の絞り込みなし）
  if (emails().length) secrets.ALLOWED_EMAILS = emails().join(",");
  else await cf("DELETE", `/accounts/${acc}/workers/scripts/${WORKER}/secrets/ALLOWED_EMAILS`).catch(() => null);
  // 一時リストを代わりに作る Apps Script（gas-temp-list/）。なければ Worker だけで作る
  const tempListUrl = String(process.env.TEMP_LIST_URL || "").trim();
  if (tempListUrl) {
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(tempListUrl)) {
      fail("TEMP_LIST_URL は Apps Script のウェブアプリの URL（https://script.google.com/macros/s/…/exec）にしてください");
    }
    secrets.TEMP_LIST_URL = tempListUrl;
  } else {
    await cf("DELETE", `/accounts/${acc}/workers/scripts/${WORKER}/secrets/TEMP_LIST_URL`).catch(() => null);
  }
  for (const [name, text] of Object.entries(secrets)) {
    if (!text) fail(`${name} の値がありません`);
    await cf("PUT", `/accounts/${acc}/workers/scripts/${WORKER}/secrets`, { name, text, type: "secret_text" });
  }
  console.log(`Worker のシークレットを設定しました: ${Object.keys(secrets).join(", ")}`);

  // Access が効いているか確かめる（ログインしていないリクエストが、Access のログイン画面へ送られること）
  await checkProtected(`https://${host}/`);

  // 毎日の同期が Worker の URL を知るための記録（commit する）
  const url = `https://${host}`;
  writeFileSync(new URL("../deployment.json", import.meta.url), `${JSON.stringify({ url, worker: WORKER }, null, 2)}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `url=${url}\n`);
  console.log(`URL: ${url}`);
}

/** ログインしていないリクエストが Access に止められるかを確かめる（設定が行き渡るまで少し待つ）。 */
async function checkProtected(url) {
  for (let i = 0; i < 6; i++) {
    const res = await fetch(url, { redirect: "manual" }).catch(() => null);
    const loc = res?.headers.get("location") || "";
    if (res && ((res.status >= 300 && res.status < 400 && /cloudflareaccess\.com|\/cdn-cgi\/access\//.test(loc)) || res.status === 401)) {
      console.log("Access が効いていることを確かめました（ログインしていないと、ログイン画面に送られます）");
      return;
    }
    if (process.env.CF_CHECK_WAIT !== "0") await new Promise((r) => setTimeout(r, 10_000));
  }
  console.log(`::warning::${url} を開いてもログイン画面に送られません。Zero Trust → Access controls → Applications に「${APP_NAME}」があり、`
    + "対象（Destinations）が Worker になっているかを確認してください。ログイン方法に Cloudflare アカウントがない場合は、"
    + "Zero Trust → Integrations → Identity providers で「Cloudflare」を追加してください");
}

const commands = { prepare, finish };
const cmd = commands[process.argv[2]];
if (!cmd) fail(`使い方: node scripts/cloudflare.mjs ${Object.keys(commands).join("|")}`);
cmd().catch((e) => fail(`${e.message}（API トークンの権限は README のセットアップを参照）`));
