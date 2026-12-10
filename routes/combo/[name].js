import { defineHandler } from 'void';

// GET /combo/<name>  以前の「再生リストの組み合わせ」のリンク。オリジナルミックスリスト（/mixlist/<name>）に移した
export const GET = defineHandler((c) => {
  const u = new URL(c.req.url);
  return new Response(null, {
    status: 301,
    headers: { Location: `/mixlist/${encodeURIComponent(c.req.param('name') || '')}${u.search}`, 'Cache-Control': 'no-store' },
  });
});
