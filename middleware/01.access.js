// 認証（src/middleware.js）。画面は Cloudflare Access のログイン、同期用 API はサービストークン＋GitHub の OIDC。
import { defineMiddleware } from 'void';
import { env } from 'void/env';
import { d1RememberJti } from '../src/d1-repo.js';
import { accessMiddleware } from '../src/middleware.js';

export default defineMiddleware(
  accessMiddleware(() => ({
    ALLOWED_EMAILS: env.ALLOWED_EMAILS,
    SYNC_CLIENT_ID: env.SYNC_CLIENT_ID,
    ACCESS_TEAM_DOMAIN: env.ACCESS_TEAM_DOMAIN,
    ACCESS_AUD: env.ACCESS_AUD,
    ALLOWED_REPOSITORY: env.ALLOWED_REPOSITORY,
    ALLOWED_REPOSITORY_ID: env.ALLOWED_REPOSITORY_ID,
    remember: d1RememberJti,
  })),
);
