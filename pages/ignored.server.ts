import { defineHandler, defineHead, type InferProps } from 'void';
import { ignoredView } from '../src/views.ts';

export type Props = InferProps<typeof loader>;

export const loader = defineHandler((c) => ignoredView((c as any).get('data').review));

export const head = defineHead(() => ({ title: '管理外' }));
