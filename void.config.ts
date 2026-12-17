// Void の設定。デプロイは GitHub Actions の `void deploy`（.github/workflows/deploy-worker.yml）。
// Worker の名前は GitHub の Variable MIX_WORKER_NAME（必須。domain.mjs）。変えると、別の Worker として新しく作られる。
import { defineConfig } from 'void/config';
import { publicTargets, workerName } from './domain.mjs';

// 公開先：workers.dev と、（あれば）独自ドメイン。GitHub の Variable MIX_DOMAIN・MIX_WORKERS_DEV で決める（domain.mjs）
const targets = publicTargets();

export default defineConfig({
  worker: {
    compatibility_date: '2026-11-01',
  },
  head: {
    titleTemplate: '%s',
    htmlAttrs: { lang: 'ja' },
    meta: [
      { charset: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { name: 'robots', content: 'noindex' },
    ],
    link: [{ rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' }],
  },
  cloudflare: {
    // デプロイ（Cloudflare の API トークンがある）ときは必須。手元では、なければ手元用の名前
    name: workerName(process.env, { required: !!process.env.CLOUDFLARE_API_TOKEN }),
    // 公開先は全部ここで決める（書かないと、ダッシュボードでの設定を引き継ごうとして、
    // 引き継げないときにデプロイが止まる）
    workers_dev: targets.workersDev, // https://<MIX_WORKER_NAME>.<サブドメイン>.workers.dev
    preview_urls: true, // デプロイ時の起動確認に使う（Access で守られる）
    routes: targets.routes, // 独自ドメイン（Custom Domain。DNS と証明書は Cloudflare が作る）
  },
});
