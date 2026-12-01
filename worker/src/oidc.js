// 毎日の同期（GitHub Actions）からの呼び出しを、GitHub の OIDC トークンで確かめる。
// Apps Script（gas/Code.gs）と同じ確認をする。保存しておく秘密はない。
//
// 同期は、Access を通るためのサービストークン（CF-Access-Client-Id/Secret）に加えて、
// Authorization: Bearer <OIDC トークン> を付けて /api/sync/… を呼ぶ。トークンの宛先（aud）は Worker のオリジン
// （https://<Worker>.<サブドメイン>.workers.dev）。サービストークンが漏れても、これがなければ使えない。

export const OIDC_ISSUER = "https://token.actions.githubusercontent.com";
const JWKS_URL = `${OIDC_ISSUER}/.well-known/jwks`;
export const ALLOWED_REF = "refs/heads/main";
// 決定を読み書きするのは毎日の同期だけ
export const ALLOWED_WORKFLOWS = [".github/workflows/sync.yml"];
const CLOCK_SKEW_SECONDS = 60;

const enc = new TextEncoder();

function b64urlBytes(s) {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

/** 公開鍵（JWKS の URL ごとに kid → JWK）。Worker の実行環境ごとに1時間覚え、見つからない kid なら取り直す（1分に1回まで）。 */
const jwksCache = new Map();
async function publicKey(jwksUrl, kid, fetchImpl, nowMs) {
  let c = jwksCache.get(jwksUrl);
  const stale = !c || nowMs - c.at > 3600_000;
  const missing = c && !c.keys.has(kid) && nowMs - c.at > 60_000;
  if (stale || missing) {
    const res = await fetchImpl(jwksUrl, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`jwks ${res.status}`);
    const body = await res.json();
    c = { at: nowMs, keys: new Map((body.keys || []).map((k) => [k.kid, k])) };
    jwksCache.set(jwksUrl, c);
  }
  const jwk = c.keys.get(kid);
  if (!jwk || jwk.kty !== "RSA") throw new Error("unknown key");
  return jwk;
}

/** テスト用：公開鍵の覚えをなくす。 */
export function resetJwksCache() {
  jwksCache.clear();
}

/** RS256 の JWT の署名を、jwksUrl の公開鍵で確かめてクレームを返す（クレームの中身はまだ確かめない）。 */
export async function verifyRs256(jwt, jwksUrl, { now = Math.floor(Date.now() / 1000), fetchImpl = fetch } = {}) {
  const parts = String(jwt || "").split(".");
  if (parts.length !== 3 || !parts.every((p) => /^[A-Za-z0-9_-]+$/.test(p))) throw new Error("malformed token");
  const header = b64urlJson(parts[0]);
  const claims = b64urlJson(parts[1]);
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new Error("unsupported alg");
  const jwk = await publicKey(jwksUrl, header.kid, fetchImpl, now * 1000);
  const key = await crypto.subtle.importKey(
    "jwk", { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"],
  );
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlBytes(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new Error("bad signature");
  return claims;
}

/** 宛先・期限の確認（共通）。 */
export function checkTime(claims, aud, now) {
  const audOk = Array.isArray(claims.aud) ? claims.aud.includes(aud) : claims.aud === aud;
  if (!audOk) throw new Error("audience");
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_SECONDS < now) throw new Error("expired");
  if (typeof claims.nbf === "number" && claims.nbf - CLOCK_SKEW_SECONDS > now) throw new Error("not yet valid");
  if (typeof claims.iat === "number" && claims.iat - CLOCK_SKEW_SECONDS > now) throw new Error("issued in future");
}

/**
 * GitHub Actions の OIDC トークンを確かめ、クレームを返す。だめなら Error を投げる。
 * cfg: { repository, repositoryId, audience }
 * opts: { now（秒）, fetchImpl, remember(jti, exp) → 初めてなら true / 使い回しなら false }
 */
export async function verifyGithubOidc(jwt, cfg, { now = Math.floor(Date.now() / 1000), fetchImpl = fetch, remember } = {}) {
  if (!cfg.repository || !cfg.repositoryId) throw new Error("not configured");
  const claims = await verifyRs256(jwt, JWKS_URL, { now, fetchImpl });
  if (claims.iss !== OIDC_ISSUER) throw new Error("issuer");
  checkTime(claims, cfg.audience, now);

  if (claims.repository !== cfg.repository) throw new Error("repository");
  if (String(claims.repository_id) !== String(cfg.repositoryId)) throw new Error("repository id");
  if (claims.ref !== ALLOWED_REF) throw new Error("ref");
  const allowed = ALLOWED_WORKFLOWS.map((w) => `${cfg.repository}/${w}@${ALLOWED_REF}`);
  if (!allowed.includes(claims.workflow_ref)) throw new Error("workflow");
  if (claims.runner_environment !== "github-hosted") throw new Error("runner");

  // 同じトークンの使い回しを拒む（期限まで覚えておく）
  if (typeof claims.jti !== "string" || !claims.jti) throw new Error("jti");
  if (remember && !(await remember(claims.jti, claims.exp + CLOCK_SKEW_SECONDS))) throw new Error("replayed");
  return claims;
}

/** Authorization: Bearer … からトークンを取り出す。 */
export function bearerToken(request) {
  const m = /^Bearer\s+(\S+)$/i.exec(request?.headers.get("Authorization") || "");
  return m ? m[1] : "";
}
