// worker/_worker.js（Direct Upload 用バンドル）のローカルスモークテスト。
// Node 組み込み SQLite を最小の D1 互換アダプタで包み、fetch ハンドラを直接叩く。
// 使い方: node tests/worker-smoke.mjs
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(readFileSync(join(root, "migrations", "0001_init.sql"), "utf8"));

// 最小 D1 アダプタ（prepare/bind/first/run のみ。このアプリのクエリに必要な範囲）
class Stmt {
  constructor(sql) { this.sql = sql; this.params = []; }
  bind(...params) { this.params = params; return this; }
  async first() {
    const row = sqlite.prepare(this.sql).get(...this.params);
    return row === undefined ? null : row;
  }
  async run() {
    const info = sqlite.prepare(this.sql).run(...this.params);
    return { meta: { changes: Number(info.changes) } };
  }
}
const DB = { prepare: (sql) => new Stmt(sql) };
const ASSETS = { fetch: async () => new Response("asset", { status: 200 }) };
const env = { DB, ASSETS };

const worker = (await import(join(root, "worker", "_worker.js"))).default;
const base = "http://local.test";
const call = (path, opts = {}) => worker.fetch(new Request(base + path, opts), env);

let failures = 0;
const check = (name, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}: ${name}${cond ? "" : " " + extra}`);
  if (!cond) failures++;
};

// 1. セッション発行
let res = await call("/api/session", { method: "POST" });
const session = await res.json();
check("セッション発行", res.status === 200 && !!session.userId && !!session.transferCode, JSON.stringify(session));
const { userId, transferCode } = session;

// 2. code_hash がハッシュ（64桁hex）で保存され、平文コードは DB に無い
const row = sqlite.prepare("SELECT code_hash FROM users WHERE id = ?").get(userId);
check("コードはハッシュのみ保存", /^[0-9a-f]{64}$/.test(row.code_hash) && row.code_hash !== transferCode);

// 3. IDなし → 401
res = await call("/api/progress");
check("IDなし取得は401", res.status === 401);

// 4. 進捗保存 → 再取得で継続
res = await call("/api/progress", {
  method: "PUT",
  headers: { "content-type": "application/json", "X-User-Id": userId },
  body: JSON.stringify({ progress: { stages: { u1s1: { best: 5, clears: 1 } }, xp: 80 } }),
});
check("進捗保存", res.status === 200);
res = await call("/api/progress", { headers: { "X-User-Id": userId } });
const got = await res.json();
check("再取得で進捗が継続", got.progress?.stages?.u1s1?.best === 5 && got.progress?.xp === 80, JSON.stringify(got));

// 5. 引き継ぎコードで同一 userId
res = await call("/api/transfer", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ code: transferCode }),
});
const tr = await res.json();
check("引き継ぎで同一ID", res.status === 200 && tr.userId === userId, JSON.stringify(tr));

// 6. 不正コード → 404
res = await call("/api/transfer", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ code: "AAAAA-AAAAA-AAAAA-AAAAA" }),
});
check("不正コードは404", res.status === 404);

// 7. 再発行 → 旧コード無効・新コード有効
res = await call("/api/transfer/regenerate", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ userId }),
});
const regen = await res.json();
check("コード再発行", res.status === 200 && !!regen.transferCode, JSON.stringify(regen));
res = await call("/api/transfer", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ code: transferCode }),
});
check("旧コードは無効(404)", res.status === 404);
res = await call("/api/transfer", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ code: regen.transferCode }),
});
check("新コードは有効(200)", res.status === 200);

// 8. 静的アセットへフォールスルー
res = await call("/index.html");
check("静的ファイルはASSETSへ", res.status === 200 && (await res.text()) === "asset");

process.exit(failures ? 1 : 0);
