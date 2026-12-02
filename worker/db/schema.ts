// D1 のテーブル定義（Drizzle）。変えたら `npm run db:generate` で db/migrations/ に SQL を作ってコミットする。
import { integer, primaryKey, sqliteTable, text } from 'void/schema-d1';

/** 追加の提案に対する決定（src/decisions.js の記録と同じ項目）。 */
export const decisions = sqliteTable(
  'decisions',
  {
    target: text('target').notNull(), // 提案先の再生リストID
    video: text('video').notNull(), // 動画ID
    targetName: text('target_name'),
    title: text('title'),
    channel: text('channel'),
    action: text('action').notNull(), // add / misc / other / reject / none
    dest: text('dest'), // action が other のときの追加先の再生リストID
    destName: text('dest_name'),
    decidedAt: text('decided_at').notNull(),
    by: text('by'),
    appliedAt: text('applied_at'),
    result: text('result'),
    error: text('error'),
  },
  (t) => [primaryKey({ columns: [t.target, t.video] })],
);

/** 毎日の同期が使った GitHub の OIDC トークンの jti（同じトークンの使い回しを拒むため。期限が過ぎたら消す）。 */
export const oidcTokens = sqliteTable('oidc_tokens', {
  jti: text('jti').primaryKey(),
  expiresAt: integer('expires_at').notNull(), // Unix 時刻（秒）
});
