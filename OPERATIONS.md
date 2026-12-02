# 運用メモ（OPERATIONS）

## 現在の状態（2026-12-02 時点）

- アプリ本体は完成し、ローカル（wrangler pages dev ＋ ローカルD1）で全APIテスト通過済み。
- GitHub 非公開リポジトリ `biology-basics-quiz` は作成済み（テキストファイルのみ push 済み。PNGアイコン3枚は GitHub 接続の仕様で未push）。
- **未完了：Cloudflare へのデプロイ**。Cloudflare connector は接続済みだが、付与スコープが
  `account:read` / `user:read` のみで、D1 と Pages の操作に必要なスコープが無いため API が弾かれる。
  2026-12-02 に connector 経由で試行した結果は以下の通り（いずれも Cloudflare API の認証エラー code 10000）：
  - `GET /accounts/{id}/d1/database` → HTTP 401（要 `d1.read`）
  - `POST /accounts/{id}/d1/database` → HTTP 401（要 `d1.write`）
  - `GET /accounts/{id}/pages/projects` → HTTP 403（要 `page.read`）
  - `POST /accounts/{id}/pages/projects` → HTTP 403（要 `page.write`）
- 対処：Mori が Cloudflare connector を一度切断→再接続し、Cloudflare の同意画面で
  **D1 Write と Pages Write（できれば Read も）** を許可すると、次節の手順でそのままデプロイできる。
- Direct Upload 用の成果物は準備済み：`node scripts/build-deploy.mjs` で `deploy/`（public/ 一式＋`_worker.js`）を生成。
  バンドル版 Worker は `node tests/worker-smoke.mjs` で全11項目 PASS を確認済み（アイコンPNG 3枚も deploy/ に含まれる）。

## 本番構成（確定事項）

- Cloudflare アカウント: `3f8312559a3f505eba27390edc386d1e`（keiba サイトと同一アカウント）
- D1 データベース名: `biology-basics-quiz-db`（wrangler.toml の指定通り。作成後に発行される uuid を wrangler.toml の `database_id` に記録すること）
- Pages プロジェクト名: `biology-basics-quiz`、公開URL: `https://biology-basics-quiz.pages.dev`
- デプロイ方式: **Direct Upload（Advanced Mode）**。`deploy/` の `_worker.js` が `/api/*` を処理し、それ以外は静的アセットを返す。
  D1 バインディング名は `DB`。元の `functions/` は将来 Git 連携に切り替える場合のために残してある。
- マイグレーション: `migrations/0001_init.sql`（users / progress テーブル）

## 再デプロイ手順（connector スコープ付与後）

Cloudflare connector の execute（`cloudflare.request()`）で API を叩く。`{id}` は上記アカウントID。

1. D1 作成（無ければ）: `POST /accounts/{id}/d1/database` body `{"name":"biology-basics-quiz-db"}` → 返ってきた `uuid` を控える。
2. マイグレーション適用: `POST /accounts/{id}/d1/database/{uuid}/query` に `migrations/0001_init.sql` の SQL を送る（文単位に分割して実行）。
3. Pages プロジェクト作成: `POST /accounts/{id}/pages/projects` body `{"name":"biology-basics-quiz","production_branch":"main"}`。
4. D1 バインディング設定: プロジェクトの `deployment_configs.production` に
   `d1_databases: {"DB": {"id": "{uuid}"}}` と `compatibility_date: "2025-01-15"` を PATCH で設定する。
5. アップロード: `node scripts/build-deploy.mjs` で `deploy/` を生成し、Direct Upload の手順
   （各ファイルのハッシュ計算 → `/accounts/{id}/pages/assets/check-missing` → 不足分を `/accounts/{id}/pages/assets/upload` →
   `POST /accounts/{id}/pages/projects/biology-basics-quiz/deployments` に manifest を multipart で送信）でデプロイする。
   - 代替: wrangler が使える環境なら `npx wrangler pages deploy deploy --project-name biology-basics-quiz` でも同じ成果物を上げられる。
6. デプロイ後の確認: 公開URLで `/`、`/manifest.webmanifest`、`/icon-512.png`、`/sw.js`、`/questions.js` が 200、
   `POST /api/session` → 進捗 PUT/GET → `POST /api/transfer` の引き継ぎまで一通り通すこと。

## デプロイ手順（代替：Mori が wrangler で手動実施する場合）

前提：Mori の GitHub アカウントと Cloudflare アカウントを使う。新規登録は不要。
GitHub リポジトリ自体は作成済みなので、ここでは Cloudflare 側のみを対象とする。

### 2. Cloudflare D1 の作成とマイグレーション

```bash
npx wrangler login       # ブラウザで Cloudflare にログイン（初回のみ）
npx wrangler d1 create biology-basics-quiz-db
```

- 出力された `database_id` を `wrangler.toml` の `database_id` に貼り付けてコミットする。
- マイグレーション適用：

```bash
npm run db:migrate
```

### 3. Pages プロジェクトの作成とデプロイ

初回はダッシュボード連携でも CLI でもよい。CLI の場合：

```bash
npm run deploy           # wrangler pages deploy public --project-name biology-basics-quiz
```

- 公開URLは `https://biology-basics-quiz.pages.dev` になる想定。
- 以後は GitHub と Cloudflare Pages を Git 連携させれば、main への push で自動デプロイになる
  （Cloudflare ダッシュボード → Pages → biology-basics-quiz → Settings → Builds & deployments）。
  その場合も D1 バインディング（変数名 `DB`）がプロジェクト設定にあることを確認する。

### 4. 公開後の確認

- 公開URLで1セット解く → リロードして進捗が残ること
- 引き継ぎコードを別ブラウザ（シークレットウィンドウ等）で入力し、同じ進捗が出ること
- スマホでホーム画面に追加できること

## バックアップ（3段構え）

### 第1段：D1 Time Travel（自動・設定不要）

- Cloudflare D1 の標準機能。無料プランでは過去7日分、分単位で復元可能。設定は一切不要で常時有効。
- 復元方法：`npx wrangler d1 time-travel restore biology-basics-quiz-db --timestamp=<戻したい時刻のUNIX時間>`
- 注意：復元はデータベース全体をその時点に戻す。実行前に必ず第3段のエクスポートを取ること。

### 第2段：R2 への週次自動エクスポート（利用者が増えたら追加）

現時点では未導入。利用者が増えてきたら以下を追加する：

1. R2 バケット `biology-basics-quiz-backups` を作成する。
2. 週次 Cron Trigger を持つ小さな Worker（または Cloudflare Workflows）を用意し、
   D1 のエクスポート API で .sql を生成して R2 に保存する。
3. R2 のライフサイクルルールで、保存から約8週間経過したオブジェクトを自動削除する。

### 第3段：変更前の手動エクスポート → GitHub 非公開の保管先へ

- 問題の追加・仕様変更など大きな変更の前に、必ず実行する：

```bash
scripts/backup-export.sh
```

- 出力された .sql ファイルは **公開リポジトリには絶対に置かない**。
  GitHub の非公開リポジトリ（バックアップ専用）へ保存する。
- コードと問題データは本体リポジトリの Git 履歴で保全されるため、バックアップの主対象は利用者の進捗データ。

## セキュリティ上の設計メモ

- 引き継ぎコードは約99ビットのエントロピーで生成し、DBには SHA-256 ハッシュのみ保存（平文保存なし）。
- userId 自体が能力トークン。API は `X-User-Id` ヘッダなしでは進捗を一切返さない（401）。
- 引き継ぎコードの再発行で旧コードは即時無効になる。
- 認証情報（Cloudflare API トークン等）はリポジトリやログに残さないこと。
