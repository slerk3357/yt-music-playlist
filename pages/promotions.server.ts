import { defineHandler, defineHead, type InferProps } from 'void';
import { promotionsView, readDecisions } from '../src/views.ts';

export type Props = InferProps<typeof loader>;

// 却下の状態は毎回 D1 から読む
export const loader = defineHandler(async (c) => {
  const ctx = c as any;
  return promotionsView(ctx.get('data').sug, await readDecisions(ctx));
});

export const head = defineHead(() => ({ title: '昇格した曲' }));
