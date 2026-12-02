// GET /api/progress   : 自分の進捗を取得（ヘッダ X-User-Id が能力トークン）
// PUT /api/progress   : 自分の進捗を保存
// ID を知らない第三者が他人の進捗を読む手段はない（ID 自体が認証）。

import { json } from "./session.js";

const ID_PATTERN = /^[A-Za-z0-9-]{20,90}$/;
const STAGE_KEY = /^u[1-4]s[1-5]$/;

function getUserId(request) {
  const id = request.headers.get("X-User-Id") || "";
  return ID_PATTERN.test(id) ? id : null;
}

// クライアントから送られた進捗を検証・正規化する（過大な値や不正なキーを落とす）
export function sanitizeProgress(input) {
  const stages = {};
  if (input && typeof input === "object" && input.stages && typeof input.stages === "object") {
    for (const [key, v] of Object.entries(input.stages)) {
      if (!STAGE_KEY.test(key) || !v || typeof v !== "object") continue;
      const best = Math.max(0, Math.min(5, Math.floor(Number(v.best) || 0)));
      const clears = Math.max(0, Math.min(10000, Math.floor(Number(v.clears) || 0)));
      stages[key] = { best, clears };
    }
  }
  const xp = Math.max(0, Math.min(1000000, Math.floor(Number(input && input.xp) || 0)));
  return { stages, xp };
}

async function requireUser(env, userId) {
  const row = await env.DB.prepare("SELECT id FROM users WHERE id = ?1").bind(userId).first();
  return !!row;
}

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!env.DB) return json({ error: "db_not_configured" }, 500);
  const userId = getUserId(request);
  if (!userId) return json({ error: "unauthorized" }, 401);
  if (!(await requireUser(env, userId))) return json({ error: "not_found" }, 404);

  const row = await env.DB.prepare("SELECT data, updated_at FROM progress WHERE user_id = ?1")
    .bind(userId)
    .first();
  const progress = row ? sanitizeProgress(JSON.parse(row.data)) : { stages: {}, xp: 0 };
  return json({ progress, updatedAt: row ? row.updated_at : null });
}

export async function onRequestPut(context) {
  const { request, env } = context;
  if (!env.DB) return json({ error: "db_not_configured" }, 500);
  const userId = getUserId(request);
  if (!userId) return json({ error: "unauthorized" }, 401);
  if (!(await requireUser(env, userId))) return json({ error: "not_found" }, 404);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const progress = sanitizeProgress(body && body.progress);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO progress (user_id, data, xp, updated_at) VALUES (?1, ?2, ?3, ?4) " +
      "ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, xp = excluded.xp, updated_at = excluded.updated_at"
  )
    .bind(userId, JSON.stringify(progress), progress.xp, now)
    .run();
  return json({ ok: true, updatedAt: now });
}

export async function onRequest(context) {
  if (context.request.method === "GET") return onRequestGet(context);
  if (context.request.method === "PUT") return onRequestPut(context);
  return json({ error: "method_not_allowed" }, 405);
}
