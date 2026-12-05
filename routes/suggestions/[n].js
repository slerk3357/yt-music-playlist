import { defineHandler } from 'void';
import { suggestionsOpenRoute } from '../../src/app.js';

// GET /suggestions/<n>?p=0  n 番目の提案先のまだ決めていない曲を、50曲ずつ一時リストで開く（既定は YouTube Music。to=youtube で YouTube）
export const GET = defineHandler(suggestionsOpenRoute);
