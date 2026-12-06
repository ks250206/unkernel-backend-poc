# Kodama — unkernel ブラウザ内バックエンド PoC

**[GitHub Pages で Kodama を開く](https://ks250206.github.io/unkernel-backend-poc/)**

自分だけの X 風タイムライン。投稿とコメントを作成・編集・削除でき、AI を接続すると新しい投稿やコメントに Codex または Claude が返信します。既存の投稿にも個別に返信を依頼できます。

## 使い方

1. デモを開き、「ブラウザ内サーバー」が「稼働中」になるまで待ちます。初回は unkernel とアプリ入りの Alpine を取得します。投稿とコメントは Pages を開くだけで使えます。WebAssembly JSPI 対応ブラウザが必要です（例：Chrome / Edge 137 以降）。
2. 本文を入力して「投稿する」を押します。各投稿の「コメント」からスレッドを開けます。鉛筆で編集、ごみ箱で削除できます。
3. 「AI を接続」でプロバイダーと認証方法を選びます。接続後は、本文を保存した時点でゲスト内の返信ワーカーが動きます。「AI 返信」タブで返信をまとめて読めます。

投稿は端末・ブラウザごとの SQLite に残ります。PHP 版で保存した投稿とコメントも同じデータベースから読み出します。同じタイムラインを開けるのは一度に一つのタブです。サイトデータを消すと投稿も消えます。

## AI 接続

| 設定 | 必要なもの | 通信 |
| --- | --- | --- |
| Codex / API キー | OpenAI API キー | ブラウザから公式 Responses API へ |
| Claude / API キー | Anthropic API キー | ブラウザから公式 Messages API へ |
| Codex / サブスクリプション | Codex を利用できる ChatGPT プラン。セキュリティ設定でデバイスコード認証を許可 | Tailscale の出口ノードまたは Wisp 経由でデバイス認証 |
| Claude / サブスクリプション | Claude Code を利用できるプラン | Tailscale の出口ノードまたは Wisp 経由でブラウザ認証 |

**API キー**を使う場合はデモ画面にキーを入力するだけです。API 利用分には各社の API 料金が適用されます。ゲスト内の CLI から通信したい場合は「API キー（ゲスト通信）」で経路を選べます。

### スマホだけでサブスクリプションを使う

1. iPhone または Android の Tailscale アプリで端末を出口ノードとして公開し、tailnet の管理画面で承認します。ゲストを登録するアカウントには、その出口を利用する権限が必要です。[出口ノードの設定](https://tailscale.com/docs/features/exit-nodes/how-to/setup)
2. Pages の「AI 接続設定」で「サブスクリプション」→「Tailscale 出口ノード」→「Tailscale を有効にして再起動」を選びます。再起動後も投稿とコメントは残ります。
3. 「Tailscale にログイン」を開き、同じ tailnet にゲストを登録します。Pages に戻り、「出口ノード」からスマホを選び、「出口ノードが利用可能です」と表示されるまで待ちます。
4. 返信モデルを選んで「接続する」を押し、下記の手順で AI の契約アカウントにログインします。

**出口一覧が空の場合**　管理画面に表示される `kodama` はブラウザ内のゲストです。スマホ本体の行で「… → Edit route settings → Use as exit node」をオンにして保存し、開いている Pages に戻ります。端末一覧は自動で更新されます。スマホが「ゲストから見える端末」にも出ない場合は、両者が同じ tailnet にいるか確認してください。承認済みで独自のアクセス制御を使っている場合は、ゲストに出口を使う権限（`autogroup:internet` 宛て）があるか管理者に確認してください。[Tailscale の端末一覧](https://login.tailscale.com/admin/machines) · [出口が表示されない場合](https://tailscale.com/docs/features/exit-nodes/troubleshooting)

Tailscale は unkernel SDK に内蔵されています。ゲストはこのブラウザに保存したノード鍵で同じ端末として参加し、選択した出口に DNS と外向き IPv4 通信を送ります。出口がオフラインになると通信は止まります。Wisp サーバーの設置は不要です。再読み込み後も通信経路と出口ノードの選択を復元します。以前の一時ノードから移行する際は初回だけ再登録してください。「このブラウザの Tailscale 登録を解除」でログアウトし、保存した鍵を削除できます。ブラウザのサイトデータを消した場合も次回は再登録が必要です。[unkernel の仕様](https://github.com/pithings/unkernel/blob/b033dc7/docs/1.sdk/5.tailscale.md)

### Wisp を使う場合

通信経路で「Wisp リレー」を選びます。同じ PC で次を実行すると、Pages 上のデモから同梱のループバック専用リレーを利用できます。Node.js 24 以降が必要です。

```sh
git clone https://github.com/ks250206/unkernel-backend-poc.git
cd unkernel-backend-poc
npm ci
npm run relay
```

デモの「AI 接続設定」で「サブスクリプション」を選び、リレー欄を `ws://127.0.0.1:5001/wisp/` にします。ブラウザにローカルネットワークの許可を求められたら、この接続を許可してください。スマートフォンなど別端末からは、その端末から到達できる自分の `wss://` リレーを指定します。

- **Codex** — 「接続する」を押すと Alpine 内で `codex login --device-auth` が起動します。表示された公式リンクを開き、コードを入力して承認します。[Codex の認証](https://developers.openai.com/codex/auth/)
- **Claude** — トークン欄を空にして接続すると、ゲスト内で公式の `claude setup-token` が起動します。「Claude で認証する」を開き、表示されたコードを Pages に戻って入力します。発行済みのセットアップトークンも利用できます。[Claude Code の認証](https://code.claude.com/docs/en/authentication)

### 返信モデル

Codex の候補は固定バージョンの公式 CLI の `codex debug models --bundled` から取得して同梱しています。ログインや CLI のダウンロード前から選べます。Claude は Haiku、Sonnet、Opus、Fable の別名から選べます。選んだモデルは毎回の返信で CLI に渡します。利用可能なモデルは契約や API アカウントによって異なります。「既定のモデル」は従来の設定を使います。[モデル選択の参考実装](https://github.com/ks250206/llm-sync-write)


初回の AI 接続時に、選んだ公式 arm64 CLI だけを npm レジストリから取得し、SHA-512 を照合します。Codex は約 148 MiB、Claude は約 177 MiB のダウンロードで、圧縮ファイルと展開した実行ファイルをブラウザの端末内ストレージ（OPFS）に分割して書き込みます。初回に使う容量の目安は Codex が約 423 MiB、Claude が約 557 MiB です。途中でタブが再読み込みされたら「接続する」を押してください。取得は保存済みの位置から、展開は保存済みの圧縮ファイルから再開します。展開済みの CLI は次回も再利用します。キー・トークンはゲストプロセスのメモリに、Codex のログインファイルは一時領域 `/run` に置きます。再読み込み後は再接続が必要です。GitHub や Actions に認証情報を登録する必要はありません。

## どこで何が動くか

```text
GitHub Pages ── HTML・JS・unkernel.wasm・Alpine イメージを配信
                       ↓
ブラウザタブ ── Web Worker ── unkernel（WebAssembly の Linux カーネル）
                              └─ Alpine Linux / aarch64
                                  ├─ kodama-server（Laravel for Rust）← vm.fetch() / vsock
                                  ├─ SQLite → ext4 仮想ディスク → IndexedDB
                                  └─ 返信ワーカー → kodama-reply → codex exec / claude -p
```

- **Laravel for Rust 0.2.0** の HTTP ルーターと入力検証を Rust バイナリ内で実行します。`GET /api/status` は稼働中のフレームワークのバージョン（`laravel::VERSION`）を返します。[公式アプリ構成](https://github.com/laravel/rust) · [フレームワーク本体](https://github.com/laravel/rust-framework)
- **タイムライン API** が 280 文字の検証、親子関係、重複送信の抑止、編集の競合検出、返信キューを扱います。親の削除は外部キーでコメントにも反映します。
- **ゲスト内の返信ワーカー** がプロバイダーに合わせて公式 CLI を起動します。コメントには親投稿の本文を添え、返ったテキストを元の投稿のバージョンに結び付けます。処理中に編集・削除された古い版の応答は破棄します。
- **推論**は選択したプロバイダーで行います。API キーモードはゲストのループバック上のゲートウェイと unkernel のホストコマンドで公式 HTTPS API に接続します。Wisp モードではゲストが TLS の終端です。リレーは宛先への TCP 通信を中継します。
- **失敗時**も投稿は残ります。認証・利用枠・ネットワークを確認して「返信を再試行」できます。タブを閉じて中断した処理も次の起動時に再試行できます。

## ローカルビルドとテスト

Linux（x86_64 または aarch64）で、Node.js 24 以降、rustup、Zig 0.15.2、`mkfs.erofs`（erofs-utils）を使います。Cargo がプロジェクト指定の Rust を選び、HTTP サーバーと返信用の実行ファイルを `aarch64-unknown-linux-musl` 向けにビルドします。Alpine 公式 minirootfs と署名付きパッケージから、一般ユーザー権限で unkernel 用の EROFS を作ります。Docker は不要です。GitHub Actions でも同じコマンドを実行します。

Ubuntu では、Node.js と rustup に加えて次のツールを用意します。

```sh
sudo apt-get install erofs-utils
python3 -m pip install --target .build/zig ziglang==0.15.2
export PATH="$PWD/.build/zig/ziglang:$PATH"
```

```sh
npm ci
npm run build
npm test
npm run serve
```

ローカル版は **http://127.0.0.1:3000/unkernel-backend-poc/** で開けます。`npm test` は本物の unkernel とビルド済み Alpine で CRUD、入力検証、再起動後の永続化、削除の連鎖、Rust 経由の返信保存をテストします。CI の返信テストは固定 CLI をマウントするため認証も課金も発生しません。その固定 CLI はデモに含まれません。

`main` への push で GitHub Actions が同じイメージをビルド・テストし、Pages にデプロイします。

## 使用素材

[unkernel とソース](https://github.com/pithings/unkernel/tree/b033dc7) · [Alpine Linux](https://alpinelinux.org/) · [Laravel for Rust](https://github.com/laravel/rust) · [Codex](https://github.com/openai/codex) · [Claude Code](https://code.claude.com/docs/) · [Lucide](https://lucide.dev/) · [DM Sans / DM Serif Text](https://fonts.google.com/?query=DM) · [山岳写真（Unsplash）](https://images.unsplash.com/photo-1464822759023-fed622ff2c3b) · [unkernel の第三者ライセンス](https://ks250206.github.io/unkernel-backend-poc/licenses/unkernel-THIRD-PARTY.md)
