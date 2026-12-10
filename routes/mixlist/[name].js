import { defineHandler } from 'void';
import { mixRoute } from '../../src/app.js';

// GET /mixlist/<name>  オリジナルミックスリスト <name>（「作成」画面で保存したもの）。shuffle=0 で再生リストの順
export const GET = defineHandler((c) => mixRoute(c, 'mixlist'));
