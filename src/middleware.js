// ミドルウェアの中身（middleware/ から使う。テストでは同じものを Hono に載せる）。
import { authorize, executionCtxOf, isServicePath } from "./access.js";
import { text } from "./app.js";

/**
 * Cloudflare Access で認証されたリクエストだけを通す。
 * 画面と /api/decide はログインした人（メールアドレスのある認証）だけ、
 * /api/sync/… は毎日の同期（同期用のサービストークン＋GitHub の OIDC）だけ。
 * settings(c) は { ALLOWED_EMAILS, SYNC_CLIENT_ID, ALLOWED_REPOSITORY, ALLOWED_REPOSITORY_ID, ACCESS_TEAM_DOMAIN, ACCESS_AUD,
 * remember } を返す。
 * Void の内部用のパス（/__void…。デプロイ時の起動確認など）は対象外。
 */
export function accessMiddleware(settings) {
  return async (c, next) => {
    if (c.req.path.startsWith("/__void")) return next();
    const service = isServicePath(c.req.path);
    const ctx = executionCtxOf(c);
    const st = settings(c);
    const r = await authorize(st, ctx, service, c.req.raw,
      { remember: st.remember, fetchImpl: st.fetchImpl, accessFetch: st.accessFetch });
    if (r.denied) return text(r.denied, 403);
    if (!service) c.set("email", r.email);
    return next();
  };
}

/**
 * ルートで使うデータ（c.get("data")）と、決定の保存先（c.get("decisions")）を用意する。
 * settings() の TEMP_LIST_URL は、一時リストを代わりに作る Apps Script のウェブアプリ（c.get("tempListUrl")）。
 */
export function contextMiddleware(data, decisions, settings = () => ({})) {
  return async (c, next) => {
    c.set("data", data);
    c.set("decisions", decisions());
    const url = settings().TEMP_LIST_URL;
    if (url) c.set("tempListUrl", url);
    return next();
  };
}
