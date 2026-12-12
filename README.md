# 三す組合戦（さんすくみがっせん）

兵を騎兵・弓兵・槍兵の3隊に分けて、相性で戦う国取り合戦。2〜6人で、友達とブラウザで遊べます（登録不要・URLを開くだけ）。

- 遊び方・ルールは `ルールブック.md` を見てください。
- 公開するのは `docs/index.html`（全部インラインの1ファイル）だけです。

## GitHub Pages で公開する

1. GitHub で **Public** のリポジトリを作る（「Add a README file」などのチェックは外す）。
2. リポジトリの画面の「uploading an existing file」から、展開したフォルダの**中身**（`docs` フォルダや `README.md` など）をドラッグしてアップロードし、「Commit changes」。
3. Settings → Pages で、Source を「Deploy from a branch」、Branch を `main`、フォルダを `/docs` にして Save。
4. 1〜5分後に `https://ユーザー名.github.io/リポジトリ名/` で公開されます。

更新するときは、同じ名前のファイルを同じ場所に上書きアップロードするだけです。

## 開発

```
npm install          # trystero と esbuild（バージョン固定）
node build-web.js    # docs/index.html を作る
node --test          # ロジックのテスト
node e2e/e2e.mjs     # 通しテスト（Playwright が必要。docs を作ってから）
```

- `src/logic.js`：計算（相性・障害・札・勝敗・奪う量・札の配布・順位）。純粋関数。
- `src/engine.js`：審判（ホストの端末だけで動く状態機械）と、本人用・観戦者用の情報の作成。
- `src/net.js`：通信層。本番は Trystero（Nostr の公開リレーで相手を見つけ、WebRTC で直接つながる）、テストは BroadcastChannel。
- `src/app.js`：画面と通信のつなぎ込み。表示は textContent だけ。
- `?net=local&who=a` を付けると、同じブラウザのタブ同士で遊べるテストモードになります（`who` ごとに保存領域が分かれます）。
  - テストモード専用の引数：`tscale`（制限時間を縮める倍率）、`dscale`（結果表示の時間を縮める倍率）、`testcards=gunshi,fukuhei`（札を順に強制）。

## ライセンス

- このゲーム：MIT
- 同梱ライブラリ：Trystero（MIT, © Dan Motzenbecker）とその依存（@noble/secp256k1 など、MIT）。`docs/index.html` の中に esbuild でまとめています。
