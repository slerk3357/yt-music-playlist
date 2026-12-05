import { defineHandler } from 'void';
import { catalogRoute } from '../../src/app.js';

// GET /api/catalog  管理している曲の一覧（「一時リストを作る」画面の検索用）
export const GET = defineHandler(catalogRoute);
