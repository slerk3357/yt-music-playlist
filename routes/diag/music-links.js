import { defineHandler } from 'void';
import { diagMusicLinksRoute } from '../../src/app.js';

// GET /diag/music-links  YouTube Music で一時リストを開く方法を、スマホで試すためのリンク集
export const GET = defineHandler(diagMusicLinksRoute);
