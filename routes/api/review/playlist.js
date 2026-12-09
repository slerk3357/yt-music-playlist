import { defineHandler } from 'void';
import { reviewPlaylistRoute } from '../../../src/app.js';

// POST /api/review/playlist  要確認の管理外の再生リストへの指示（管理外のまま確認済み・お気に入りの曲にする）
export const POST = defineHandler(reviewPlaylistRoute);
