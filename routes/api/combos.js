import { defineHandler } from 'void';
import { combosRoute } from '../../src/app.js';

// GET /api/combos  再生リストの組み合わせ（保存してまだ同期していないものも含む）
export const GET = defineHandler(combosRoute);
