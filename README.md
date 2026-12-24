# CSVSSE

**日本語** | [English](README.en.md)

Windows 用のシンプルで軽量な CSV エディター（Tauri 2 + TypeScript）。

- Microsoft Store 版と、exe 1 個で動くポータブル版（インストール不要）
- Excel ライクな操作（セル選択、範囲選択、Ctrl+矢印、F2 編集、Excel とのコピー＆ペースト、オートフィル）
- 文字コード自動判定（UTF-8 / UTF-8 BOM / Shift_JIS / UTF-16）、保存時に元の文字コード・改行コードを維持
- 値を勝手に書き換えない（`0012` が `12` になる、日付の形が変わる、といった Excel のような変換をしない）
- 数十万〜数百万行の CSV でも、表示中の行だけを描画するので軽快に動く
- 日本語 / 英語の画面（Windows の言語に合わせて自動で切り替え）

## 使い方（利用者向け）

次のどちらかで入手できます。どちらも無料で、編集の機能は同じです。

- **Microsoft Store 版**：[Microsoft Store](https://apps.microsoft.com/detail/9MSXGVJKPTJF) からインストールします。更新は Microsoft Store が行います
- **exe 版**：[Releases](https://github.com/quon-kobo/CSVSSE/releases/latest) から `CSVSSE.exe` をダウンロードし、好きなフォルダに置いて起動します（インストール不要）

> exe 版では、初回起動時に Windows の「PC を保護しました」（SmartScreen）が出た場合は、「詳細情報」→「実行」を選んでください（コード署名をしていないため表示されます）。
>
> また、Windows 11 の「スマート アプリ コントロール」が有効な環境では、同様の理由で起動がブロックされ、そのまま実行できないことがあります。新しいバージョンごとに Microsoft へファイルの確認提出を行っていますが、必ず解除されるわけではありません（環境によっては一度オフにすると元に戻せないことがあるため、設定の解除は推奨していません）。
>
> Microsoft Store 版には Microsoft の署名が付くので、どちらも当てはまりません。

- CSV ファイルを開く：ウィンドウに CSV をドラッグ＆ドロップ、または Ctrl+O。exe 版は、exe にドロップしても開けます。「開く」の横の ⌄ から、最近使ったファイル（10 件まで）を開けます
- 保存する：Ctrl+S で上書き保存、「保存」の横の ⌄ から「名前を付けて保存…」を選べます。読み取り専用など上書きできないファイルを保存しようとしたときも、エラーメッセージからそのまま別名保存へ進めます
- 印刷する：ツールバーの「印刷」または Ctrl+P。右側のライブプレビューを見ながら、プリンター・用紙サイズ・余白・拡大縮小・見出し繰り返しなどを設定して直接印刷や PDF 保存ができます
- 書き換えたセルは、保存するまで黄色で表示されます。送る前に、どこを直したかをひと目で確かめられます
- **設定**（ツールバー右端の「設定」、Ctrl+,）
  - **言語**：自動（Windows が日本語なら日本語、それ以外は英語）／日本語／English
  - **ファイルの関連付け**：「登録」→ 開いた画面で CSVSSE を選んで「常に使う」。CSV / TSV ファイルをダブルクリックで開けるようになり、専用のアイコンで表示されます（自分のユーザーだけの設定で、管理者権限は不要。「登録を解除」で元に戻せます）。Microsoft Store 版では、「Windows の設定を開く」から .csv と .tsv を開くアプリに CSVSSE を選びます
  - **更新**（exe 版だけ）：起動時に、新しいバージョンがあるかを GitHub に確認します（1 日 1 回）。あればツールバーに「更新があります」が出て、押すとダウンロード・入れ替え・再起動まで自動で行います。ダウンロードした exe は署名を確かめてから入れ替えます。exe を Program Files など書き込めない場所に置いているときは、入れ替えのときだけ管理者の確認が出ます。インターネットにつながらないときは何も表示しません。確認はこの設定でオフにでき、「今すぐ確認」で手動でも確認できます（送るのはバージョンの問い合わせだけで、ファイルの中身などは送りません）
- 設定（言語、ウィンドウの大きさ、ウィンドウ枠の固定、ズーム、最近使ったファイル、更新の確認）は exe と同じフォルダの `csvsse.settings.json` に保存されます。exe を Program Files など書き込めない場所に置いているときは、`%APPDATA%\CSVSSE\csvsse.settings.json` に保存されます。Microsoft Store 版では、Windows が管理するアプリ専用の場所に保存されます
- 動作には Microsoft Edge WebView2 ランタイムが必要です（Windows 10/11 には標準で入っています）

### 主なショートカット

| 操作 | キー |
|---|---|
| 開く / 上書き保存 / 名前を付けて保存 | Ctrl+O / Ctrl+S / Ctrl+Shift+S |
| 印刷 | Ctrl+P |
| 新規 / 新しいウィンドウ | Ctrl+N / Ctrl+Shift+N |
| 元に戻す / やり直し | Ctrl+Z / Ctrl+Y |
| コピー / 切り取り / 貼り付け | Ctrl+C / Ctrl+X / Ctrl+V |
| セルを編集 / セル内で改行 | F2・ダブルクリック / Alt+Enter |
| 選択範囲に一括入力 | 入力後 Ctrl+Enter |
| データの端まで移動 | Ctrl+矢印（Shift で範囲選択） |
| 先頭 / 最後のセル | Ctrl+Home / Ctrl+End |
| 列全体 / 行全体を選択 | Ctrl+Space / Shift+Space |
| 行の挿入 / 削除 | Ctrl++ / Ctrl+- |
| 検索 / 置換 | Ctrl+F / Ctrl+H（次を検索 F3） |
| ウィンドウ枠の固定（選んだセルより上の行と左の列を固定。A1 なら 1 行目。もう一度で解除） | F12 |
| 設定 / このアプリについて | Ctrl+, / F1 |
| オートフィル | 選択範囲の右下の ■ をドラッグ（Excel と同じ：数値1つはコピー、Ctrl+ドラッグで 1,2,3…。1,2,3 を選んで引っ張ると 4,5,6…。ドラッグ中は入る値がプレビューされ、Ctrl でその場で切り替え、Esc で中止。ダブルクリックで隣の列の最終行まで） |
| ズーム | Ctrl+マウスホイール、または右下の − / ＋（Ctrl+0 で 100%） |

文字コード・区切り文字・改行コードは、画面右下のステータスバーをクリックして変更できます。単一セルを選んでいるときや編集中は、文字コードの左にそのセルのバイト数がリアルタイムで表示されます。ズームの倍率をクリックすると 50〜300% から選べます。2 つ以上のセルを選ぶと、Excel と同じように平均・データの個数・合計が出ます。

## 開発

必要なもの：Rust、Node.js、Visual Studio Build Tools（C++）

```powershell
npm install
npm run app         # 開発モードで起動
npm run build:exe   # ポータブル exe を作る → src-tauri\target\release\CSVSSE.exe
npm run build:msix  # exe と MSIX パッケージを作る（Windows SDK が必要）→ src-tauri\target\msix
npm run icon        # src-tauri\app-icon.svg からアプリのアイコンを再生成
npm run icon:file   # src-tauri\file-icon.svg から CSV ファイル用アイコン（csv-file.ico）を再生成
```

`npm run dev` だけを実行すると、ブラウザーでサンプルデータを使って画面を確認できます（ファイルの保存はできません）。`?lang=en` / `?lang=ja` を付けると言語を切り替えられます。

### 構成

| ファイル | 役割 |
|---|---|
| `src-tauri/src/lib.rs` | ファイル読み書き、文字コード判定・変換、設定の保存、OS の言語の取得 |
| `src-tauri/src/print.rs` | プリンター一覧の取得、WebView2 による直接印刷・PDF 出力 |
| `src-tauri/src/assoc.rs` | ファイルの関連付け（HKCU） |
| `src-tauri/src/store.rs` | MSIX 版かどうかの判定、MSIX 版の既定のアプリの設定 |
| `src-tauri/src/update.rs` | 更新の確認・ダウンロード・署名の確認・exe の入れ替え |
| `src-tauri/msix/` | MSIX パッケージのマニフェストと文言 |
| `src/grid.ts` | Canvas 描画のグリッド（スクロール、選択、編集、クリップボード） |
| `src/doc.ts` | データと元に戻す / やり直しの履歴 |
| `src/csv.ts` | CSV の解析と書き出し、区切り文字・改行の判定 |
| `src/fill.ts` | オートフィル（連続データ）の計算 |
| `src/i18n.ts` | 画面の文言（日本語 / 英語） |
| `src/about.ts` | 「設定」と「このアプリについて」の画面 |
| `src/print.ts` | Excel 風の印刷画面とライブプレビュー |
| `src/main.ts` | 画面全体（ツールバー、検索、ステータスバー、ファイル操作） |

## ライセンス

[MIT License](LICENSE) © 2026 QUON KOBO

無保証です。使用によって生じた損害については、責任を負いかねます。
