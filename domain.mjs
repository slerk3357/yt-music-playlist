// ミックスAPIの Worker の名前と公開先（void.config.ts とデプロイのスクリプトの両方から使う）。
// どちらも GitHub の Variable で指定する（公開リポジトリに実際の名前やドメイン名を書かないため）。
//   MIX_WORKER_NAME  Worker の名前（必須。英小文字・数字・ハイフン、63文字まで）。変えると別の Worker として新しく作られる
//   MIX_DOMAIN       独自ドメイン（例 mix.example.com）。Cloudflare に登録してあるゾーンのもの。空なら workers.dev だけ
//   MIX_WORKERS_DEV  "false" なら workers.dev の URL を閉じる（独自ドメインがあるときだけ）

// 手元（npm run dev・build）で MIX_WORKER_NAME がないときの名前。デプロイでは使わない
export const LOCAL_WORKER_NAME = "ytpl-mix-local";

/** Worker の名前として使える形か（英小文字・数字・ハイフン。先頭と末尾は英数字、63文字まで）。 */
export function validWorkerName(s) {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s);
}

/**
 * Worker の名前（Variable MIX_WORKER_NAME）。required なら、ないときはエラー（デプロイ）。
 * そうでなければ、ないときは手元用の名前。
 */
export function workerName(env = process.env, { required = false } = {}) {
  const name = String(env.MIX_WORKER_NAME || "").trim();
  if (!name) {
    if (required) throw new Error("Variable MIX_WORKER_NAME（Worker の名前）がありません");
    return LOCAL_WORKER_NAME;
  }
  if (!validWorkerName(name)) {
    throw new Error(`MIX_WORKER_NAME の形が正しくありません（英小文字・数字・ハイフン、63文字まで）: ${name}`);
  }
  return name;
}

/** 正しい形のホスト名か（スキームやパスは付けない）。 */
export function validDomain(s) {
  return /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(s) && !s.endsWith(".workers.dev");
}

/** 環境変数から公開先を決める。 */
export function publicTargets(env = process.env) {
  const domain = String(env.MIX_DOMAIN || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (domain && !validDomain(domain)) throw new Error(`MIX_DOMAIN の形が正しくありません: ${domain}`);
  const workersDev = !domain || String(env.MIX_WORKERS_DEV || "").trim().toLowerCase() !== "false";
  return {
    domain: domain || null,
    workersDev,
    routes: domain ? [{ pattern: domain, custom_domain: true }] : [],
  };
}
