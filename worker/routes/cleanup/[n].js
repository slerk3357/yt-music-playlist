import { defineHandler } from 'void';
import { cleanupOpenRoute } from '../../src/app.js';

// GET /cleanup/<n>?p=0&to=music|youtube  整理リスト（手で消してほしい曲）を、50曲ずつ一時リストで開く
export const GET = defineHandler(cleanupOpenRoute);
