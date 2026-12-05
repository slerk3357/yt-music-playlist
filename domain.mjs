// ミックスAPIの公開先（void.config.ts とデプロイのスクリプトの両方から使う）。
// 独自ドメインは GitHub の Variable で指定する（公開リポジトリに実際のドメイン名を書かないため）。
//   MIX_DOMAIN       独自ドメイン（例 mix.example.com）。Cloudflare に登録してあるゾーンのもの。空なら workers.dev だけ
//   MIX_WORKERS_DEV  "false" なら workers.dev の URL を閉じる（独自ドメインがあるときだけ）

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
