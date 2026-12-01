import { defineHandler, defineHead, type InferProps } from 'void';
import { readDecisions, suggestionsView } from '../../src/views.ts';

export type Props = InferProps<typeof loader>;

// 決定は毎回 D1 から読む（ほかの端末で選んだ結果も反映する）
export const loader = defineHandler(async (c) => {
  const ctx = c as any;
  return suggestionsView(ctx.get('data').sug, await readDecisions(ctx));
});

export const head = defineHead(() => ({ title: '追加の提案' }));
