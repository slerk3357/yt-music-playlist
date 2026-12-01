// Cloudflare Access による認証の確認（Hono に依存しない部分。middleware/01.access.js から使う）。
//
// 同期用のパス（/api/sync/…）は、Access を通った同期用のサービストークン（SYNC_CLIENT_ID）であることに加えて、
// GitHub の OIDC トークンでも確かめる（src/oidc.js）。サービストークンが漏れただけでは使えない。
// Access の認証は、Access が付ける JWT（Cf-Access-Jwt-Assertion）を確かめて判断する。
// Worker 単位で Access を有効にすると ctx.access も付くが、静的ファイルを持つ Worker（この画面）では渡らない。
import { safeEqual } from "./mix.js";
import { verifyAccessJwt } from "./access-jwt.js";
import { bearerToken, verifyGithubOidc } from "./oidc.js";

/** Hono の c.executionCtx を安全に読む（ない場合 Hono は例外を投げる）。 */
export function executionCtxOf(c) {
  try {
    return c.executionCtx;
  } catch {
    return undefined;
  }
}

/** 同期用のパス（サービストークンで呼ぶ）か。 */
export const isServicePath = (path) => path === "/api/sync" || path.startsWith("/api/sync/");

/**
 * Access で認証された人・サービストークンの情報（email か common_name を持つ）を返す。認証されていなければ null。
 * 1. Cf-Access-Jwt-Assertion ヘッダーの JWT を、チームの公開鍵・AUD・期限で確かめる（src/access-jwt.js）
 * 2. なければ ctx.access.getIdentity()（静的ファイルを持たない Worker なら Workers が渡す）
 * opts.accessFetch: テスト用（公開鍵の取得）
 */
export async function accessIdentity(env, ctx, request, opts = {}) {
  const jwt = request?.headers.get("Cf-Access-Jwt-Assertion") || "";
  if (jwt && String(env.ACCESS_AUD || "").trim()) {
    try {
      return await verifyAccessJwt(jwt, { teamDomain: env.ACCESS_TEAM_DOMAIN, aud: env.ACCESS_AUD },
        opts.accessFetch ? { fetchImpl: opts.accessFetch } : {});
    } catch {
      return null;
    }
  }
  if (ctx?.access) {
    try {
      return (await ctx.access.getIdentity()) || {};
    } catch {
      return {};
    }
  }
  return null;
}

const emailOf = (id) => String(id?.email || "").toLowerCase();
const clientIdOf = (id) => (id && !id.email && typeof id.common_name === "string" && id.common_name) || "";

/**
 * リクエストを確かめる。拒否の理由（文字列）か null を返す。
 * - 画面と /api/decide：Cloudflare Access でログインした人（メールアドレスのある認証）だけ。
 * - /api/sync/…（service が true）：毎日の同期だけ。次の両方を満たすこと。
 *   1. Access が通した、同期用のサービストークン（Client ID が SYNC_CLIENT_ID）
 *   2. GitHub の OIDC トークン（Authorization: Bearer。決めたリポジトリの main の sync.yml から）
 * env: { ALLOWED_EMAILS, SYNC_CLIENT_ID, ALLOWED_REPOSITORY, ALLOWED_REPOSITORY_ID, ACCESS_TEAM_DOMAIN, ACCESS_AUD }
 * opts: { remember, fetchImpl（OIDC）, accessFetch（Access）, now }
 * 確かめた結果は { denied, identity } で返す。
 */
export async function authorize(env, ctx, service = false, request = null, opts = {}) {
  const identity = await accessIdentity(env, ctx, request, opts);
  if (!identity) return { denied: "Cloudflare Access によるログインが必要です（Worker の Access 設定を確認してください）" };
  if (service) {
    const expected = String(env.SYNC_CLIENT_ID || "").trim();
    if (!expected) return { denied: "SYNC_CLIENT_ID（同期用サービストークンの Client ID）が設定されていません" };
    const got = clientIdOf(identity);
    if (!(got && safeEqual(got, expected))) return { denied: "同期用のサービストークンではありません" };
    const token = bearerToken(request);
    if (!token) return { denied: "GitHub Actions の OIDC トークンがありません" };
    try {
      await verifyGithubOidc(token, {
        repository: String(env.ALLOWED_REPOSITORY || "").trim(),
        repositoryId: String(env.ALLOWED_REPOSITORY_ID || "").trim(),
        audience: new URL(request.url).origin,
      }, opts);
      return { denied: null, identity };
    } catch (e) {
      return { denied: `OIDC トークンを確かめられませんでした: ${e.message}` };
    }
  }
  const email = emailOf(identity);
  if (!email) return { denied: "ログインした人だけが使えます（サービストークンでは使えません）" };
  const allowed = String(env.ALLOWED_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (allowed.length && !allowed.includes(email)) return { denied: "このアカウントでは利用できません" };
  return { denied: null, identity, email };
}
