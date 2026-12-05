import { defineHandler, defineHead, type InferProps } from 'void';
import { reportsView } from '../../src/views.ts';

export type Props = InferProps<typeof loader>;

export const loader = defineHandler((c) => reportsView((c as any).get('data').reports));

export const head = defineHead(() => ({ title: '実行レポート' }));
