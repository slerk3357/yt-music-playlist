// Cloudflare Access が付ける JWT（Cf-Access-Jwt-Assertion ヘッダー）を確かめる。
// 静的ファイル（画面の JS・CSS）を持つ Worker では、Access の情報（ctx.access）が Worker に渡らないため、
// Cloudflare のドキュメントのとおり、このヘッダーの署名・宛先（AUD）・期限を自分で確かめる。
//   ACCESS_TEAM_DOMAIN : Zero Trust のチームのドメイン（例 my-team.cloudflareaccess.com）
//   ACCESS_AUD         : Access アプリの AUD タグ
// どちらもデプロイのワークフロー（worker/scripts/cloudflare.mjs）が Worker のシークレットに入れる。
import { checkTime, verifyRs256 } from "./oidc.js";

const host = (s) => String(s || "").trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");

/** 確かめたクレーム（email があればログインした人、common_name があればサービストークン）を返す。だめなら Error。 */
export async function verifyAccessJwt(jwt, cfg, { now = Math.floor(Date.now() / 1000), fetchImpl = fetch } = {}) {
  const aud = String(cfg.aud || "").trim();
  if (!aud) throw new Error("not configured");
  // チームのドメインが分からないときは、JWT の発行元（*.cloudflareaccess.com）の公開鍵で確かめる。
  // AUD はこのアプリにだけ Cloudflare が割り当てる値なので、ほかのチームの JWT は AUD の確認で拒める
  let team = host(cfg.teamDomain);
  if (!team) {
    try {
      team = host(JSON.parse(atob(String(jwt).split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).iss);
    } catch {
      throw new Error("malformed token");
    }
  }
  if (!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(team)) throw new Error("team domain");
  const issuer = `https://${team}`;
  const claims = await verifyRs256(jwt, `${issuer}/cdn-cgi/access/certs`, { now, fetchImpl });
  if (claims.iss !== issuer) throw new Error("issuer");
  checkTime(claims, aud, now);
  return claims;
}
