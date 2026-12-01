import { defineHandler, defineHead, type InferProps } from 'void';
import { menuView } from '../src/views.ts';

export type Props = InferProps<typeof loader>;

export const loader = defineHandler((c) => menuView((c as any).get('data')));

export const head = defineHead(() => ({ title: 'オリジナルミックス' }));
