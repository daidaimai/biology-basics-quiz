#!/usr/bin/env bash
# ローカル wrangler pages dev に対する API スモークテスト
set -u
BASE="${1:-http://localhost:8788}"
fail=0
check() { # name expected actual
  if [ "$2" = "$3" ]; then echo "PASS: $1"; else echo "FAIL: $1 (expected=$2 actual=$3)"; fail=1; fi
}

# 1. セッション発行
SESSION=$(curl -s -X POST "$BASE/api/session")
USER_ID=$(echo "$SESSION" | python3 -c "import sys,json;print(json.load(sys.stdin)['userId'])")
CODE=$(echo "$SESSION" | python3 -c "import sys,json;print(json.load(sys.stdin)['transferCode'])")
[ -n "$USER_ID" ] && [ -n "$CODE" ] && echo "PASS: セッション発行 (userId/code 取得)" || { echo "FAIL: セッション発行: $SESSION"; exit 1; }

# 2. IDなしで進捗取得 → 401
STATUS=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/progress")
check "IDなし取得は401" 401 "$STATUS"

# 3. 存在しないID → 404
STATUS=$(curl -s -o /dev/null -w '%{http_code}' -H "X-User-Id: 00000000-0000-0000-0000-000000000000-abcdef0123456789" "$BASE/api/progress")
check "存在しないIDは404" 404 "$STATUS"

# 4. 進捗保存 (u1s1 best=5, xp=80)
STATUS=$(curl -s -o /dev/null -w '%{http_code}' -X PUT "$BASE/api/progress" \
  -H "content-type: application/json" -H "X-User-Id: $USER_ID" \
  -d '{"progress":{"stages":{"u1s1":{"best":5,"clears":1}},"xp":80}}')
check "進捗保存" 200 "$STATUS"

# 5. 再取得（再読み込み相当）で同じ進捗が返る
GOT=$(curl -s -H "X-User-Id: $USER_ID" "$BASE/api/progress")
echo "$GOT" | grep -q '"best":5' && echo "$GOT" | grep -q '"xp":80' \
  && echo "PASS: 再取得で進捗が継続" || { echo "FAIL: 再取得: $GOT"; fail=1; }

# 6. 引き継ぎコードで別プロファイルから同じ userId が引ける
TRANSFER=$(curl -s -X POST "$BASE/api/transfer" -H "content-type: application/json" -d "{\"code\":\"$CODE\"}")
TID=$(echo "$TRANSFER" | python3 -c "import sys,json;print(json.load(sys.stdin).get('userId',''))")
check "引き継ぎで同一ID" "$USER_ID" "$TID"

# 7. 間違ったコード → 404
STATUS=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/transfer" -H "content-type: application/json" -d '{"code":"AAAAA-AAAAA-AAAAA-AAAAA"}')
check "不正コードは404" 404 "$STATUS"

# 8. コード再発行 → 旧コード無効・新コード有効
NEWCODE=$(curl -s -X POST "$BASE/api/transfer/regenerate" -H "content-type: application/json" -d "{\"userId\":\"$USER_ID\"}" | python3 -c "import sys,json;print(json.load(sys.stdin).get('transferCode',''))")
[ -n "$NEWCODE" ] && echo "PASS: コード再発行" || { echo "FAIL: コード再発行"; fail=1; }
STATUS=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/transfer" -H "content-type: application/json" -d "{\"code\":\"$CODE\"}")
check "旧コードは無効(404)" 404 "$STATUS"
STATUS=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/transfer" -H "content-type: application/json" -d "{\"code\":\"$NEWCODE\"}")
check "新コードは有効(200)" 200 "$STATUS"

# 9. 不正な進捗値のサニタイズ（best=99 → 5 に丸められる）
curl -s -X PUT "$BASE/api/progress" -H "content-type: application/json" -H "X-User-Id: $USER_ID" \
  -d '{"progress":{"stages":{"u1s1":{"best":99,"clears":1},"badkey":{"best":5,"clears":1}},"xp":80}}' > /dev/null
GOT=$(curl -s -H "X-User-Id: $USER_ID" "$BASE/api/progress")
echo "$GOT" | grep -q '"best":5' && ! echo "$GOT" | grep -q 'badkey' \
  && echo "PASS: 進捗サニタイズ" || { echo "FAIL: サニタイズ: $GOT"; fail=1; }

# 10. 静的ファイル
for p in / /app.js /questions.js /sw.js /manifest.webmanifest /icon-512.png; do
  STATUS=$(curl -s -o /dev/null -w '%{http_code}' "$BASE$p")
  check "静的 $p" 200 "$STATUS"
done

exit $fail
