import { defineHandler } from 'void';
import { mixlistsRoute } from '../../src/app.js';

// GET /api/mixlists  オリジナルミックスリスト（保存してまだ同期していないものも含む）
export const GET = defineHandler(mixlistsRoute);
