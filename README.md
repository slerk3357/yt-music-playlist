# yt-music-playlist

YouTubeの音楽再生リストを独自ルールで毎日自動仕分けし、各再生リストの中身をYAMLでgitに残すツールです。GitHub Actionsで毎朝 04:17 JST に動きます。`config.yaml` を main に push したときは、新しく書いた再生リストの作成だけをすぐに行います。

## 毎日やること（この順に実行）

| 処理 | 内容 |
|---|---|
| 再生リストの作成 | `config.yaml` に id なしで書いた再生リストを、最初に作成（すぐ手で仕分けを始められるように） |
| 未知の再生リストの記録 | `config.yaml` のどこにも載っていない再生リストを、`ignore_playlists` に「# 要確認」付きで追加（管理外として扱う） |
| バックアップ | 管理対象の再生リスト（`config.yaml` に載っていて `ignore_playlists` でないもの）の中身を `data/playlists/<再生リスト名>.yaml` に記録 |
| チャンネルの記録 | 管理対象の再生リストの動画の投稿チャンネルが、監視対象（3分類）にも `ignore_channels` にも書かれていなければ、`ignore_channels` に「# 要確認」付きで追加し、レポートで知らせる（監視したいチャンネルは3分類に移す） |
| 新着チェック | 設定したチャンネルの新しい動画を取得し、曲かどうかを判定。アップロード一覧に加えて、チャンネルページの棚の再生リストとリリース（アルバム・シングル）も毎回読み、アップロード一覧にない動画（リリースにだけある動画・限定公開の動画）も拾う |
| 自動仕分け | 「自動」の再生リストに該当する曲を追加 |
| 重複除去 | 同じ人の同じ曲・同じバージョンはMVを優先して1本だけ追加（Remix・別Ver.は別扱い） |
| 仮保存 | 判断が必要な新着曲を「未仕分け」に追加 |
| 昇格 | 「その他の曲」のうち本家/カバーが5曲以上ある曲を「お気に入りの曲」にし、曲名の再生リストを作成 |
| レポート | 実行ごとに `reports/<年>/<月>/<日時>-<種類>.md` と Actions の実行サマリーに結果を出力。ミックスAPIの「レポート」画面（`/reports`）でも読める |
| 追加の提案 | すでに別の再生リストに入っている曲が、ほかの再生リストの確認候補にも当たっていれば、提案先ごとに理由つきで一覧にする。ミックスAPIの「追加の提案」ページで曲を再生して確かめ、「追加」を選んだ曲は次の実行で再生リストに入る（自分で選ばない限り追加しない） |
| ミックス用の索引 | オリジナルミックスリスト用に、管理対象の再生リストの曲を `data/mix/index.json` に書き出す |

**クォータ（1日10,000）が足りないときの優先順位**
- 読み取り：管理対象の再生リストのバックアップと、取り込み済みチャンネルの新着取得は毎日必ず行います。新しく追加したチャンネルの全件取得と検索は、書き込み用の予約枠（`quota.write_reserve`）を残せる範囲で行い、残りは次回に回します。
- 追加：①新曲を「未仕分け」へ → ②手動指定（`include_video_ids`） → ③新曲を○○チャンネルへ → ④新曲を特別再生リストへ → ⑤新曲を「お気に入りの曲」へ → ⑥取り込み待ち（初回・設定変更で該当した過去の曲。③〜⑤の順） → ⑦昇格した曲。同じ順位の中は新しい順です。新曲とは、公開を検知してから30日以内の曲です。
- 間に合わなかった分は `pending` として次回に回ります。
- 再生リストの作成は、曲の追加より先に行います。`config.yaml` で増やした再生リストは実行の最初に、昇格で新しく要る再生リストは読み取りのあと（曲の追加の前）に作ります。

**データ保護のための決まり**
- システムは再生リストへの**追加だけ**を行い、動画の削除は一切しません（削除するAPIも実装していません）。「未仕分け」の整理は自分で行います。
- 自分で再生リストから消した曲は、自動で戻しません（台帳には `missing` として記録が残ります）。
- システムが `config.yaml` に書き込むのは「新しく作った再生リストの id」と「昇格した曲」だけです。コメント・クオート・並び順は保たれるので、`config.yaml` を見れば、今の設定・再生リスト・対象チャンネルがすべて分かります。

## 再生リストの種類

チャンネルごと（`top_favorites` / `favorites` / `occasional` の各項目）に、次の再生リストを作れます。

| | ○○チャンネル（`playlist`） | その他○○（`other.playlist`） | 特別再生リスト（`specials`） |
|---|---|---|---|
| 中身 | そのチャンネル（＋TOPIC・サブ）が公開した曲 | 他チャンネルの関係曲（特別再生リストに入った曲は除く） | 条件を合わせた曲（例：作曲者Bが公開した、歌い手Aがボーカルの曲） |
| 作る条件 | `playlist` を書いたとき | `other.playlist` に **id** を書いたとき | `specials` を書いたとき |
| 特にお気に入り | 自動（全曲） | 判断 | 自動 |
| お気に入り | 判断 | 判断 | 自動 |
| たまに聴く | 判断 | 判断 | 自動 |

- **自動**：毎日自動で追加します。
- **判断**：新しい候補を「未仕分け」に仮保存するので、そこから手で振り分けます。
- **名前（`aliases` / `mention_aliases`）だけで見つかった曲**は、自動の再生リストが対象でも必ず「未仕分け」に入れて確認します。チャンネル（本人のチャンネル・@ハンドル・チャンネルID）で確認できた曲だけを自動で追加します。
- **お気に入りの曲**（`songs`）は、公式チャンネルと3分類のチャンネルによるカバーを自動で集めます。
- 「その他○○」は、どの分類でも自動では追加しません。
- **管理しない曲**（`playlists.skip`、自動で作成）：どの再生リストにも入れないと決めた曲を入れる再生リストです。同期のたびに中身をすべて `data/skipped.yaml` に記録し、記録した曲は「未仕分け」・追加の提案・手動で追加・自動の追加の対象から外します（ミックスにも使いません）。ミックスAPIのメニュー・「追加の提案」・「手動で追加してほしい曲」に**最終確認の日時**が出るので、その時点までに入れた曲は、再生リストから消して空にしてかまいません（システムは消しません）。管理している再生リスト（未仕分け以外）にも入っている曲は、操作ミスとみなして記録しません（記録済みなら外します）。再生リストから消した曲はその再生リストにもう入れないので、要らない曲は元の再生リストから消せば足りるためです。この食い違いはミックスAPIの「要確認」に出します（両方に入っている曲はどちらかから消すと、記録から外した曲は「確認済みにする」で一覧から消えます）。
- Instrumental・Off Vocal・カラオケ音源は、既定ではどの再生リストにも入れません。再生リストごとに `include_off_vocal: true` を書くと、通常版がない曲に限ってオフボーカルを入れます。

全フィールドの仕様と、特別再生リストの条件の組み合わせ方は **[docs/config.md](docs/config.md)** にまとめています。

## セットアップ

### 1. リポジトリ
このリポジトリはツール本体の公開用です。実際の運用は、**このリポジトリをもとに作った非公開（private）リポジトリ**で行います（設定・再生リストのバックアップには視聴傾向が含まれるため）。

1. GitHubの [Import repository](https://github.com/new/import) で、このリポジトリのURLを指定し、Privacy を **Private** にして作成
2. 以降の手順はすべて、その非公開リポジトリで行います

このリポジトリ自体には `config.yaml` も Secrets もないため、定期実行は何もせずに終了します。

本体を更新したときは、非公開リポジトリ側で取り込みます。
```bash
git remote add upstream https://github.com/slerk3357/yt-music-playlist.git
git pull upstream main
```

### 2. トークン発行用の Apps Script（初回のみ）
Google Cloud の OAuth 設定の代わりに、Google Apps Script で「YouTube 用のアクセストークンを返すだけのWebアプリ」を作ります。GitHub Actions は実行のたびに、GitHub が発行する **OIDC トークン**（その実行専用・数分で失効）を送ってここからトークンを受け取ります。Apps Script は GitHub の公開鍵で署名を確かめ、**指定したリポジトリの main ブランチの、同期と補助コマンドのワークフロー**から来たときだけトークンを返します。合言葉のような保存しておく秘密はありません。

1. [Apps Script](https://script.google.com/) で「新しいプロジェクト」を作成（**再生リストを持っているGoogleアカウント**で）
2. 左の「プロジェクトの設定」→「「appsscript.json」マニフェスト ファイルをエディタで表示する」にチェック
3. エディタで `appsscript.json` と `コード.gs` の中身を、このリポジトリの [`gas/appsscript.json`](gas/appsscript.json) と [`gas/Code.gs`](gas/Code.gs) で置き換えて保存
4. 「プロジェクトの設定」→「スクリプト プロパティ」に、次を追加して保存

| プロパティ | 値 |
|---|---|
| `ALLOWED_REPOSITORY` | 非公開リポジトリを `持ち主/名前` で（例 `slerk3357/my-playlists`。大文字・小文字も GitHub の表示どおりに） |
| `ALLOWED_REPOSITORY_ID` | （推奨）非公開リポジトリの数字のID。リポジトリを消して同じ名前で作り直された場合も拒めます。`https://api.github.com/repos/持ち主/名前` の `"id"`（非公開なのでログインしたブラウザで開くか、`gh api repos/持ち主/名前 --jq .id`） |

5. 関数 `setup` を選んで「実行」→ 権限を承認（「このアプリは Google で確認されていません」と出たら「詳細」→「（安全ではないページ）に移動」）
6. 実行ログで、`接続先チャンネル:` が再生リストを持っているチャンネルであること、`許可するリポジトリ:` が正しいことを確認
7. 「デプロイ」→「新しいデプロイ」→ 種類「ウェブアプリ」、次のユーザーとして実行「自分」、アクセスできるユーザー「全員」でデプロイし、**ウェブアプリのURL**（`https://script.google.com/macros/s/.../exec`）を控える

> **以前の方式（`YT_TOKEN_SECRET`）から移るとき：** `Code.gs` を置き換え、スクリプト プロパティを設定して `setup` を実行し、「デプロイを管理」→ 今のデプロイを編集 →「バージョン：新バージョン」で更新します（URLは変わりません）。GitHub の Secrets の `YT_TOKEN_SECRET` は削除してください。

> **ブランドアカウントの注意：** Apps Script が操作できるのは、そのGoogleアカウント本体のチャンネルだけです。ブランドアカウントのチャンネルで再生リストを管理している場合は、末尾の「別の認証方法」を使ってください。

### 3. Cloudflare（ミックスAPI。初回のみ）
ミックスと「追加の提案」などの画面は Cloudflare Workers で動きます。Cloudflare 側の設定（Worker・データベース・ログイン（Access）・シークレット）は、GitHub Actions の「deploy-worker」が API トークンで自動で行います。手作業は次の4つだけです。

1. **workers.dev のサブドメイン:** [Cloudflare のダッシュボード](https://dash.cloudflare.com/) で Workers & Pages を一度開き、サブドメイン（`<名前>.workers.dev`）を決めます（決めてあれば不要）。
2. **Zero Trust を始める:** ダッシュボードの Zero Trust を一度開き、チーム名を決めて **Free** プランで始めます（始めてあれば不要）。ログインには **Cloudflare アカウント**を使います。新しく作った組織では最初から使えます（Integrations → Identity providers に「Cloudflare」があり、Restrict to account members が有効）。ない場合（古い組織など）は、そこで「Cloudflare」を追加し、Restrict to account members を有効にしてください。
3. **API トークン:** [このリンク](https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22d1%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%2C%7B%22key%22%3A%22access%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22access_acct%22%2C%22type%22%3A%22read%22%7D%5D&accountId=*&zoneId=all&name=yt-music-playlist-deploy) を開くと、必要な権限が入力済みのトークン作成画面になります。
   - 権限が次の5つになっていることを確かめます（足りなければ追加）：Workers Scripts **Edit**、D1 **Edit**、Account Settings **Read**、Access: Apps and Policies **Edit**、Access: Service Tokens **Read**
   - Account Resources は**自分のアカウントだけ**にします。有効期限は任意です（期限付きにしたら、切れる前に作り直して Secret を更新）。
   - 作成すると表示されるトークンを控えます（一度しか表示されません）。
4. **同期用のサービストークン:** Zero Trust → Access controls → Service credentials → Service Tokens で、サービストークンを1つ作ります（名前は例えば `yt-playlist-sync`、期間は **Non-expiring（無期限）** を選べます）。表示される Client ID と Client Secret を控えます（Secret は作ったときにしか表示されません）。
   - 毎日の同期がミックスAPIの決定を読むとき（と、デプロイ後の起動確認）に、Access を通るために使います。
   - **ポリシーの設定は不要です。** 「deploy-worker」が、このトークン（Client ID で探す）を Access の Service Auth ポリシーに入れ、Worker にも登録します。トークンを作り直したら、Secrets を更新して「deploy-worker」を実行してください。
   - このトークンだけでは同期用 API は使えません（GitHub の OIDC トークンも必要）。画面や「追加」「却下」にも使えません。

### 4. GitHub に登録
非公開リポジトリの Settings → Secrets and variables → Actions に、次を登録します。

| 種類 | 名前 | 値 |
|---|---|---|
| Secret | `YT_TOKEN_URL` | Apps Script のウェブアプリの URL |
| Secret | `CLOUDFLARE_API_TOKEN` | 3. で作った Cloudflare の API トークン |
| Secret | `CF_ACCESS_CLIENT_ID` | 3-4. のサービストークンの Client ID |
| Secret | `CF_ACCESS_CLIENT_SECRET` | 3-4. のサービストークンの Client Secret |
| Variable | `ALLOWED_EMAILS` | （任意）さらにメールアドレスで絞るとき。ログインできるのはもともとこの Cloudflare アカウントのメンバーだけなので、ふつうは不要 |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | （トークンが複数のアカウントを使えるときだけ）アカウント ID |
| Variable | `MIX_DOMAIN` | （任意）独自ドメイン（例 `mix.example.com`）。「オリジナルミックスリスト」の「独自ドメインを使うとき」を参照 |
| Variable | `MIX_WORKERS_DEV` | （任意）`false` にすると workers.dev の URL を閉じる（`MIX_DOMAIN` があるときだけ） |

- `YT_TOKEN_URL` は URL だけが漏れてもトークンは受け取れません（GitHub の OIDC トークンが必要なため）。秘密にしているのは、無関係な人に叩かれないようにするためです。
- 毎日の同期とミックスAPIの間は二重に確かめます。サービストークンで Access を通り（これがないリクエストは Worker に届く前に止まる）、さらに Worker が GitHub の OIDC トークンの署名を確かめます。サービストークンが漏れただけでは使えません。

### 5. 設定ファイル
今の再生リストから下書きを作れます。Actions →「playlist-tools」→「Run workflow」で、command に `draft_config` を選んで実行すると、`config.draft.yaml` ができます。実行結果の画面の **Artifacts**（`config-draft`）からダウンロードできます（7日で消えます。サマリーにも表示されます）。下書きはリポジトリにはコミットしません。YouTube を読み書きするコマンドは、Apps Script の認証のため GitHub Actions の中でだけ動きます。

手元では、整合性の確認と整形だけを行います。
```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
```
文字列はすべてダブルクオートで囲む決まりです（下書きは囲んだ状態で出力されます）。`config.draft.yaml` と `config.example.yaml`、[docs/config.md](docs/config.md) を見比べながら、`config.yaml` を作ってコミットします。特に以下を確認してください。
- 各チャンネルの `channels`：TOPIC・サブチャンネルを候補コメントから追加（`name` も書く）
- `specials`：下書きは「中身のチャンネルが少ない再生リスト」を、主なチャンネルの特別再生リストとして仮に置いています。どの人の項目に置くか（例：「作曲者B×歌い手A」は歌い手Aの項目に置き `published_by` に作曲者Bを書く）と、条件を見直してください
- `songs` の `aliases` と `official_channels`
- 「# 要確認」の行

できあがったら、整合性を確認してからコミットします。
```bash
python -m ytpl.check --fix            # 整形（クオート・インデント・チャンネル項目を name 順に）してから確認
git config core.hooksPath .githooks   # 以後、config.yaml をコミットするたびに自動で確認
```

### 6. 試運転 → 本番
1. Actions →「playlist-sync」→「Run workflow」（dry_run にチェック）を実行し、サマリーで追加予定を確認
2. 問題なければ dry_run を外して実行。初回は既存曲の取り込みが多いため、1日約170件ずつ数日かけて追加されます
3. 同期が終わると「deploy-worker」が自動で動き、ミックスAPIがデプロイされます。サマリーと `worker/deployment.json` に URL（`https://yt-music-playlist-mix.<サブドメイン>.workers.dev`）が出ます
4. スマホでその URL を開き、**Cloudflare アカウント**でログインして、ホーム画面に追加します
5. 以降は毎日自動で動きます

## ふだんの使い方
- **「未仕分け」を見て、手動で振り分けてから「未仕分け」から消す**だけです。システムは「未仕分け」から曲を消しません。一度消した曲が、もう一度入ることはありません。
- チャンネルや曲を増やすときは `config.yaml` を編集してコミットします（コミット前に自動で整合性を確認します）。新しく追加したチャンネルは、過去の動画もまとめて取り込みます（ただし「未仕分け」には入れません）。
- 自動で昇格した曲は、`config.yaml` の `songs` の末尾に追加されます（`promoted_at` 付き）。取り消すときは、その曲を `songs` から消して `promotion.ignore` に曲名を追加します。
- `playlist: {name: "…"}` のように id を書かずに再生リストを指定して main に push すると、数分後に作成され、id が `config.yaml` に書き込まれます（`git pull` で取り込んでください）。
- 管理したくない再生リストは `ignore_playlists` に `{id, name}` で列挙します。新しく作った再生リストは、次の実行で自動的に `ignore_playlists` に「# 要確認」付きで追加されるので、管理したいものは正しい場所に移してください。「# 要確認」の付いたチャンネル・再生リストは、ミックスAPIのメニュー →「要確認」でも一覧できます（確認が済んだら、`config.yaml` のコメントを消すと一覧から消えます）。
- **追加の提案の確認:** ミックスAPIのメニュー →「追加の提案」を開くと、ほかの再生リストにも入れたほうがよさそうな曲が、**提案先ごと**に、理由（名前だけの一致、曲名の部分一致、原曲の手がかりなし、判断が必要な再生リスト など）と今入っている再生リストつきで並びます。曲ごとに「（提案先に）追加」「その他の曲に追加」「別の再生リストへ追加」（管理している再生リストから選ぶ）「管理しない」「却下」を選べます。
  - 却下は**その提案先だけ**に効きます。同じ曲がほかの再生リストにも提案されていれば、そちらの提案は残ります（却下したからといって、別の再生リストに提案し直すことはしません）。提案先とは違う再生リストに入れたいときは「別の再生リストへ追加」を使います。
  - 提案していた曲が、あとで `config.yaml` に足した `exclude_keywords`（除外語）・`ignore_words`（誤判定語）・`other.exclude_channels`（「その他○○」から外すチャンネル）で提案先の候補から外れたときは、自動で「却下」として記録します（`data/decisions.yaml`、決めた人は `config`）。あとで設定を戻しても、その提案先には再び提案しません。もう一度提案させたいときは、`data/decisions.yaml` からその記録を消します。
  - **▶（サムネイル）:** その場で動画を再生して確かめられます（埋め込みの再生が許可されていない動画は、タイトルのリンクから YouTube で開きます）。
  - **追加:** 次回の同期（毎朝）で、提案先の再生リストに入ります。反映されると「追加済み」になります。
  - **「その他の曲」に追加:** 提案先ではなく「その他の曲」に入れます（その提案先には、もう提案しません）。すでに「その他の曲」にある曲や、「その他の曲」への提案には出ません。
  - **管理しない:** どの再生リストにも入れないと決めた曲（今どこにも入っていない曲だけ）。次の同期で `data/skipped.yaml` に記録し、どの提案先にも、「未仕分け」にも、もう入れません。「管理しない曲」の再生リストに入れても同じです。
  - **却下:** その提案先には、もう提案しません。
  - **取り消し:** 反映前の「追加」「管理しない」「却下」は取り消せます（反映済みの追加は、このシステムでは再生リストから消せないので、YouTube 上で消してください。記録済みの「管理しない」は、その曲を管理している再生リストに入れると記録から外れます）。
  - **どれも選ばない:** 次回も提案されます。「まとめて YouTube Music で開く」では、まだ決めていない曲を一時リストで続けて聴けます（クォータは使いません。YouTube Music アプリなら、一時リストをまとめて再生リストに保存することもできます。YouTube アプリでは1曲ずつの保存になります）。
  - 決めた内容は Worker のデータベース（Cloudflare D1）に保存され、同期のたびに `data/decisions.yaml` にも記録されます（git に残るので、Worker 側のデータが消えても却下は守られます）。
- YouTube上で再生リストの名前を変えたり、新しく作ったりしたときは、Actions →「playlist-tools」で `pull_config` を実行します（まず dry_run のまま内容を確認し、外して実行するとコミットされます）。`config.yaml` の再生リスト名が今のタイトルに更新され、未登録の再生リストは `ignore_playlists` に「# 要確認」付きで追加されます（詳しくは [docs/config.md](docs/config.md)）。
- 誤判定は各ルールの `exclude_video_ids` / `include_video_ids`、全体なら `ignore_video_ids` で直せます。
- `favorites` のチャンネルを追加すると、その過去の曲が「追加の提案」に「お気に入りのチャンネルの過去の曲」として並びます。一度ずつ「追加」「却下」を選んでください（`config.yaml` には書きません）。新着はこれまでどおり「未仕分け」に入ります。
- プレミア公開の待機中の動画は、公開が終わってから新着として扱います（レポートに公開予定日時が出ます）。

## オリジナルミックスリスト

このシステムで管理している再生リストの曲だけから、その場でミックスを作り、YouTube Music で再生します。YouTube の「一時的な再生リスト」（`watch_videos`）を使うので、**YouTube Data API のクォータは消費しません**。

| ミックス | URL | 選曲の対象 |
|---|---|---|
| メニュー | `/` | 下の各ミックスへのリンク（スマホのホーム画面に置く用） |
| 完全ランダム | `/random` | 管理しているすべての再生リストの曲 |
| ランダム再生リスト | `/playlists?k=3` | ランダムに選んだ k 個の再生リストの曲 |
| 特にお気に入りのチャンネル | `/top/<name>` | その人の ○○チャンネル＋その他○○＋特別再生リストの曲 |
| 一時リストを作る | `/builder` | 管理しているすべての曲から、曲名・チャンネル名・再生リスト名で検索し、再生リストやチャンネルで絞り込んで選ぶ（50曲まで・選んだ順。並べ替え・シャッフル可）。「YouTube Music で開く」「YouTube で開く」か、「リンクを作る」でコピーできるリンクを作る |
| 手動で追加してほしい曲 | `/hand` | クォータが足りない日に手で再生リストに保存してほしい曲と、書き込み待ち（システムが入れる予定だったがクォータの都合で入れられなかった曲）。手順と、50曲ずつ YouTube Music で開くボタン（一時リストをまとめて保存できるのは YouTube Music アプリだけ）。入れない曲は曲ごとに「管理しない」にでき、一時リストから外れる。「管理しない曲」の最終確認の日時も出る |
| 整理リスト | `/cleanup` | 元の再生リストから手で消してほしい曲（「その他の曲」にあってお気に入りの曲（昇格した曲を含む）の再生リストにも入った曲、「未仕分け」にあってほかの再生リストに仕分け済みの曲）。理由つきで一覧し、50曲ずつ一時リストで確かめられる。このシステムは消さないので、YouTube で消す。消えていれば次の同期で一覧から消える |
| 要確認 | `/review` | `config.yaml` で「# 要確認」が付いているチャンネルと再生リスト（自動で `ignore_channels` / `ignore_playlists` に入れたもの）の一覧と、確認後にすること。チャンネルには、理由になった曲（`config.yaml` のコメントにもリンクを書く）を YouTube で開くリンクが付く。チャンネルは、その場で「監視対象にする」（既存の項目に足す／分類を選んで新しい項目を作る）か「監視しないまま確認済みにする」を選べ、次の同期が `config.yaml` に反映する。「管理しない曲」と管理している再生リストの食い違い（両方に入っている曲・そのため記録から外した曲）も出る |
| 実行レポート | `/reports` | 毎日の同期などのレポート（新しい順。警告があれば印）。1件ずつ開いて読める（前後のレポートへも移れる）。組み込むのは新しいものから最大120件 |
| 追加の提案 | `/suggestions` | 提案先ごとの一覧。曲ごとに再生して「追加」「その他の曲に追加」「別の再生リストへ追加」「管理しない」「却下」を選ぶ。「まとめて YouTube Music で開く」（既定。`to=youtube` で YouTube）で、まだ決めていない曲を一時リストとして開く（50曲ずつ）。「管理しない曲」の最終確認の日時も出る |

- **対象:** `config.yaml` で管理している再生リストの曲です。「未仕分け」「管理しない曲」と `ignore_playlists`、削除・非公開になった曲は含めません。
- **共通のオプション:** `to=youtube`（YouTube で開く。既定は YouTube Music。メニューでは各ミックスに「Music」「YouTube」の2つのボタンがあります）、`n=50`（曲数。1〜50、既定は50）、`open=list`（曲一覧の画面を開く）、`app=intent`（Android でブラウザが開いてしまうとき）、`format=json`（リダイレクトせず選曲結果を表示）。 Android では、画面のボタンが自動で `app=intent` を付けて、押したボタンのアプリ（YouTube Music / YouTube）を指定して開きます（アプリが入っていなければブラウザで開く）。
- **選び直し:** リンクを開くたびに選び直します。同じ曲は1回だけです。

**しくみ**
1. 毎日の同期が、ミックス用の索引 `data/mix/index.json`（と追加の提案・要確認の一覧）を非公開リポジトリに書き出します。
2. 同期が終わると、GitHub Actions の「deploy-worker」が Worker（`worker/`、[Void](https://void.cloud/) フレームワーク）をビルドし、索引を組み込んで `void deploy` で Cloudflare にデプロイします。`worker/` や `data/mix/` を push したときと、手動実行でも動きます。
3. リンクを開くと、選んだ曲で `watch_videos` を呼んで一時リスト（`TLGG…`）を作り、`music.youtube.com` へ HTTP 302 でリダイレクトします。
4. 画面は React（Void の pages、[shadcn/ui](https://ui.shadcn.com/) ＋ Tailwind CSS）で、端末のダークモードに合わせます。
5. Worker は Cloudflare Access で保護し、**この Cloudflare アカウントのメンバー**が Cloudflare アカウントでログインしたときだけ使えます。Worker 側でも、Access が付ける JWT（`Cf-Access-Jwt-Assertion`）の署名・宛先・期限を確かめ、認証されていないリクエストは拒否します（`ALLOWED_EMAILS` があれば、そのアドレスにも限ります）。
6. 「追加の提案」で選んだ決定は、Void が用意する D1 データベース（`worker/db/schema.ts`）に保存されます。毎日の同期は、サービストークンと GitHub の OIDC トークンを付けて Worker の同期用 API（`/api/sync/…`）から読みます。

### セットアップ

「セットアップ」の 3.・4. で済んでいます。デプロイのたびに「deploy-worker」が次を自動で行います（`worker/scripts/cloudflare.mjs`）。
- `void deploy`：Worker `yt-music-playlist-mix` と D1 データベースを作り（初回）、マイグレーションを適用してデプロイ。作ったものの ID は `worker/void.lock.json` に書かれ、自動で commit されます（**このファイルは消さないでください**。消すと次のデプロイで別のデータベースが作られます）
- Access（Worker 全体。`/api/sync/` も含む）：ログイン（この Cloudflare アカウントのメンバー、セッション30日）と、同期用のサービストークン（Service Auth）。ログインしていないリクエストがログイン画面に送られることも、デプロイのたびに確かめます
- Worker のシークレット：`SYNC_CLIENT_ID`（同期用のサービストークン）、`ALLOWED_REPOSITORY`・`ALLOWED_REPOSITORY_ID`（同期用 API を呼べるリポジトリ。この非公開リポジトリ）、`ACCESS_AUD`・`ACCESS_TEAM_DOMAIN`（Access の JWT の確認用）、（あれば）`ALLOWED_EMAILS`
- デプロイ後の起動確認：同期用のサービストークンで Access を通ります
- Worker の URL を `worker/deployment.json` に書いて commit（毎日の同期が読む。別の URL を使うときは Variable `MIX_WORKER_URL`）

**独自ドメインを使うとき**
1. ドメインが Cloudflare に登録してある（ネームサーバーが Cloudflare の）ゾーンであることを確かめます。
2. API トークン（My Profile → API Tokens → そのトークンの Edit）に、**Zone → Workers Routes → Edit** を足し、Zone Resources でそのドメインのゾーンを選びます。
3. GitHub の Variable `MIX_DOMAIN` にドメイン（例 `mix.example.com`。`https://` やパスは付けない）を登録します。workers.dev の URL を閉じるなら、Variable `MIX_WORKERS_DEV` を `false` にします。
4. Actions →「deploy-worker」を手動で実行します。Worker にそのドメインが付き（DNS レコードと証明書は Cloudflare が自動で作る）、次が自動でそろいます。
   - Access：Worker 単位で守っているので、独自ドメインも同じログインの対象になります
   - 毎日の同期が使う URL（`worker/deployment.json`）と、デプロイ後の「ログイン画面に送られるか」の確認先
   - workers.dev を閉じた場合の起動確認（Access の認証情報を独自ドメインに送る `CF_ACCESS_READINESS_ORIGIN`）
5. スマホで独自ドメインの URL を開き、ログインし直してホーム画面に追加し直します（ログインはドメインごとです）。

実際のドメイン名は GitHub の Variable にだけ書き、公開リポジトリのコードには書きません（`worker/domain.mjs` が読む）。

**以前の Worker（`yt-music-mix`、Workers Builds で自動ビルド）から移るとき**
1. 「セットアップ」の 3.・4. を済ませ、Actions →「deploy-worker」→「Run workflow」で新しい Worker を作ります。
2. 古い Worker に残っていた「追加」「却下」で未反映のものは、先に一度同期を走らせて反映しておくと確実です（反映済みの決定は `data/decisions.yaml` に残っているので、却下した曲が再び提案されることはありません）。
3. 古い Worker の Settings → Build で Git リポジトリとの接続を外し、Worker（`yt-music-mix`）と、その Access のアプリケーションを削除します。同期用のサービストークンは、そのまま使い回せます（GitHub の Secrets `CF_ACCESS_CLIENT_ID`・`CF_ACCESS_CLIENT_SECRET` もそのまま）。
4. GitHub の Secret `MIX_WORKER_URL` は不要になったので削除します。

**注意**
- **ログイン後のアプリ起動:** ログイン画面を経由した直後は、YouTube Music アプリではなくブラウザで開くことがあります。2回目以降（ログイン済み）は、そのままアプリが開きます。ブラウザで開いてしまう場合は `?app=intent` を付けてください。
- **iPhone:** 別ドメインからのリダイレクトではアプリが開かず、Safari で Web 版の YouTube Music が開きやすくなります（画面上部のバナーからアプリに切り替えられます）。
- **一時リスト:** 時間がたつと使えなくなるので、保存用ではなく「今聴く」用です。残したいときは、YouTube Music の再生画面の「保存」から再生リストに保存できます。
- **非公式の仕組み:** `watch_videos` は YouTube の公式APIではないので、仕様が変わると動かなくなる可能性があります。一時リストを作れなかったときは、`watch_videos` の URL を直接開きます（YouTube のアプリかブラウザで再生されます）。
- **再生できない曲:** YouTube Music で再生できない動画は、リストの中でグレー表示になるか、飛ばされます。
- **索引の反映:** 毎日の同期のあと、「deploy-worker」が終わる（数分）と新しい曲が選ばれるようになります。メニューに索引の日時が出ます。
- **手元での確認:** Node.js 24.22 以上で `cd worker && npm ci && npm test && npm run typecheck`。`npm run dev` で手元のサーバーが立ちます（Access がないので、画面はすべて 403 になります）。決定の保存先の形（`worker/db/schema.ts`）を変えたら `npm run db:generate` でマイグレーションを作って commit します。

## バックアップと復元
`data/playlists/*.yaml` の各曲には `status` が付きます。

| status | 意味 |
|---|---|
| present | 再生リストに入っている |
| unavailable | 入っているが動画が削除・非公開（タイトル等は消える前の記録を保持） |
| missing | 以前は入っていたが、今はない |
| pending | 入るはずだが、クォータの都合で未追加（次回追加） |
| failed | 追加に失敗（エラー理由つき） |

再生リストが壊れたら、Actions →「playlist-tools」で command に `restore` を選び、playlist に台帳の再生リスト名（例 `アリスチャンネル`）を入れて実行します。
- dry_run のまま：消えた曲を確認
- （ほかに `probe_channel`：channel にチャンネルID、videos に調べたい動画IDや再生リストIDを入れると、チャンネルの動画がアップロード一覧・棚・公開再生リスト・リリースのどこにあるかをサマリーに出します。読み取りだけです）
- dry_run を外す：消えた曲を元の再生リストに戻す
- to_new に名前（例 `アリスチャンネル（復元）`）を入れる：その名前で新しい再生リストを作って丸ごと復元
過去のある時点の状態は `git log -p data/playlists/アリスチャンネル.yaml` でたどれます。

## クォータについて
1日1万ユニットです。読み取りは50件ごとに1、再生リストへの追加は1件50、検索は1回100ユニットかかります。チャンネルの新着取得は、1チャンネルあたり毎日3〜4ユニット（アップロード一覧・棚・公開再生リストの一覧・再生リストの件数）に、件数が変わった再生リストの読み直し分が加わります。毎日の差分更新なら数百ユニットで済みます。足りない分は `pending` として翌日に回ります。

入れる予定の曲が多くて入りきらない日は、「未仕分け」と「その他の曲」への追加を、システムが入れる代わりに**手動で追加してほしい曲**としてお渡しします（`hand_add`。空いたクォータはほかの再生リストに使います）。ミックスAPIのメニューの一番上にお知らせが出るので、「手動で追加してほしい曲」を開き、ボタンで一時リストを **YouTube Music アプリ**で開いて、まとめて再生リストに保存してください（50曲ずつ。YouTube アプリでは一時リストをまとめて保存できず、1曲ずつの保存になります）。入れない曲は、先に曲の一覧で「管理しない」にすると一時リストから外れます。次の同期で確認し、入っていれば一覧から消えます。

システムが入れる予定だったのにクォータの都合で入れられなかった曲（**書き込み待ち**。どの再生リストでも）も、同じ「手動で追加してほしい曲」に「書き込み待ち」の印を付けて載せます。待てば次の同期以降にシステムが入れますが、先に手動で入れてもかまいません（入っている曲は入れません）。

## 制限
- ショートの判定はAPIにないため、61秒未満または `#shorts` を含むものを除外しています（3分までのショートは取りこぼす場合あり）。
- 重複除去と昇格の判定は、タイトルから取り出した曲名に頼っています。タイトルの書き方が大きく違うと同じ曲と判定できず、両方入ることがあります（`exclude_video_ids` で調整）。
- 概要欄に @ハンドルやURLを書かず、名前だけでクレジットしている動画は「その他○○」・特別再生リストの自動判定から漏れます（`aliases` を書けば名前でも探しますが、その場合は「未仕分け」で確認します）。
- 曲名の照合は、タイトルから取り出した「曲名の候補」で行います（[docs/config.md](docs/config.md) の「曲名の照合」）。完全一致で原曲の手がかりがある曲だけを自動で追加し、部分一致や手がかりのない曲は確認に回します。タイトルの書き方によっては曲名の候補をうまく取り出せないので、レポートの確認候補を見て `include_video_ids` / `exclude_video_ids` で調整してください。短い曲名や一般的な単語は誤判定しやすいので、`ignore_words`（その語の部分だけ伏せて照合）か `exclude_keywords`（その語があれば除外）で調整してください。曲名を含む別の曲名が `songs` にあれば、自動で伏せます。
- メンバー限定の動画を見分ける項目は API にないため、タイトルの表記（「メン限」「メンバー限定」など）と、取得できればメンバー限定の一覧（非公式）で判定しています。表記のないメンバー限定の動画は、一覧が取れない場合に見分けられません（`exclude_video_ids` で調整）。
- チャンネルの動画は、アップロード一覧・チャンネル情報のアップロード一覧・棚の再生リスト・公開しているリリース（`OLAK5uy_…`）から取ります。どこにも出ていない動画（棚に出ていない普通の再生リストにだけある限定公開の動画など）は取れません。気になるチャンネルは、Actions →「playlist-tools」の `probe_channel` で、どの取得元に何があるかを調べられます（読み取りだけ。数ユニット）。
- 「その他○○」は監視しているチャンネルの動画から探します。それ以外のチャンネルも探すには `search: true` を使います。

## 別の認証方法（自前の OAuth クライアント）
Google Cloud の OAuth 同意画面を「本番環境」に公開できる場合、またはブランドアカウントを使う場合の方法です（「テスト」状態のままだと、トークンが7日で失効します）。

1. [Google Cloud Console](https://console.cloud.google.com/) でプロジェクトを作成し、**YouTube Data API v3** を有効化
2. OAuth 同意画面（Google Auth Platform）を作成（対象：外部）し、公開ステータスを「本番環境」に変更
3. 「クライアント」→ 種類「デスクトップアプリ」で作成し、JSONをダウンロード
4. 手元で次を実行し、ブラウザで再生リストを持っているチャンネルを選んで許可
   ```bash
   python3 -m venv .venv && source .venv/bin/activate
   pip install -r requirements.txt && pip install google-auth-oauthlib
   python scripts/get_token.py client_secret_xxx.json
   ```
5. 表示された `YT_CLIENT_ID` `YT_CLIENT_SECRET` `YT_REFRESH_TOKEN` を Secrets に登録（`YT_TOKEN_URL` は登録しない）。この方式なら、手元でも `export` して `python -m ytpl.pull_config` などを実行できます

## セキュリティ

### システム側の対策
- **削除しない:** 再生リストから曲を消す API は実装していません。追加先も `config.yaml` で管理している再生リストだけです（ただし YouTube のトークン自体には削除の権限もあるので、下の「秘密の扱い」が重要です）。
- **外部の人に入れさせない:** 概要欄の @ハンドル/チャンネルIDで自動追加するのは、**監視しているチャンネルの動画**が**今の @ハンドル**（またはチャンネルID）を書いている場合だけです。検索で見つけた監視外のチャンネルの動画や、過去の @ハンドルだけで一致した動画は、自動では入れず「未仕分け」と追加の提案で確認します。
- **追加の提案の決定:** Worker は「今の提案にある曲と提案先」だけを受け付け、同期側でも、その曲がその提案先の確認候補かを確かめてから追加します。どちらかの記録が改ざんされても、提案になかった曲は入りません。「別の再生リストへ追加」の追加先も、管理している再生リスト（未仕分け・却下・管理外を除く）だけを受け付けます。
- **YouTube の認証:** Apps Script は、GitHub の公開鍵で OIDC トークンの署名を確かめ、発行元・宛先・期限・使い回し・リポジトリ（とID）・main ブランチ・ワークフロー（`sync.yml` と `tools.yml`）・GitHub のランナーかを照合してから、YouTube のトークンを返します。
- **Worker の認証:** 画面と「追加」「却下」の送信は、Cloudflare Access でログインしたこの Cloudflare アカウントのメンバー（`ALLOWED_EMAILS` があればそのアドレス）だけが使えます。同期用 API は、Access を通った同期用のサービストークン（`SYNC_CLIENT_ID`）であることに加えて、Apps Script と同じく GitHub の OIDC トークンで確かめ、この非公開リポジトリ（とID）の main ブランチの `sync.yml` からの呼び出しだけを受け付けます（使い回しは D1 に記録して拒否）。認証されていないリクエストは Access が Worker に届く前に止めるので、Worker のリクエスト数を使い切らせる攻撃も受けにくくなっています。合言葉のような独自の鍵は使いません。
- **依存の固定:** GitHub Actions はコミットの SHA で、Python のパッケージはバージョンとハッシュで固定しています（`requirements.in` を変えたら `pip-compile` で `requirements.txt` を作り直す）。Worker の npm パッケージは `package-lock.json` で固定しています。Actions の権限はジョブごとに最小にしています。

### 設定しておくこと（非公開リポジトリ・各サービス）
1. **二段階認証:** Google（YouTube のアカウント）、GitHub、Cloudflare のすべてで有効にします。どれか1つでも乗っ取られると、ここにある対策はすべて迂回されます。
2. **main ブランチの保護:** 非公開リポジトリの Settings → Rules → Rulesets → New branch ruleset で、対象を `main` にし、**Block force pushes** と **Restrict deletions** を有効にします。バックアップ（`data/`）の履歴を消されないようにするためです。プルリクエストの必須化はしません（同期が直接 push するため）。
3. **秘密の扱い:** Apps Script は、GitHub の OIDC トークン（その実行専用・数分で失効・使い回し不可）を確かめてからトークンを返すので、保存しておく秘密はありません。守るべきなのは、**非公開リポジトリの main ブランチと、`.github/workflows/sync.yml`・`tools.yml` の中身**です（ここを書き換えられると、YouTube のトークンを受け取るジョブを作れてしまう）。共同編集者を増やさず、ワークフローの変更は内容を確かめてから取り込んでください。Apps Script のプロジェクトも、自分以外を編集者にしないでください。Cloudflare の API トークン（`CLOUDFLARE_API_TOKEN`）を使うのはデプロイのジョブだけです。漏れた疑いがあれば、Cloudflare の My Profile → API Tokens で無効にして作り直します。同期用のサービストークンが漏れた疑いがあれば、Zero Trust で失効させて作り直し、GitHub の Secrets を更新して「deploy-worker」を実行します（このトークンだけでは同期用 API も使えません）。
4. **Cloudflare の GitHub 連携:** 使いません（デプロイは GitHub Actions から）。以前の方式で入れた「Cloudflare Workers and Pages」の GitHub App は、GitHub の Settings → Applications → Installed GitHub Apps から外して構いません。
5. **依存の更新:** `.github/dependabot.yml` により、Actions・Python・Worker の依存の更新が月1回プルリクエストで届きます。中身（変更履歴）を確認してからマージしてください。

## 開発
```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt && pip install pytest
pytest -q                     # 偽APIを使ったテスト
node --test gas/test/*.test.mjs   # Apps Script の OIDC 検証のテスト
(cd worker && npm ci && npm test && npm run typecheck)   # ミックスAPI（Node.js 24.22 以上）
python -m ytpl.check          # config.yaml の整合性チェック（--fix で整形も）
python -m ytpl.sync --dry-run # 手元で試す（自前の OAuth クライアントの環境変数が必要。Apps Script の方式では Actions の dry_run を使う）
```
