"use strict";
/* 生物基礎 問題集 メインロジック
   - 進捗はまず localStorage に保存し、オンライン時にサーバー(D1)へ同期する
   - サーバー側の本人確認は userId（能力トークン）のみ。引き継ぎコードはサーバーにハッシュで保存される
*/

const STORE_KEY = "bbq_state_v1";
const QUESTIONS = window.QUESTIONS;

/* ---------- レベル計算 ----------
   累計XPしきい値 cumXP(lv) = (lv-1)*16 + (lv-1)^2 * 0.33
   全20セットを初回満点クリアしたときの総XP = 20 * (50 + 30) = 1600 で Lv50 に届く設計 */
function cumXpForLevel(lv) {
  if (lv <= 1) return 0;
  const n = lv - 1;
  return Math.floor(n * 16 + n * n * 0.33);
}
function levelFromXp(xp) {
  let lv = 1;
  while (lv < 50 && xp >= cumXpForLevel(lv + 1)) lv++;
  return lv;
}
const TITLES = [
  [50, "生物基礎レジェンド"],
  [40, "バイオマスター"],
  [30, "バイオエキスパート"],
  [25, "バイオマイスター"],
  [20, "生態系レンジャー"],
  [15, "体内環境キーパー"],
  [10, "遺伝子リーダー"],
  [5, "細胞ウォッチャー"],
  [1, "かけだし研究員"],
];
function titleForLevel(lv) {
  for (const [min, t] of TITLES) if (lv >= min) return t;
  return TITLES[TITLES.length - 1][1];
}

/* ---------- 状態 ---------- */
function emptyProgress() {
  return { stages: {}, xp: 0 };
}
function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      return {
        userId: s.userId || null,
        transferCode: s.transferCode || null,
        progress: s.progress && typeof s.progress === "object" ? s.progress : emptyProgress(),
        pendingSync: !!s.pendingSync,
      };
    }
  } catch (e) { /* ignore */ }
  return { userId: null, transferCode: null, progress: emptyProgress(), pendingSync: false };
}
let state = loadState();

function saveLocal() {
  localStorage.setItem(STORE_KEY, JSON.stringify(state));
}
function stageKey(u, s) {
  return `u${u + 1}s${s + 1}`;
}
function getStageProg(u, s) {
  return state.progress.stages[stageKey(u, s)] || { best: 0, clears: 0 };
}
function isUnlocked(u, s) {
  if (s === 0) return true;
  return getStageProg(u, s - 1).best >= 4;
}
function mergeProgress(a, b) {
  const out = { stages: {}, xp: Math.max(a.xp || 0, b.xp || 0) };
  const keys = new Set([...Object.keys(a.stages || {}), ...Object.keys(b.stages || {})]);
  for (const k of keys) {
    const x = (a.stages || {})[k] || { best: 0, clears: 0 };
    const y = (b.stages || {})[k] || { best: 0, clears: 0 };
    out.stages[k] = { best: Math.max(x.best, y.best), clears: Math.max(x.clears, y.clears) };
  }
  return out;
}

/* ---------- サーバー同期 ---------- */
const syncEl = document.getElementById("sync-status");
function setSyncStatus(text, offline) {
  syncEl.textContent = text || "";
  syncEl.classList.toggle("offline", !!offline);
}
async function api(path, options) {
  const res = await fetch(path, options);
  if (!res.ok) throw new Error(`api_${res.status}`);
  return res.json();
}
async function ensureSession() {
  if (state.userId) return;
  const data = await api("/api/session", { method: "POST" });
  state.userId = data.userId;
  state.transferCode = data.transferCode;
  saveLocal();
}
async function syncNow() {
  if (!navigator.onLine) {
    state.pendingSync = true;
    saveLocal();
    setSyncStatus("オフライン：進み具合はこの端末に保存されています", true);
    return;
  }
  try {
    await ensureSession();
    // サーバー側とマージしてから書き戻す（別端末で進めた分を失わない）
    try {
      const remote = await api("/api/progress", { headers: { "X-User-Id": state.userId } });
      if (remote && remote.progress) {
        state.progress = mergeProgress(state.progress, remote.progress);
      }
    } catch (e) { /* 404等は無視してローカルを正とする */ }
    await api("/api/progress", {
      method: "PUT",
      headers: { "content-type": "application/json", "X-User-Id": state.userId },
      body: JSON.stringify({ progress: state.progress }),
    });
    state.pendingSync = false;
    saveLocal();
    setSyncStatus("保存済み", false);
    renderHome();
    renderMyCode();
  } catch (e) {
    state.pendingSync = true;
    saveLocal();
    setSyncStatus("サーバーに接続できませんでした：進み具合はこの端末に保存されています", true);
  }
}
function queueSync() {
  state.pendingSync = true;
  saveLocal();
  syncNow();
}
window.addEventListener("online", () => { syncNow(); });
window.addEventListener("offline", () => setSyncStatus("オフライン：進み具合はこの端末に保存されています", true));

/* ---------- 画面描画 ---------- */
const $ = (id) => document.getElementById(id);
const views = { home: $("view-home"), quiz: $("view-quiz"), result: $("view-result") };
function showView(name) {
  for (const [k, el] of Object.entries(views)) el.hidden = k !== name;
  window.scrollTo(0, 0);
}
function renderLevel() {
  const xp = state.progress.xp || 0;
  const lv = levelFromXp(xp);
  $("lv-num").textContent = lv;
  $("lv-title").textContent = titleForLevel(lv);
  if (lv >= 50) {
    $("xp-fill").style.width = "100%";
    $("xp-text").textContent = `${xp} XP（最大レベル）`;
  } else {
    const cur = cumXpForLevel(lv);
    const next = cumXpForLevel(lv + 1);
    $("xp-fill").style.width = `${Math.min(100, ((xp - cur) / (next - cur)) * 100)}%`;
    $("xp-text").textContent = `${xp} XP ／ 次のLvまで ${next - xp} XP`;
  }
}
function renderHome() {
  renderLevel();
  const wrap = $("units");
  wrap.innerHTML = "";
  QUESTIONS.forEach((unit, u) => {
    const sec = document.createElement("section");
    sec.className = "unit";
    const h = document.createElement("h2");
    h.innerHTML = `<span class="unit-no">単元${u + 1}</span> ${unit.name}`;
    sec.appendChild(h);
    const list = document.createElement("div");
    list.className = "stage-list";
    unit.stages.forEach((stage, s) => {
      const prog = getStageProg(u, s);
      const unlocked = isUnlocked(u, s);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "stage-btn" + (unlocked ? "" : " locked");
      btn.disabled = !unlocked;
      btn.innerHTML =
        `<span class="stage-num">St.${s + 1}</span>` +
        `<span class="stage-name">${stage.name}</span>` +
        (prog.best >= 4 ? `<span class="badge-clear">クリア</span>` : "") +
        `<span class="stage-best">${unlocked ? (prog.clears > 0 ? `ベスト ${prog.best}/5` : "未挑戦") : "🔒 前のステージで4問以上正解すると開きます"}</span>`;
      btn.addEventListener("click", () => startQuiz(u, s));
      list.appendChild(btn);
    });
    sec.appendChild(list);
    wrap.appendChild(sec);
  });
}
function renderMyCode() {
  $("my-code").textContent = state.transferCode || "（オンラインになると発行されます）";
}

/* ---------- クイズ ---------- */
let quiz = null;
function shuffledChoices(q) {
  const arr = q.choices.map((text, i) => ({ text, correct: i === q.answer }));
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
function startQuiz(u, s) {
  quiz = { u, s, idx: 0, score: 0, records: [], current: null };
  showView("quiz");
  $("quiz-stage-name").textContent = `${QUESTIONS[u].name} ／ ステージ${s + 1} ${QUESTIONS[u].stages[s].name}`;
  renderQuestion();
}
function renderQuestion() {
  const stage = QUESTIONS[quiz.u].stages[quiz.s];
  const q = stage.questions[quiz.idx];
  quiz.current = { q, choices: shuffledChoices(q), answered: false };
  $("quiz-progress").textContent = `問題 ${quiz.idx + 1} / ${stage.questions.length}`;
  $("quiz-progress-fill").style.width = `${(quiz.idx / stage.questions.length) * 100}%`;
  $("question-text").textContent = q.q;
  $("feedback").hidden = true;
  const box = $("choices");
  box.innerHTML = "";
  quiz.current.choices.forEach((c) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "choice";
    btn.textContent = c.text;
    btn.addEventListener("click", () => answer(btn, c));
    box.appendChild(btn);
  });
}
function answer(btn, choice) {
  if (quiz.current.answered) return;
  quiz.current.answered = true;
  const correct = choice.correct;
  if (correct) quiz.score++;
  quiz.records.push({ q: quiz.current.q.q, ok: correct, exp: quiz.current.q.exp });
  [...$("choices").children].forEach((el, i) => {
    el.disabled = true;
    if (quiz.current.choices[i].correct) el.classList.add("correct");
    else if (el === btn) el.classList.add("wrong");
  });
  const fr = $("feedback-result");
  fr.textContent = correct ? "正解！ ＋10 XP相当" : "不正解…";
  fr.className = "feedback-result " + (correct ? "ok" : "ng");
  $("feedback-exp").textContent =
    (correct ? "" : `正解は「${quiz.current.q.choices[quiz.current.q.answer]}」。`) + quiz.current.q.exp;
  $("btn-next").textContent = quiz.idx + 1 >= 5 ? "結果を見る" : "次の問題へ";
  $("feedback").hidden = false;
}
function finishQuiz() {
  const { u, s, score } = quiz;
  const key = stageKey(u, s);
  const prev = getStageProg(u, s);
  const wasCleared = prev.best >= 4;
  const xpGain = Math.max(0, score - prev.best) * 10 + (score >= 4 && !wasCleared ? 30 : 0);
  state.progress.stages[key] = {
    best: Math.max(prev.best, score),
    clears: prev.clears + (score >= 4 ? 1 : 0),
  };
  const beforeLv = levelFromXp(state.progress.xp || 0);
  state.progress.xp = (state.progress.xp || 0) + xpGain;
  const afterLv = levelFromXp(state.progress.xp);
  queueSync();

  $("result-score-num").textContent = score;
  $("result-msg").textContent =
    score === 5 ? "全問正解！すばらしい！" :
    score >= 4 ? "ステージクリア！次のステージが開きました。" :
    score >= 3 ? "あと少し。解説を確認してもう一度挑戦しよう。" :
    "まずは解説を読みながら、ゆっくり復習しよう。";
  $("result-xp").textContent =
    (xpGain > 0 ? `＋${xpGain} XP` : "XPの増加はありませんでした（ベスト更新で増えます）") +
    (afterLv > beforeLv ? `　レベルアップ！ Lv${beforeLv} → Lv${afterLv}「${titleForLevel(afterLv)}」` : "");
  const review = $("review");
  review.innerHTML = "";
  quiz.records.forEach((r, i) => {
    const div = document.createElement("div");
    div.className = "review-item";
    div.innerHTML = `<span class="mark ${r.ok ? "ok" : "ng"}">${r.ok ? "○" : "×"}</span> 問${i + 1}：`;
    div.appendChild(document.createTextNode(r.q));
    review.appendChild(div);
  });
  showView("result");
  renderLevel();
}

/* ---------- イベント ---------- */
$("btn-next").addEventListener("click", () => {
  quiz.idx++;
  if (quiz.idx >= 5) finishQuiz();
  else renderQuestion();
});
$("btn-quit").addEventListener("click", () => { showView("home"); renderHome(); });
$("btn-home").addEventListener("click", () => { showView("home"); renderHome(); });
$("btn-retry").addEventListener("click", () => startQuiz(quiz.u, quiz.s));

$("btn-copy-code").addEventListener("click", async () => {
  if (!state.transferCode) return;
  try {
    await navigator.clipboard.writeText(state.transferCode);
    $("transfer-msg").textContent = "コードをコピーしました。";
  } catch (e) {
    $("transfer-msg").textContent = "コピーできませんでした。コードを長押ししてコピーしてください。";
  }
});
$("btn-regen-code").addEventListener("click", async () => {
  if (!state.userId) { $("transfer-msg").textContent = "オンラインになると再発行できます。"; return; }
  if (!confirm("引き継ぎコードを再発行しますか？今までのコードは使えなくなります。")) return;
  try {
    const data = await api("/api/transfer/regenerate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId: state.userId }),
    });
    state.transferCode = data.transferCode;
    saveLocal();
    renderMyCode();
    $("transfer-msg").textContent = "新しいコードを発行しました。";
  } catch (e) {
    $("transfer-msg").textContent = "再発行に失敗しました。通信環境を確認してください。";
  }
});
$("btn-transfer").addEventListener("click", async () => {
  const code = $("input-code").value.trim();
  if (!code) return;
  if (!confirm("この端末の現在の進み具合は、引き継ぐコードの進み具合に置き換わります。よろしいですか？")) return;
  try {
    const data = await api("/api/transfer", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    state.userId = data.userId;
    state.transferCode = code.toUpperCase();
    state.progress = emptyProgress();
    state.pendingSync = true;
    saveLocal();
    await syncNow();
    $("transfer-msg").textContent = "引き継ぎが完了しました。";
    renderHome();
    renderMyCode();
  } catch (e) {
    $("transfer-msg").textContent = "コードが見つかりませんでした。入力を確認してください。";
  }
});
$("btn-reset").addEventListener("click", async () => {
  if (!confirm("進み具合をすべて消しますか？この操作は取り消せません。")) return;
  if (!confirm("本当に消しますか？")) return;
  state.progress = emptyProgress();
  queueSync();
  renderHome();
  $("transfer-msg").textContent = "進み具合をリセットしました。";
});

/* ---------- 起動 ---------- */
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
renderHome();
renderMyCode();
syncNow();
