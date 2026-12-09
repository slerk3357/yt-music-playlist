import { defineHandler } from 'void';
import { comboRoute } from '../../src/app.js';

// POST /api/combo  再生リストの組み合わせを保存・削除する（次の同期で config.yaml の playlist_mixes へ）
export const POST = defineHandler(comboRoute);
