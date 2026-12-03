import { defineHandler, defineHead, type InferProps } from 'void';
import { readDecisions, reviewView } from '../src/views.ts';

export type Props = InferProps<typeof loader>;

export const loader = defineHandler(async (c) => {
  const ctx = c as any;
  return reviewView(ctx.get('data').review, await readDecisions(ctx));
});

export const head = defineHead(() => ({ title: '要確認' }));
