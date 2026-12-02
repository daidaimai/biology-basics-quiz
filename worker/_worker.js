// _worker.js — Cloudflare Pages Direct Upload（Advanced Mode）用バンドル。
//
// functions/api/*.js のファイルベースルーティングは Direct Upload では使えないため、
// 同じロジックを1本の Worker に束ねたもの。元の functions/ は将来の Git 連携用に残してある。
// ロジックを変更するときは functions/ と本ファイルの両方を揃えること（scripts/build-deploy.mjs が
// deploy/ へこのファイルをコピーする）。
//
// ルーティング:
//   POST /api/session              匿名ユーザー発行（引き継ぎコードは SHA-256 ハッシュのみ保存）
//   GET  /api/progress             進捗取得（X-User-Id ヘッダが能力トークン）
//   PUT  /api/progress             進捗保存
//   POST /api/transfer             引き継ぎコード → userId
//   POST /api/transfer/regenerate  引き継ぎコード再発行（旧コード即時無効）
//   それ以外                        静的アセット（env.ASSETS）
// D1 バインディング名は "DB"（wrangler.toml と一致）。

// ---- functions/api/session.js 由来 ----
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // 紛らわしい 0/O/1/I/L を除外

function randomFromAlphabet(len) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return out;
}

function generateTransferCode() {
  const raw = randomFromAlphabet(20); // 31^20 ≒ 2^99 のエントロピー
  return raw.replace(/(.{5})(?=.)/g, "$1-");
}

function normalizeCode(code) {
  return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function generateUserId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const suffix = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${crypto.randomUUID()}-${suffix}`;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

async function handleSessionPost(env) {
  if (!env.DB) return json({ error: "db_not_configured" }, 500);

  for (let attempt = 0; attempt < 5; attempt++) {
    const userId = generateUserId();
    const code = generateTransferCode();
    const codeHash = await sha256Hex(normalizeCode(code));
    try {
      await env.DB.prepare("INSERT INTO users (id, code_hash, created_at) VALUES (?1, ?2, ?3)")
        .bind(userId, codeHash, Date.now())
        .run();
      await env.DB.prepare(
        "INSERT INTO progress (user_id, data, xp, updated_at) VALUES (?1, ?2, 0, ?3)"
      )
        .bind(userId, JSON.stringify({ stages: {}, xp: 0 }), Date.now())
        .run();
      // 引き継ぎコードの平文はこの応答で一度だけ返す（DBにはハッシュのみ）。
      return json({ userId, transferCode: code });
    } catch (e) {
      // code_hash の UNIQUE 衝突などは再試行
      if (attempt === 4) return json({ error: "session_create_failed" }, 500);
    }
  }
}

// ---- functions/api/progress.js 由来 ----
const ID_PATTERN = /^[A-Za-z0-9-]{20,90}$/;
const STAGE_KEY = /^u[1-4]s[1-5]$/;

function getUserId(request) {
  const id = request.headers.get("X-User-Id") || "";
  return ID_PATTERN.test(id) ? id : null;
}

// クライアントから送られた進捗を検証・正規化する（過大な値や不正なキーを落とす）
function sanitizeProgress(input) {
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

async function handleProgressGet(request, env) {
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

async function handleProgressPut(request, env) {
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

// ---- functions/api/transfer.js 由来 ----
async function handleTransferPost(request, env) {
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

// ---- functions/api/transfer/regenerate.js 由来 ----
async function handleRegeneratePost(request, env) {
  if (!env.DB) return json({ error: "db_not_configured" }, 500);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const userId = String((body && body.userId) || "");
  if (!ID_PATTERN.test(userId)) return json({ error: "unauthorized" }, 401);

  const code = generateTransferCode();
  const codeHash = await sha256Hex(normalizeCode(code));
  const result = await env.DB.prepare("UPDATE users SET code_hash = ?1 WHERE id = ?2")
    .bind(codeHash, userId)
    .run();
  if (!result.meta || result.meta.changes === 0) return json({ error: "not_found" }, 404);
  return json({ transferCode: code });
}

// ---- ルーター ----
export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    const method = request.method;

    if (pathname === "/api/session") {
      if (method !== "POST") return json({ error: "method_not_allowed" }, 405);
      return handleSessionPost(env);
    }
    if (pathname === "/api/progress") {
      if (method === "GET") return handleProgressGet(request, env);
      if (method === "PUT") return handleProgressPut(request, env);
      return json({ error: "method_not_allowed" }, 405);
    }
    if (pathname === "/api/transfer") {
      if (method !== "POST") return json({ error: "method_not_allowed" }, 405);
      return handleTransferPost(request, env);
    }
    if (pathname === "/api/transfer/regenerate") {
      if (method !== "POST") return json({ error: "method_not_allowed" }, 405);
      return handleRegeneratePost(request, env);
    }
    if (pathname.startsWith("/api/")) return json({ error: "not_found" }, 404);

    // 静的アセット（Pages Advanced Mode の ASSETS バインディング）
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Not Found", { status: 404 });
  },
};
