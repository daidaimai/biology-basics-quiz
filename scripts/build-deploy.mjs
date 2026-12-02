// Direct Upload 用のデプロイ成果物 deploy/ を組み立てる。
// deploy/ = public/ の全ファイル + worker/_worker.js（ルートに配置）。
// 使い方: node scripts/build-deploy.mjs
import { cpSync, copyFileSync, rmSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const deployDir = join(root, "deploy");

rmSync(deployDir, { recursive: true, force: true });
cpSync(join(root, "public"), deployDir, { recursive: true });
copyFileSync(join(root, "worker", "_worker.js"), join(deployDir, "_worker.js"));

console.log("deploy/ を生成しました:");
for (const name of readdirSync(deployDir).sort()) console.log(" -", name);
