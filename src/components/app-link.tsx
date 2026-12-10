// YouTube / YouTube Music のアプリを確実に開くためのリンク。
// Android では music.youtube.com の URL でも、端末の設定によって YouTube アプリやブラウザが開くことがあるため、
// 端末に Android を選んでいれば（メニューの「リンクの開き方」。「自動」なら User-Agent で判定）app=intent を付けて、
// 開くアプリ（パッケージ）を指定する intent: リンクにする。それ以外は https: リンク。
import type { ComponentProps } from 'react';
import { useIntentLinks } from './os';
import { withShuffle } from './shuffle';

export const useAndroid = useIntentLinks;

export function withApp(href: string, android: boolean) {
  if (!android || /[?&]app=/.test(href)) return href;
  return `${href}${href.includes('?') ? '&' : '?'}app=intent`;
}

/**
 * ミックスや一時リストへのリンク（サーバーが YouTube / YouTube Music へリダイレクトする）。
 * shuffle を渡すと、一時リストをランダムに並べ替えるか（shuffle=1 / 0）を付ける（src/components/shuffle.tsx）
 */
export function AppLink({ href, shuffle, ...props }: ComponentProps<'a'> & { href: string; shuffle?: boolean }) {
  const android = useAndroid();
  return <a href={withApp(shuffle === undefined ? href : withShuffle(href, shuffle), android)} {...props} />;
}
