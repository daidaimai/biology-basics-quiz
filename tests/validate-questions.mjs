// 問題データの構造検証: 4単元 × 5ステージ × 5問 = 100問、各問4択・正解インデックス・解説
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
globalThis.window = {};
const code = fs.readFileSync(path.join(__dirname, "..", "public", "questions.js"), "utf8");
eval(code);
const QUESTIONS = global.window.QUESTIONS;

let errors = [];
if (!Array.isArray(QUESTIONS) || QUESTIONS.length !== 4) errors.push(`単元数が4でない: ${QUESTIONS && QUESTIONS.length}`);

let total = 0;
for (const unit of QUESTIONS || []) {
  if (!unit.id || !unit.name) errors.push(`単元に id/name がない: ${JSON.stringify(unit).slice(0, 60)}`);
  if (!Array.isArray(unit.stages) || unit.stages.length !== 5)
    errors.push(`${unit.name}: ステージ数が5でない (${unit.stages && unit.stages.length})`);
  for (const [si, stage] of (unit.stages || []).entries()) {
    if (!Array.isArray(stage.questions) || stage.questions.length !== 5)
      errors.push(`${unit.name} ステージ${si + 1}: 問題数が5でない`);
    for (const [qi, q] of (stage.questions || []).entries()) {
      total++;
      const where = `${unit.name} ステージ${si + 1} 問${qi + 1}`;
      if (!q.q || typeof q.q !== "string") errors.push(`${where}: 問題文なし`);
      if (!Array.isArray(q.choices) || q.choices.length !== 4) errors.push(`${where}: 選択肢が4つでない`);
      if (new Set(q.choices).size !== 4) errors.push(`${where}: 選択肢に重複`);
      if (!Number.isInteger(q.answer) || q.answer < 0 || q.answer > 3) errors.push(`${where}: answer が不正 (${q.answer})`);
      if (!q.exp || q.exp.length < 10) errors.push(`${where}: 解説が短すぎる`);
    }
  }
}

console.log(`総問題数: ${total}`);
if (total !== 100) errors.push(`総問題数が100でない: ${total}`);
if (errors.length) {
  console.error("NG:\n" + errors.join("\n"));
  process.exit(1);
}
console.log("OK: 4単元 × 5ステージ × 5問 = 100問、構造・重複チェック通過");
