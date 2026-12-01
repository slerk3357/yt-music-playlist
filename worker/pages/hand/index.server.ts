import { defineHandler, defineHead, type InferProps } from 'void';
import { handView } from '../../src/views.ts';

export type Props = InferProps<typeof loader>;

export const loader = defineHandler((c) => handView((c as any).get('data').sug));

export const head = defineHead(() => ({ title: '手で追加してほしい曲' }));
