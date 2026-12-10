import { defineHandler } from 'void';
import { mixlistRoute } from '../../src/app.js';

// POST /api/mixlist  オリジナルミックスリストを保存・削除・名前の変更・並べ替えする（次の同期で config.yaml の mixlists へ）
export const POST = defineHandler(mixlistRoute);
