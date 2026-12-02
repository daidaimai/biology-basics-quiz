#!/usr/bin/env bash
# D1 データベースの手動バックアップ（.sql エクスポート）
#
# 使い方:
#   scripts/backup-export.sh [出力先ディレクトリ]
#
# - 大きな変更（問題追加・仕様変更）の前に必ず実行すること（OPERATIONS.md 参照）
# - 出力された .sql は公開リポジトリに置かず、GitHub 非公開の保管先へ保存すること
# - wrangler の認証が必要（未認証の場合は `wrangler login` か API トークン環境変数）
set -euo pipefail

DB_NAME="${DB_NAME:-biology-basics-quiz-db}"
OUT_DIR="${1:-./backups}"
mkdir -p "$OUT_DIR"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT_FILE="$OUT_DIR/${DB_NAME}-${STAMP}.sql"

echo "Exporting ${DB_NAME} -> ${OUT_FILE}"
npx wrangler d1 export "$DB_NAME" --remote --output "$OUT_FILE"
echo "Done: ${OUT_FILE}"
echo "次の手順: このファイルを GitHub 非公開の保管先へ保存してください（公開リポジトリへのコミット禁止）。"
