// Void の設定。デプロイは GitHub Actions の `void deploy`（.github/workflows/deploy-worker.yml）。
// Worker 名を変えると、別の Worker として新しく作られる。
import { defineConfig } from 'void/config';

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
    name: 'yt-music-playlist-mix',
    // 公開先は全部ここで決める（書かないと、ダッシュボードでの設定を引き継ごうとして、
    // 引き継げないときにデプロイが止まる）。独自ドメインは使わない
    workers_dev: true, // https://yt-music-playlist-mix.<サブドメイン>.workers.dev
    preview_urls: true, // デプロイ時の起動確認に使う（Access で守られる）
    routes: [],
  },
});
