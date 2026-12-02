// POST /api/transfer/regenerate  { userId }
// 引き継ぎコードを再発行する。旧コードは即座に無効になる。
// 新コードの平文はこの応答で一度だけ返し、DBにはハッシュのみ保存する。

import { json, generateTransferCode, normalizeCode, sha256Hex } from "../session.js";

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.DB) return json({ error: "db_not_configured" }, 500);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const userId = String((body && body.userId) || "");
  if (!/^[A-Za-z0-9-]{20,90}$/.test(userId)) return json({ error: "unauthorized" }, 401);

  const code = generateTransferCode();
  const codeHash = await sha256Hex(normalizeCode(code));
  const result = await env.DB.prepare("UPDATE users SET code_hash = ?1 WHERE id = ?2")
    .bind(codeHash, userId)
    .run();
  if (!result.meta || result.meta.changes === 0) return json({ error: "not_found" }, 404);
  return json({ transferCode: code });
}

export async function onRequest(context) {
  if (context.request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  return onRequestPost(context);
}
