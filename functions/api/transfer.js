// POST /api/transfer  { code }
// 引き継ぎコード（のハッシュ）から既存ユーザーを引き継ぐ。別端末で同じ userId を返す。

import { json, normalizeCode, sha256Hex } from "./session.js";

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.DB) return json({ error: "db_not_configured" }, 500);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const normalized = normalizeCode(body && body.code);
  if (normalized.length < 16) return json({ error: "invalid_code" }, 400);

  const codeHash = await sha256Hex(normalized);
  const row = await env.DB.prepare("SELECT id FROM users WHERE code_hash = ?1").bind(codeHash).first();
  if (!row) return json({ error: "code_not_found" }, 404);
  return json({ userId: row.id });
}

export async function onRequest(context) {
  if (context.request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  return onRequestPost(context);
}
