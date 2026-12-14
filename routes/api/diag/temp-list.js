import { defineHandler } from 'void';
import { diagTempListRoute } from '../../../src/app.js';

// GET /api/diag/temp-list?v=<動画ID>,…  一時リスト（YouTube Music 用）を作るときの YouTube の応答を調べる
export const GET = defineHandler(diagTempListRoute);
