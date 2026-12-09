import { defineHandler, defineHead, type InferProps } from 'void';
import { menuView, readDecisions } from '../src/views.ts';

export type Props = InferProps<typeof loader>;

// 再生リストの組み合わせは、保存してまだ同期していないもの（D1）も出す
export const loader = defineHandler(async (c) => {
  const ctx = c as any;
  return menuView(ctx.get('data'), await readDecisions(ctx));
});

export const head = defineHead(() => ({ title: 'オリジナルミックス' }));
