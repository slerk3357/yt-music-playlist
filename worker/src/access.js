// Cloudflare Access による認証の確認（Hono に依存しない部分。middleware/01.access.js から使う）。
//
// 同期用のパス（/api/sync/…）は GitHub の OIDC トークンで確かめる（src/oidc.js）。
// Worker 単位で Access を有効にすると、Workers の実行コンテキスト（ctx）に ctx.access が付く
// （Void はこの ctx をそのまま Hono の c.executionCtx に渡す）。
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
 * リクエストを確かめる。拒否の理由（文字列）か null を返す。
 * - 画面と /api/decide：Cloudflare Access でログインした人（メールアドレスのある認証）だけ。
 *   Worker 単位で Access を有効にすると ctx.access が渡される（認証されていなければ undefined）。
 * - /api/sync/…（service が true）：毎日の同期だけ。GitHub の OIDC トークンで確かめる（src/oidc.js）。
 *   このパスは Access を素通しにしてあるので、ctx.access は見ない。
 * env: { ALLOWED_EMAILS, ALLOWED_REPOSITORY, ALLOWED_REPOSITORY_ID }
 * opts: { remember, fetchImpl, now }（src/oidc.js に渡す）
 */
export async function authorize(env, ctx, service = false, request = null, opts = {}) {
  if (service) {
    const token = bearerToken(request);
    if (!token) return "GitHub Actions の OIDC トークンがありません";
    try {
      await verifyGithubOidc(token, {
        repository: String(env.ALLOWED_REPOSITORY || "").trim(),
        repositoryId: String(env.ALLOWED_REPOSITORY_ID || "").trim(),
        audience: new URL(request.url).origin,
      }, opts);
      return null;
    } catch (e) {
      return `OIDC トークンを確かめられませんでした: ${e.message}`;
    }
  }
  if (!ctx?.access) return "Cloudflare Access によるログインが必要です（Worker の Access 設定を確認してください）";
  const email = await identityEmail(ctx);
  if (!email) return "ログインした人だけが使えます（サービストークンでは使えません）";
  const allowed = String(env.ALLOWED_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (allowed.length === 0) return null;
  return allowed.includes(email) ? null : "このアカウントでは利用できません";
}

export async function identityEmail(ctx) {
  try {
    return String((await ctx?.access?.getIdentity())?.email || "").toLowerCase();
  } catch {
    return "";
  }
}

