import { defineHandler, defineHead } from 'void';

// 曲の一覧は画面が /api/catalog から読む（ページの HTML を大きくしないため）
export const loader = defineHandler(() => ({}));

export const head = defineHead(() => ({ title: '一時リストを作る' }));
