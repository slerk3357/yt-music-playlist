import { defineHandler, defineHead, type InferProps } from 'void';
import { cleanupView } from '../src/views.ts';

export type Props = InferProps<typeof loader>;

export const loader = defineHandler((c) => cleanupView((c as any).get('data').sug));

export const head = defineHead(() => ({ title: '整理リスト' }));
