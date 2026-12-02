// POST /api/session
// 匿名ユーザーを新規発行する。userId は能力トークン（推測不能・これ自体が認証）。
// 引き継ぎコードは平文を保存せず、SHA-256 ハッシュのみ DB に保存する。

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // 紛らわしい 0/O/1/I/L を除外

function randomFromAlphabet(len) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return out;
}

export function generateTransferCode() {
  const raw = randomFromAlphabet(20); // 31^20 ≒ 2^99 のエントロピー
  return raw.replace(/(.{5})(?=.)/g, "$1-");
}

export function normalizeCode(code) {
  return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function generateUserId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const suffix = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${crypto.randomUUID()}-${suffix}`;
}

export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export async function onRequestPost(context) {
  const { env } = context;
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

export async function onRequest(context) {
  if (context.request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  return onRequestPost(context);
}
