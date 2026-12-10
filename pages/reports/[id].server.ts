import { defineHandler, defineHead, type InferProps } from 'void';
import { reportView } from '../../src/views.ts';

export type Props = InferProps<typeof loader>;

export const loader = defineHandler((c) => reportView((c as any).get('data').reports, c.req.param('id') || ''));

export const head = defineHead(() => ({ title: '実行レポート' }));
