import { defineHandler } from 'void';
import { reviewSkipRoute } from '../../../src/app.js';

// POST /api/review/skip  要確認の「管理しない曲」（記録から外した曲）を確認済みにする（次の同期で反映）
export const POST = defineHandler(reviewSkipRoute);
