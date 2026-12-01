import { defineHandler, defineHead, type InferProps } from 'void';
import { reviewView } from '../src/views.ts';

export type Props = InferProps<typeof loader>;

export const loader = defineHandler((c) => reviewView((c as any).get('data').review));

export const head = defineHead(() => ({ title: '要確認' }));
