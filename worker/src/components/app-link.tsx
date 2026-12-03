// YouTube / YouTube Music のアプリを確実に開くためのリンク。
// Android では music.youtube.com の URL でも、端末の設定によって YouTube アプリやブラウザが開くことがあるため、
// 画面を開いた端末が Android なら app=intent を付けて、開くアプリ（パッケージ）を指定する。
import type { ComponentProps } from 'react';
import { useEffect, useState } from 'react';

export function useAndroid() {
  const [android, setAndroid] = useState(false);
  useEffect(() => {
    setAndroid(/Android/i.test(navigator.userAgent));
  }, []);
  return android;
}

export function withApp(href: string, android: boolean) {
  if (!android || /[?&]app=/.test(href)) return href;
  return `${href}${href.includes('?') ? '&' : '?'}app=intent`;
}

/** ミックスや一時リストへのリンク（サーバーが YouTube / YouTube Music へリダイレクトする） */
export function AppLink({ href, ...props }: ComponentProps<'a'> & { href: string }) {
  const android = useAndroid();
  return <a href={withApp(href, android)} {...props} />;
}
