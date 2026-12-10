import { defineHandler, defineHead, type InferProps } from 'void';
import { handView, readDecisions } from '../../src/views.ts';

export type Props = InferProps<typeof loader>;

// 「管理しない」にした曲の状態は毎回 D1 から読む
export const loader = defineHandler(async (c) => {
  const ctx = c as any;
  return handView(ctx.get('data').sug, await readDecisions(ctx));
});

export const head = defineHead(() => ({ title: '手動で追加してほしい曲' }));
