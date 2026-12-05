import { defineHandler } from 'void';
import { makeRoute } from '../src/app.js';

// GET /make?v=<動画ID>,…&to=music|youtube  選んだ曲の一時リストを開く（「一時リストを作る」画面から）
export const GET = defineHandler(makeRoute);
