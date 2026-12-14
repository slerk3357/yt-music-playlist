/**
 * 一時リスト（YouTube の watch_videos が作る TLGG… の再生リスト）を作るだけの Apps Script ウェブアプリ。
 *
 * ミックスAPI（Cloudflare の Worker）から YouTube に問い合わせると、Cloudflare の IP アドレスがロボット確認
 * （www.google.com/sorry）で止められることがあるため、Google のサーバー（UrlFetchApp）から代わりに作る。
 *
 *   GET <ウェブアプリの URL>?v=<動画ID>,<動画ID>,…   →  {"ok":true,"v":"<1曲目>","list":"TLGG…"}
 *
 * - トークン発行用の Apps Script（gas/）とは別のプロジェクトにする（こちらは YouTube の権限を持たない）。
 * - 認証はしない。受け取るのは公開されている動画の ID だけで、返すのは一時リストの ID だけ（書き込み・個人の情報なし）。
 *   乱用されても困らないよう、動画 ID の形と数（50 まで）を確かめ、1分あたりの回数を制限する。
 */
var MAX_VIDEOS = 50;
var PER_MINUTE = 30;   // 1分あたりに作る数の上限（UrlFetchApp の1日の上限を使い切らせないため）
var ID_RE = /^[A-Za-z0-9_-]{11}$/;

function doGet(e) {
  var ids = String((e && e.parameter && e.parameter.v) || '').split(',').map(function (s) { return s.trim(); })
    .filter(function (s) { return s; });
  if (!ids.length || ids.length > MAX_VIDEOS || !ids.every(function (id) { return ID_RE.test(id); })) {
    return json_({ ok: false, error: '動画 ID（11文字）を 1〜' + MAX_VIDEOS + ' 個、v にカンマ区切りで指定してください' });
  }
  if (!allow_()) return json_({ ok: false, error: '回数の上限です（1分あたり ' + PER_MINUTE + ' 回）。少し待ってください' });
  return json_(createTempList_(ids));
}

/** watch_videos のリダイレクト先から一時リストの ID を取り出す。 */
function createTempList_(ids) {
  var res = UrlFetchApp.fetch('https://www.youtube.com/watch_videos?video_ids=' + ids.join(','), {
    followRedirects: false,
    muteHttpExceptions: true,
    headers: { Cookie: 'SOCS=CAI; CONSENT=YES+cb', 'Accept-Language': 'ja,en;q=0.8' },
  });
  var status = res.getResponseCode();
  var headers = res.getHeaders() || {};
  var location = String(headers.Location || headers.location || '');
  var m = /[?&]list=(TLGG[0-9A-Za-z_-]{10,})/.exec(location);
  if (m) {
    var v = /[?&]v=([0-9A-Za-z_-]{11})/.exec(location);
    return { ok: true, v: v ? v[1] : ids[0], list: m[1] };
  }
  // 理由の手がかり（ID は含めない）
  var where = location.replace(/^https?:\/\//, '').replace(/[?#].*$/, '');
  return { ok: false, status: status, error: 'YouTube が一時リストを作りませんでした（' + status + (where ? ' → ' + where : '') + '）' };
}

/** 1分ごとの回数の制限（CacheService。厳密でなくてよい）。 */
function allow_() {
  var cache = CacheService.getScriptCache();
  var key = 'n:' + Math.floor(Date.now() / 60000);
  var n = Number(cache.get(key) || 0);
  if (n >= PER_MINUTE) return false;
  cache.put(key, String(n + 1), 120);
  return true;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** エディタから「実行」して、作れるかを試す（動画 ID は自分の管理している曲に書き換える）。 */
function testCreateTempList() {
  var r = createTempList_(['dQw4w9WgXcQ']);
  Logger.log(r.ok ? '作れました（list=' + r.list.slice(0, 6) + '…）' : r.error);
}
