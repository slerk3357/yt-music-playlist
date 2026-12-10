import { defineHandler } from 'void';
import { handOpenRoute } from '../../src/app.js';

// GET /hand/<n>?p=0&to=youtube  n 番目の再生リストに手動で追加してほしい曲を、50曲ずつ一時リストで開く（既定は YouTube Music）
export const GET = defineHandler(handOpenRoute);
