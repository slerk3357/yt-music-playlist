import { defineHandler } from 'void';
import { reviewChannelRoute } from '../../../src/app.js';

// POST /api/review/channel  要確認のチャンネルを監視対象にする・確認済みにする（次の同期で config.yaml に反映）
export const POST = defineHandler(reviewChannelRoute);
