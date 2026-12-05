import { defineHandler } from 'void';
import { promotionRoute } from '../../src/app.js';

// POST /api/promotion  昇格を却下する（次の同期で config.yaml の songs から外し、promotion.ignore に足す）
export const POST = defineHandler(promotionRoute);
