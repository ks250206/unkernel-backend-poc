# Kodama — unkernel ブラウザ内バックエンド PoC

**[GitHub Pages で Kodama を開く](https://ks250206.github.io/unkernel-backend-poc/)**

自分だけの X 風タイムライン。投稿とコメントを作成・編集・削除でき、AI を接続すると新しい投稿やコメントに Codex または Claude が返信します。既存の投稿にも個別に返信を依頼できます。

## 使い方

1. デモを開き、「ブラウザ内サーバー」が「稼働中」になるまで待ちます。初回は unkernel とアプリ入りの Alpine を取得します。WebAssembly JSPI 対応ブラウザが必要です（例：Chrome / Edge 137 以降）。
2. 本文を入力して「投稿する」を押します。各投稿の「コメント」からスレッドを開けます。鉛筆で編集、ごみ箱で削除できます。
3. 「AI を接続」でプロバイダーと認証方法を選びます。接続後は、本文を保存した時点でゲスト内の返信ワーカーが動きます。「AI 返信」タブで返信をまとめて読めます。

投稿は端末・ブラウザごとの SQLite に残ります。同じタイムラインを開けるのは一度に一つのタブです。サイトデータを消すと投稿も消えます。

## AI 接続

| 設定 | 必要なもの | 通信 |
| --- | --- | --- |
| Codex / API キー | OpenAI API キー | ブラウザから公式 Responses API へ |
| Claude / API キー | Anthropic API キー | ブラウザから公式 Messages API へ |
| Codex / サブスクリプション | Codex を利用できる ChatGPT プラン。セキュリティ設定でデバイスコード認証を許可 | Wisp 経由で公式 CLI がログイン |
| Claude / サブスクリプション | Claude Code を利用できるプラン。自分の Claude Code で発行したセットアップトークン | Wisp 経由で公式 CLI が接続 |

**API キー**を使う場合はデモ画面にキーを入力するだけです。API 利用分には各社の API 料金が適用されます。「API キー（Wisp 経由）」も選べます。

**サブスクリプション**を使う場合は、ゲストが公式サービスと TLS 通信するための Wisp リレーを用意します。同じ PC で次を実行すると、Pages 上のデモから同梱のループバック専用リレーを利用できます。Node.js 24 以降が必要です。

```sh
git clone https://github.com/ks250206/unkernel-backend-poc.git
cd unkernel-backend-poc
npm ci
npm run relay
```

デモの「AI 接続設定」で「サブスクリプション」を選び、リレー欄を `ws://127.0.0.1:5001/wisp/` にします。ブラウザにローカルネットワークの許可を求められたら、この接続を許可してください。スマートフォンなど別端末からは、その端末から到達できる自分の `wss://` リレーを指定します。

- **Codex** — 「接続する」を押すと Alpine 内で `codex login --device-auth` が起動します。表示された公式リンクを開き、コードを入力して承認します。[Codex の認証](https://developers.openai.com/codex/auth/)
- **Claude** — 自分の端末で `claude setup-token` を実行して契約アカウントで承認し、発行されたトークンをデモの入力欄に貼り付けます。ゲスト内の公式 Claude Code が `CLAUDE_CODE_OAUTH_TOKEN` として利用します。[Claude Code の認証](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token)

初回の AI 接続時に、選んだ公式 arm64 CLI だけを npm レジストリから取得し、SHA-512 を照合します。Codex は約 148 MiB、Claude は約 177 MiB のダウンロードで、展開後の実行ファイルをブラウザにキャッシュします。キー・トークン・CLI の認証ファイルはゲストの `/run`（メモリ上）に置くため、再読み込み後は再接続が必要です。GitHub や Actions に認証情報を登録する必要はありません。

## どこで何が動くか

```text
GitHub Pages ── HTML・JS・unkernel.wasm・Alpine イメージを配信
                       ↓
ブラウザタブ ── Web Worker ── unkernel（WebAssembly の Linux カーネル）
                              └─ Alpine Linux / aarch64
                                  ├─ Laravel HTTP API ← vm.fetch() / vsock
                                  ├─ SQLite → ext4 仮想ディスク → IndexedDB
                                  └─ 返信ワーカー → Rust → codex exec / claude -p
```

- **Laravel** が 280 文字の検証、親子関係、重複送信の抑止、編集の競合検出、返信キューを扱います。親の削除は外部キーでコメントにも反映します。
- **Rust** がプロバイダーに合わせて公式 CLI を起動します。コメントには親投稿の本文を添え、返ったテキストを元の投稿のバージョンに結び付けます。処理中に編集・削除された古い版の応答は破棄します。
- **推論**は選択したプロバイダーで行います。API キーモードはゲストのループバック上のゲートウェイと unkernel のホストコマンドで公式 HTTPS API に接続します。Wisp モードではゲストが TLS の終端です。リレーは宛先への TCP 通信を中継します。
- **失敗時**も投稿は残ります。認証・利用枠・ネットワークを確認して「返信を再試行」できます。タブを閉じて中断した処理も次の起動時に再試行できます。

## ローカルビルドとテスト

Node.js 24 以降と Docker Buildx を使います。ビルドは Alpine arm64 のパッケージと Laravel を収録した EROFS を作り、Rust 実行ファイルを arm64-musl 向けにクロスコンパイルします。

```sh
npm ci
npm run build
npm test
npm run serve
```

ローカル版は **http://127.0.0.1:3000/unkernel-backend-poc/** で開けます。`npm test` は本物の unkernel とビルド済み Alpine で CRUD、入力検証、再起動後の永続化、削除の連鎖、Rust 経由の返信保存をテストします。CI の返信テストは固定 CLI をマウントするため認証も課金も発生しません。その固定 CLI はデモに含まれません。

`main` への push で GitHub Actions が同じイメージをビルド・テストし、Pages にデプロイします。

## 使用素材

[unkernel とソース](https://github.com/pithings/unkernel/tree/b033dc7) · [Alpine Linux](https://alpinelinux.org/) · [Laravel](https://github.com/laravel/framework) · [Codex](https://github.com/openai/codex) · [Claude Code](https://code.claude.com/docs/) · [Lucide](https://lucide.dev/) · [DM Sans / DM Serif Text](https://fonts.google.com/?query=DM) · [山岳写真（Unsplash）](https://images.unsplash.com/photo-1464822759023-fed622ff2c3b) · [unkernel の第三者ライセンス](https://ks250206.github.io/unkernel-backend-poc/licenses/unkernel-THIRD-PARTY.md)
