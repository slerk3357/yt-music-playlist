// サーバーで使う値。デプロイのワークフロー（.github/workflows/deploy-worker.yml）が Worker のシークレットとして入れる
// （手で入れるなら `npx void secret put <名前>`、または Cloudflare のダッシュボードの Settings → Variables and Secrets）。
import { defineEnv, string } from 'void/env';

export default defineEnv({
  // 使ってよいアカウントのメールアドレス（カンマ区切り）。Access のポリシーに加えた二重の確認
  ALLOWED_EMAILS: string().optional(),
  // Cloudflare Access の JWT を確かめるための値（Zero Trust のチームのドメインと、Access アプリの AUD タグ）
  ACCESS_TEAM_DOMAIN: string().optional(),
  ACCESS_AUD: string().optional(),
  // 毎日の同期に使う Cloudflare Access のサービストークンの Client ID（/api/sync/… をこのトークンだけに許す）
  SYNC_CLIENT_ID: string().optional(),
  // 同期用 API（/api/sync/…）を呼べる GitHub リポジトリ（持ち主/名前）と、その数字の ID。OIDC トークンで確かめる
  ALLOWED_REPOSITORY: string().optional(),
  ALLOWED_REPOSITORY_ID: string().optional(),
  // 一時リストを代わりに作る Apps Script のウェブアプリの URL（gas-temp-list/）。Worker からはロボット確認で止められることがあるため
  TEMP_LIST_URL: string().optional(),
});
