import { defineHandler } from 'void';
import { mixRoute } from '../../src/app.js';

// GET /combo/<name>  再生リストの組み合わせ <name>（「再生リスト」画面の「お気に入り」で保存したもの）から
export const GET = defineHandler((c) => mixRoute(c, 'combo'));
