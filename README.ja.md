# Pi Bot

**Pi に頼みたいことを伝えるだけ。AI Bot のチームがあなた自身のコンピューター上で計画して実行し、リスクのある手順はすべてあなたの OK を待ちます。外出先からスマートフォンで承認することもできます。** オープンソース、ローカルファースト。macOS、Windows、Linux で動作し、Android アプリもあります。[pi](https://github.com/earendil-works/pi) エージェントカーネル上に構築されています。

- **安全が標準。** コマンドはサンドボックスで実行され、すべてのツール呼び出しは 1 つのポリシーエンジンを通り、すべての変更が一覧表示されてレビューできます。macOS では自動チェックポイントから元に戻せます。
- **どこからでも承認。** Android アプリはエンドツーエンドで暗号化された接続でコンピューターとつながります。スマートフォンで承認すると、Bot が作業を終えて結果を送り返します。
- **コーディングエージェントも一緒に。** Claude Code、Codex、Cursor、OpenCode、Antigravity が Bot として参加し、ダイレクトチャットにもグループにも入れます。同じ承認を通ります。
- **あなたのもの。** Apache-2.0、テレメトリなし。Ollama のローカルモデルやご自身の API キーを使えます。

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
  <a href="https://github.com/pibotspace/PiBot/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/pibotspace/PiBot?include_prereleases"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux%20%7C%20Android-lightgrey">
  <a href="https://pibot.space"><img alt="Website" src="https://img.shields.io/badge/website-pibot.space-8b5cf6"></a>
  <a href="https://pibot.space/en/guides/"><img alt="Docs" src="https://img.shields.io/badge/docs-pibot.space%2Fen%2Fguides-0ea5e9"></a>
</p>

<p align="center">
  <a href="docs/assets/pibot-intro-60s.mp4"><img src="docs/assets/pibot-intro-15s.gif" width="800" alt="15 秒でわかる Pi Bot (クリックすると音声付きの 60 秒の動画を再生します)"></a>
</p>

<p align="center">▶ <a href="docs/assets/pibot-intro-60s.mp4">60 秒の動画を見る</a> · <a href="https://pibot.space">ダウンロード</a> · <a href="docs/guide/README.md">ユーザーガイド</a> · <a href="https://pibot.space/en/guides/">オンラインドキュメント</a></p>

[English](README.md) · [中文](README.zh-CN.md) · [日本語](README.ja.md) · [Türkçe](README.tr.md)

Pi Bot は、名前を持つ Bot のチームがあなた自身のコンピューター上で作業するデスクトップアプリです。Bot と直接チャットしたり、複数の Bot をグループチャットに入れたりして作業フォルダーを渡すと、Bot は計画を立て、コマンドを実行し、ファイルを編集し、互いに作業を引き継ぎます。リスクのある手順はすべてあなたの承認を待ちます。「頭脳」もあなたのマシン上で動作します。チャット、ファイル、メモリ、キーはローカルに保存され、あなたが送信したプロンプトを見るのは、あなたが選んだモデルプロバイダーだけです。

Web サイトとダウンロード: <https://pibot.space> · ユーザーガイド: [docs/guide](docs/guide/README.md) · オンラインドキュメント（英語）: <https://pibot.space/en/guides/>

## Sponsors

<a href="https://modelgo.ai/?utm_source=pibot&amp;utm_medium=sponsorship&amp;utm_content=readme&amp;campaign_id=pibot&amp;ad_group_id=readme" target="_blank" rel="noopener noreferrer">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/sponsors/modelgo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/sponsors/modelgo-light.svg" />
    <img src="docs/assets/sponsors/modelgo-light.svg" alt="ModelGo" height="36" />
  </picture>
</a>

One API key, every model.

## 最新情報

**v0.4.0**
- **作業を中断しにくいコンピューター操作。** macOS、Windows、X11 を使用する Linux では、Bot がバックグラウンドで作業でき、ポインターの横に Bot の小さなアバターが表示されます。マウスやキーボードを使う必要があるときは、通常は先に確認し、終わったら元のウィンドウに戻そうとします。フォームの入力内容や保存結果、Finder とエクスプローラーでのファイル名の変更も確認します。
- **パソコン上での音声入力。** Settings › Voice で有効にしてモデルをダウンロードします。Mac では ⌘⇧M、Windows と Linux では Ctrl+Shift+M でチャットに音声入力できます。両方のモデルがある場合、初期設定では話しながら文字が表示され、間を置くと修正されます。Accurate only では話し終えてから表示されます。音声はパソコン内で処理されます。
- **会話モード。** Bot の作業中でも、別のアプリを使いながらでも話しかけられます。「stop」でタスクを終了、「wait」で一時停止、「continue」で再開、「goodbye」で会話モードを終了します。最初のメッセージは送信前に少しの間取り消せます。Bot の名前で話し始めると、この待ち時間を省けます。中国語と英語での音声での返答にも対応しています。起動時は毎回オフです。オンにすると、ミュートするかオフにするまでマイクが音を拾います。
- **選択肢と承認。** 選択肢の名前を言って選べます。リスクの高い操作も「no」と言って拒否できます。承認するには Live Island または Pi Bot のウィンドウで「Allow」をクリックします。Live Island でリスクの高い操作を承認するときは、確認ボタンをもう一度クリックします。
- **送信のたびに 1 回確認。** メッセージやメールの送信を Bot に頼むと、文字でも音声でも、Pi Bot が送信と認識した操作ごとに 1 回確認します。予約送信や YOLO でも同じです。確認カードは詳細を開いた状態で表示されます。自分で設定したルーティンはこれまでどおりです。
- **「Stop」でタスク全体を終了。** コンピューター操作中に Live Island の「Stop」を押すと、タスクと、そのタスクが始めたバックグラウンドコマンドが終了するようになりました。
- **ファイルの扱い。** ホームフォルダー全体やドライブの最上位を一覧表示・検索する前に、YOLO でも確認します。デスクトップ、書類、ダウンロードにある、指定していないファイルを読むときも確認する場合があります。以前の許可や自分で設定したルーティンによって確認の有無が変わります。
- **外部 Agent の作業中も続けて送信。** Claude Code、Codex、Antigravity などの外部 Agent が作業中でも、続けて入力したり話しかけたりできます。メッセージは待機し、その回の作業が終わると順番に処理されます。
- **モデルの追加。** Claude Opus 5.6 と Sonnet 5.6 に対応しました。Apple シリコン搭載 Mac では oMLX でローカルモデルを利用できます。自分のパソコンで動くモデルでは、タスクの途中でツールを追加しても、最初から読み直さなくなりました。長い会話が要約されたあとも、ツール一覧を読み直しません。
- **スマートフォンからの追加メッセージ。** 作業中の Bot にメッセージを追加している間に接続が切れても、再接続後に 2 回実行されなくなりました。

**既知の制限**
- 会話モードは話者を区別できません。周囲の人の声や動画の音声を指示として受け取ることがあります。Bot がコマンドでインストール済みのプログラムを一覧表示すると、その名前がモデルに送られる場合があります。
- 使用するブラウザーに Pi Bot の拡張機能が接続されていない場合、音声で頼んだウェブページ内の作業 (検索してから開く、再生するなど) は時間がかかり、最後まで終わらないことがあります。拡張機能を接続するか、文字で依頼してください。
- タスクを終了するには「Stop」を押してください。マウスを動かしたりキーを押したりしても、作業が続くことがあります。すでに送られたクリックや貼り付けは停止後に反映される場合があります。お使いのブラウザーでは、Pi Bot 拡張機能 0.0.4.7 が公開されたら更新してください。停止がより早く反映され、まれにクリックやアップロードが 2 回送られる問題も防げます。
- タスクの終了から 2 秒を過ぎて停止した場合、そのタスクが始めたバックグラウンドコマンドは動き続けます。
- 送信の確認カードに宛先を表示できないことがあります。スクリプト内に隠れた送信は認識できない場合があります。Thunderbird のメールへの改行の入力は拒否されます。
- 0.4.0 で WeChat を接続すると、0.3.0 には戻せません。
- スマートフォンの接続が切れている間にパソコンの Pi Bot が再起動すると、作業中の Bot に追加したメッセージが 2 回実行されることがあります。
- Linux のコンピューター操作には X11 が必要です。Wayland には未対応です。ARM 版の Windows と Linux は実機でテストしていません。

以前のバージョン: [Web サイトのリリースノート (英語)](https://pibot.space/en/releases/) ·
[すべてのリリース](https://github.com/pibotspace/PiBot/releases)

## できること

- **Bot とロール。** 名前、ロール (開発者、リサーチャー、ライター、翻訳者など)、独自のモデル、スキル、権限、メモリを持つ Bot を作成できます。
- **ダイレクトチャットとグループチャット。** グループにはコーディネーターがいて、計画を立て、メンバーに手順を割り当て、結果を取りまとめます。計画は実行前にあなたが確認します。
- **作業フォルダーと変更。** Bot はあなたが選んだフォルダーの中で作業します。すべての変更が一覧表示されてレビューでき、macOS では自動チェックポイントから復元できます。
- **承認と権限。** すべてのツール呼び出しは 1 つのポリシーエンジンを通ります。コマンドはサンドボックス ([`@anthropic-ai/sandbox-runtime`](https://github.com/anthropics/sandbox-runtime)) で実行され、承認、コマンド、外部に送信されるものはすべて監査ログに記録されます。
- **コンピューター操作。** あなたの許可を得て、Bot がデスクトップ上のアプリを操作します。可能な場合はバックグラウンドで作業します。Bot があなたのマウスやキーボードを使っている間に操作すると、通常は Bot の入力が止まります。リアルタイム部分には、自社のオープンソースエンジン [PiBot Skydive](https://github.com/pibotspace/pibot-skydive) を使用しています。
- **ルーティンと ToDo。** スケジュール、フォルダー、接続をトリガーとするタスク。
- **接続。** アプリ、MCP サーバー、スキル、ナレッジベース。
- **モデル。** Ollama によるローカルモデル、OpenRouter、ご自身の API キー、対応しているサブスクリプションでのサインイン。
- **その他のデバイス (任意)。** Android アプリ、他のコンピューターやサーバー上のランナー、セルフホストできるリレー、ACP 経由でのエディターからの利用。
- **コミュニティクライアント:** [HarmonyOS NEXT](../../tree/community/harmony) (非公式、作者がメンテナンス)。

Pi Bot は macOS 13 Ventura 以降、Windows 10 / 11、64 ビット Linux で動作します。テレメトリはなく、Pi Bot 自身のサーバーがあなたのチャットやファイルを受け取ることはありません。選択したモデルプロバイダー以外に接続するのは、アップデートの確認、Bot が使用する Web サイトと検索、そしてあなたが有効にした機能 (スマートフォン、ランナー、接続) のみで、それぞれ事前に説明されます。すべての外部への接続については [docs/privacy](docs/privacy/en/outbound-connections.md) を参照してください。

## インストール

<https://pibot.space> からデスクトップアプリをダウンロードし、[はじめに](docs/guide/en/01-getting-started.md)に従ってください。

リリースはまだ Apple Developer ID や Windows のコード署名証明書で署名されていません。

- **macOS の初回起動:** 「検証できません」と表示されたら、システム設定 › プライバシーとセキュリティで **このまま開く** を一度クリックしてください。
- **macOS のアップデート:** 新しい DMG をダウンロードし、Pi Bot をアプリケーションフォルダーにドラッグして置き換えます。データはそのまま残ります。その後キーチェーンの使用を確認されたら **常に許可** を選んでください。選ばないと、保存したキーやスマートフォン接続を読み込めません。
- **Windows:** SmartScreen が表示されたら **詳細情報 › 実行** をクリックしてください。Windows と Linux (AppImage) はアプリ内でアップデートできます。

すべてのインストーラーは GitHub Actions でこのリポジトリからビルドされ、`SHA256SUMS` で検証できます。

## ソースからビルド

必要なもの: [`.nvmrc`](.nvmrc) に記載の Node と pnpm 12。

```sh
git clone https://github.com/pibotspace/PiBot.git
cd PiBot
nvm use
pnpm install
pnpm dev        # start the desktop app in development
```

開発用のデータをインストール済みの Pi Bot と分けておくには、`PIBOT_DATA_DIR` を設定します。その他のコマンド:

| コマンド | 目的 |
|---|---|
| `pnpm check` | frozen install、型チェック、lint、ポリシーマトリクス、テスト |
| `pnpm check:changed [base]` | 変更された部分に限定した同じチェック |
| `pnpm verify` | `check`、ビルド、レンダラーのスモークテスト、エンドツーエンドの受け入れテストスイート |
| `pnpm build` | electron-vite ビルド (インストーラーなし) |

## リポジトリ構成

| パス | 内容 |
|---|---|
| `apps/desktop` | Electron アプリ (メインプロセス、レンダラー、パッケージング) |
| `apps/mobile` | Android アプリ (React Native + Expo) |
| `apps/relay` | スマートフォンとランナーの接続用リレー (Cloudflare Worker) |
| `apps/runner`, `apps/cli` | ヘッドレスランナーとコマンドラインのエントリーポイント |
| `apps/plugins` | 同梱プラグイン (MCP とスキルのいずれかまたは両方) |
| `packages/teams/builtin` | オフラインで使うために同梱されたロールとグループ。完全なロールライブラリは [pibot-roles](https://github.com/pibotspace/pibot-roles) にあります |
| `packages/*` | 頭脳とその機能 (5 つのレイヤー)。[AGENTS.md](AGENTS.md) を参照してください |
| `docs/guide`, `docs/privacy` | ユーザーガイドと外部接続に関する説明 |
| `tests`, `tools` | エンドツーエンドのテストスイート、フェイクモデル、開発ツール |

エージェントカーネルは [pi](https://github.com/earendil-works/pi) で、npm の依存関係としてバージョンを固定し、`packages/agent` でのみ使用しています。頭脳は Electron に依存しないため、同じコードがヘッドレスでも動作します。コンピューター操作用のネイティブエンジンは、別のリポジトリ [pibot-skydive](https://github.com/pibotspace/pibot-skydive) (Rust) にあり、リリース版にはバージョンを固定したものが含まれます。

## コミュニティ

Pi Bot の Telegram グループで、質問や使い方の共有、新しいリリースの情報をどうぞ：[t.me/+zzEe3q-8QflkOTJl](https://t.me/+zzEe3q-8QflkOTJl)

## コントリビューション

Issue とプルリクエストを歓迎します。まず [CONTRIBUTING.md](CONTRIBUTING.md) と [AGENTS.md](AGENTS.md) のルールをお読みください。セキュリティの問題は公開の Issue ではなく、[SECURITY.md](SECURITY.md) に記載の方法で報告してください。

## Star 履歴

<a href="https://www.star-history.com/#pibotspace/PiBot&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=pibotspace/PiBot&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=pibotspace/PiBot&type=Date" />
    <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=pibotspace/PiBot&type=Date" />
  </picture>
</a>

## ライセンス

[Apache License 2.0](LICENSE)。帰属表示については [NOTICE](NOTICE) と [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES) を参照してください。
