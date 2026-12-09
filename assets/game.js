import { Chess } from "./vendor/chess.js";

const $ = (id) => document.getElementById(id);
const DEPTH = 16; // browser search depth, close to build.py's ANALYSIS_DEPTH
const REDUCED_MOTION = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---------- load ----------
const id = new URLSearchParams(location.search).get("id");
let g;
try {
  if (!id || !/^[\w-]+$/.test(id)) throw new Error("bad id");
  const res = await fetch(`data/games/${id}.json`, { cache: "no-cache" });
  if (!res.ok) throw new Error(res.status);
  g = await res.json();
  if (!g.nodes) throw new Error("old data");
} catch (e) {
  $("review").innerHTML = `<div class="card empty">This game couldn't be loaded. <a href="./">Back to all games</a>.</div>`;
  throw e;
}

const GN = g.nodes; // GN[k] = position before ply k+1 (with that move's review), GN[N] = final position
const N = GN.length - 1;
const SIDE = { white: g.white, black: g.black };
const GREEN = "#81b64c";
const START_COUNTS = { p: 8, n: 2, b: 2, r: 2, q: 1 };
const PIECE_VAL = { p: 1, n: 3, b: 3, r: 5, q: 9 };
const PIECE_ORDER = ["q", "r", "b", "n", "p"];

// ---------- state ----------
let i = N;            // plies played on the main line
let flipped = g.me === "black";
let vbase = null;     // null = main line; otherwise the main-line index the variation branches from
let vars = [];        // variation moves: {uci, san, fen, color, n, forced, eval, partial, cls, loss}
let vi = 0;           // how many variation moves are shown
let retry = null;     // {ply, san} while retrying a game move
let selected = null;  // selected square for tap-to-move
let marked = new Set(); // right-click highlighted squares
let autoTimer = null;
const AUTO_SPEEDS = [0.5, 1, 1.5, 2, 3];
const AUTO_BASE_MS = 720;
let autoSpeed = (() => {
  try {
    const v = parseFloat(localStorage.getItem("chess_autoplay_speed"));
    return AUTO_SPEEDS.includes(v) ? v : 1;
  } catch { return 1; }
})();
let prevView = { vbase: null, i: N, vi: 0, flipped };

// ---------- sound toggle ----------
const soundBtn = $("sound-toggle");
function syncSoundBtn() {
  soundBtn.setAttribute("aria-pressed", SoundFX.enabled ? "true" : "false");
  soundBtn.classList.toggle("is-muted", !SoundFX.enabled);
  $("sound-label").textContent = SoundFX.enabled ? "Sound" : "Muted";
}
soundBtn.addEventListener("click", () => {
  SoundFX.setEnabled(!SoundFX.enabled);
  syncSoundBtn();
  if (SoundFX.enabled) SoundFX.play("move");
});
syncSoundBtn();

// ---------- in-browser engine (Stockfish 19 lite, single-threaded WASM) ----------
const engine = {
  worker: null, ready: false, job: null, next: null, cache: new Map(), failed: false,
  boot() {
    if (this.worker) return;
    try {
      this.worker = new Worker(new URL("./engine/stockfish-19-lite-single.js", import.meta.url));
    } catch (e) { this.failed = true; return; }
    this.worker.onmessage = (e) => this.onLine(String(e.data));
    this.worker.onerror = () => { this.failed = true; render(); };
    this.send("uci");
    this.send("setoption name MultiPV value 2");
    this.send("isready");
  },
  send(cmd) { this.worker.postMessage(cmd); },
  analyse(fen, onUpdate) {
    const done = terminalEval(fen) || this.cache.get(fen);
    if (done) { onUpdate && onUpdate(done); return Promise.resolve(done); }
    this.boot();
    if (this.failed) return Promise.resolve(null);
    return new Promise((resolve) => {
      const req = { fen, onUpdate, resolve, info: {}, started: false, stopping: false };
      if (!this.job) return this.start(req);
      if (this.next) this.next.resolve(null);
      this.next = req;
      if (!this.job.started) { this.job.resolve(null); this.job = null; this.start(this.next); this.next = null; }
      else if (!this.job.stopping) { this.job.stopping = true; this.send("stop"); }
    });
  },
  start(req) { this.job = req; if (this.ready) this.go(); },
  go() {
    this.job.started = true;
    this.send("position fen " + this.job.fen);
    this.send(`go depth ${DEPTH}`);
  },
  onLine(line) {
    if (line === "readyok") { this.ready = true; if (this.job && !this.job.started) this.go(); return; }
    const r = this.job;
    if (!r || !r.started) return;
    if (line.startsWith("info") && line.includes(" pv ")) {
      if (r.stopping) return;
      const t = line.split(" ");
      const at = (k) => t[t.indexOf(k) + 1];
      const mpv = +at("multipv") || 1;
      const kind = at("score");
      r.info[mpv] = { depth: +at("depth"), [kind]: +t[t.indexOf("score") + 2], pv: t.slice(t.indexOf("pv") + 1) };
      if (mpv === 1 && r.info[1].depth >= 6 && r.onUpdate) r.onUpdate(toEval(r, false));
    } else if (line.startsWith("bestmove")) {
      const ev = r.info[1] ? toEval(r, true) : null;
      if (!r.stopping && ev) this.cache.set(r.fen, ev);
      r.resolve(r.stopping ? null : ev);
      this.job = null;
      if (this.next) { const n = this.next; this.next = null; this.start(n); }
    }
  },
};

function toEval(r, done) {
  const sign = r.fen.split(" ")[1] === "b" ? -1 : 1;
  const conv = (inf) => {
    if (!inf) return null;
    if (inf.mate !== undefined) { const m = sign * inf.mate; return { w: m > 0 ? 100 : 0, mate: m }; }
    const cp = sign * inf.cp;
    return { w: winFromCp(cp), cp };
  };
  const top = conv(r.info[1]);
  const alt = conv(r.info[2]);
  return { ...top, best: r.info[1].pv[0], pvSan: sanLine(r.fen, r.info[1].pv.slice(0, 8)),
           alt_w: alt ? alt.w : undefined, depth: r.info[1].depth, done };
}

function terminalEval(fen) {
  const c = new Chess(fen);
  if (c.isCheckmate()) return { w: c.turn() === "w" ? 0 : 100, mate: 0, pvSan: [], done: true };
  if (c.isDraw() || c.isStalemate()) return { w: 50, cp: 0, pvSan: [], done: true };
  return null;
}

function sanLine(fen, ucis) {
  const c = new Chess(fen), out = [];
  for (const u of ucis) {
    try { out.push(c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).san); } catch (e) { break; }
  }
  return out;
}

// Mirrors classify() in build.py for categories that need no game history.
function classifyLive(pe, ce, uci, moverWhite, forced, recapture) {
  const factor = SPEED_FACTOR[(g.speed || "unknown").toLowerCase()] ?? 1.0;
  const mv = (w) => (moverWhite ? w : 100 - w) / 100;
  const eb = mv(pe.w), ea = mv(ce.w), loss = Math.max(0, eb - ea);
  if (forced) return ["forced", loss];
  let cls = uci === pe.best || loss < 0.005 * factor ? "best"
    : loss <= 0.02 * factor ? "excellent" : loss <= 0.05 * factor ? "good"
    : loss <= 0.10 * factor ? "inaccuracy" : loss <= 0.20 * factor ? "mistake" : "blunder";
  const ealt = pe.alt_w != null ? mv(pe.alt_w) : null;
  if (cls === "best" && ealt != null && eb - ealt >= 0.15 && ea >= 0.40 && eb < 0.92 && !recapture) cls = "great";
  return [cls, loss];
}

let bookP = null;
const loadBook = () => (bookP ??= fetch("data/book.json").then((r) => r.json()).catch(() => ({})));
const epd = (fen) => fen.split(" ").slice(0, 4).join(" ");

// ---------- position helpers ----------
const gameEval = (k) => ({ ...GN[k], pvSan: GN[k].pv || [], done: true });
const curFen = () => (vbase === null ? GN[i].fen : vi === 0 ? GN[vbase].fen : vars[vi - 1].fen);
function curEval() {
  if (vbase === null) return gameEval(i);
  if (vi === 0) return gameEval(vbase);
  const v = vars[vi - 1];
  return v.eval || v.partial || null;
}
function parentEval(idx) { return idx > 0 ? vars[idx - 1].eval : gameEval(vbase); }
function lastMove() {
  if (vbase === null || vi === 0) {
    const k = vbase === null ? i : vbase;
    return k > 0 ? { uci: GN[k - 1].uci, san: GN[k - 1].san, cls: GN[k - 1].cls, best: GN[k - 1].best } : null;
  }
  const v = vars[vi - 1], pe = parentEval(vi - 1);
  return { uci: v.uci, san: v.san, cls: v.cls, best: pe && pe.best };
}
const moveNum = (n, color) => `${n}${color === "white" ? "." : "…"}`;

function soundForMove(san) {
  if (!san) return "move";
  if (san.includes("+") || san.includes("#")) return "check";
  if (san.startsWith("O-O")) return "castle";
  if (san.includes("=")) return "promote";
  if (san.includes("x")) return "capture";
  return "move";
}

function capturedFor(fen) {
  const onBoard = { w: { p: 0, n: 0, b: 0, r: 0, q: 0 }, b: { p: 0, n: 0, b: 0, r: 0, q: 0 } };
  const c = new Chess(fen);
  for (const row of c.board()) {
    for (const sq of row) {
      if (sq && sq.type !== "k") onBoard[sq.color][sq.type]++;
    }
  }
  const mat = { w: 0, b: 0 };
  const capBy = { w: [], b: [] }; // pieces captured BY side (opponent pieces missing)
  for (const pt of PIECE_ORDER) {
    const lostB = Math.max(0, START_COUNTS[pt] - onBoard.b[pt]);
    const lostW = Math.max(0, START_COUNTS[pt] - onBoard.w[pt]);
    for (let k = 0; k < lostB; k++) capBy.w.push("b" + pt.toUpperCase());
    for (let k = 0; k < lostW; k++) capBy.b.push("w" + pt.toUpperCase());
    mat.w += onBoard.w[pt] * PIECE_VAL[pt];
    mat.b += onBoard.b[pt] * PIECE_VAL[pt];
  }
  return {
    white: { pieces: capBy.w, adv: mat.w > mat.b ? mat.w - mat.b : 0 },
    black: { pieces: capBy.b, adv: mat.b > mat.w ? mat.b - mat.w : 0 },
  };
}

// ---------- tabs ----------
const tabBtns = [...document.querySelectorAll(".tab")];
const tabPanes = [...document.querySelectorAll(".tab-pane")];
function setTab(tabId) {
  tabBtns.forEach((b) => {
    const active = b.id === tabId;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", active ? "true" : "false");
  });
  tabPanes.forEach((p) => {
    const active = p.getAttribute("aria-labelledby") === tabId;
    p.classList.toggle("active", active);
    p.hidden = !active;
  });
}
tabBtns.forEach((b) => b.addEventListener("click", () => setTab(b.id)));

// ---------- static panels ----------
const wRating = gameRating(g, "white");
const bRating = gameRating(g, "black");
document.title = `${g.white.name} vs ${g.black.name} · Game Review`;
$("title").textContent = `${g.white.name} vs ${g.black.name}, game review`;
$("ext").href = g.url;
$("meta").textContent = `${cap(g.speed)} · ${fmtDate(g.date)}`;
$("opening-info").innerHTML = `<span class="muted">Opening</span><strong>${esc(g.opening || "Unknown opening")}</strong>`;
$("accs").innerHTML = `
  <div class="sb-col">
    <div class="sb-player">${esc(g.white.name)}</div>
    <div class="big w num">${g.white.accuracy.toFixed(1)}</div>
    <div class="sb-rating num" title="Estimated Game Rating"><span class="sb-rlbl">Game Rating</span><b>${wRating}</b></div>
  </div>
  <div class="sb-mid">
    <span>Accuracy</span>
    <span class="sb-vs">vs</span>
  </div>
  <div class="sb-col">
    <div class="sb-player">${esc(g.black.name)}</div>
    <div class="big b num">${g.black.accuracy.toFixed(1)}</div>
    <div class="sb-rating num" title="Estimated Game Rating"><span class="sb-rlbl">Game Rating</span><b>${bRating}</b></div>
  </div>`;

const counts = { white: {}, black: {} };
for (const n of GN) if (n.cls) counts[n.color][n.cls] = (counts[n.color][n.cls] || 0) + 1;
const maxCount = Math.max(1, ...CLASS_ORDER.flatMap((k) => [counts.white[k] || 0, counts.black[k] || 0]));
$("counts").insertAdjacentHTML("beforeend", CLASS_ORDER.map((k) => {
  const wc = counts.white[k] || 0, bc = counts.black[k] || 0;
  const ww = Math.round((wc / maxCount) * 100), bw = Math.round((bc / maxCount) * 100);
  return `<tr>
    <td class="num t-${k}">${wc}</td>
    <td class="bar-cell w"><span class="rep-track w"><span class="rep-bar" style="width:${ww}%;background:var(--c-${k})"></span></span></td>
    <td><span class="k">${badge(k)}${CLASS[k].label}</span></td>
    <td class="bar-cell b"><span class="rep-track b"><span class="rep-bar" style="width:${bw}%;background:var(--c-${k})"></span></span></td>
    <td class="num t-${k}">${bc}</td></tr>`;
}).join(""));

let rows = "";
for (let k = 0; k < N; k += 2) {
  const cell = (n) => n && n.san
    ? `<button class="mv" type="button" data-i="${n.ply}" aria-label="${n.color} ${esc(n.san)}, ${CLASS[n.cls].label}"><span>${esc(n.san)}</span>${badge(n.cls)}</button>` : "";
  rows += `<tr><td class="n num">${GN[k].n}.</td><td>${cell(GN[k])}</td><td>${cell(k + 1 < N ? GN[k + 1] : null)}</td></tr>`;
}
$("moves").innerHTML = `<table>${rows}</table>`;
$("moves").addEventListener("click", (e) => {
  const b = e.target.closest(".mv");
  if (b) { stopAuto(); go(+b.dataset.i, { sound: true }); }
});

const momentsList = GN.filter((n) => n.color === g.me && [...BAD, "brilliant", "great"].includes(n.cls));
$("km-count").textContent = momentsList.length;
$("moments").innerHTML = momentsList.length ? momentsList.map((n) => `<li><button type="button" data-i="${n.ply}">${badge(n.cls)}
    <span><b>${moveNum(n.n, n.color)} ${esc(n.san)}</b>
    <span class="muted"> · ${CLASS[n.cls].label}${BAD.includes(n.cls) ? ` · best was ${esc(n.best_san || "?")}` : ""}</span></span></button></li>`).join("")
  : `<li class="muted empty-moments">No inaccuracies, mistakes, or blunders. Clean game.</li>`;
$("moments").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (b) { stopAuto(); go(+b.dataset.i, { sound: true }); }
});

const graph = $("graph");
const graphReadout = $("graph-readout");
const W = Math.max(N, 1);
graph.setAttribute("viewBox", `0 0 ${W} 100`);
graph.innerHTML = `<polygon points="0,100 ${GN.map((n, k) => `${k},${(100 - n.w).toFixed(1)}`).join(" ")} ${N},100" fill="#eceae4"/>
  <line x1="0" x2="${W}" y1="50" y2="50" stroke="#7c7770" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>
  ${GN.filter((n) => n.color === g.me && ["mistake", "miss", "blunder"].includes(n.cls)).map((n) =>
    `<line x1="${n.ply}" x2="${n.ply}" y1="0" y2="100" stroke="var(--c-${n.cls})" stroke-width="2" vector-effect="non-scaling-stroke" opacity=".85"/>`).join("")}
  <line id="cursor" y1="0" y2="100" stroke="#e5b94c" stroke-width="2.5" vector-effect="non-scaling-stroke"/>`;

function updateGraphReadout(k) {
  const idx = Math.max(0, Math.min(N, k));
  const wPct = Math.round(GN[idx].w);
  if (idx === 0) {
    graphReadout.textContent = `Start · ${wPct}% White`;
    return;
  }
  const mv = GN[idx - 1];
  graphReadout.textContent = `${moveNum(mv.n, mv.color)} ${mv.san} · ${wPct}% White`;
}

graph.addEventListener("click", (e) => {
  stopAuto();
  const r = graph.getBoundingClientRect();
  go(Math.round(((e.clientX - r.left) / r.width) * W), { sound: true });
});
graph.addEventListener("mousemove", (e) => {
  const r = graph.getBoundingClientRect();
  updateGraphReadout(Math.round(((e.clientX - r.left) / r.width) * W));
});
graph.addEventListener("mouseleave", () => updateGraphReadout(vbase === null ? i : vbase));

// ---------- persistent board squares + animated pieces ----------
const sqElems = new Map();
function buildBoardGrid() {
  let html = "";
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const r = flipped ? row : 7 - row, f = flipped ? 7 - col : col;
      const sq = String.fromCharCode(97 + f) + (r + 1);
      let coords = "";
      if (col === 0) coords += `<span class="coord rank">${r + 1}</span>`;
      if (row === 7) coords += `<span class="coord file">${String.fromCharCode(97 + f)}</span>`;
      html += `<div class="sq ${(r + f) % 2 ? "l" : "d"}" data-sq="${sq}">${coords}<span class="sq-ind"></span><span class="sq-badge"></span></div>`;
    }
  }
  $("squares").innerHTML = html;
  sqElems.clear();
  $("squares").querySelectorAll(".sq").forEach((el) => sqElems.set(el.dataset.sq, el));
}
buildBoardGrid();

function sqColRow(sq) {
  const f = sq.charCodeAt(0) - 97, r = +sq[1] - 1;
  return [flipped ? 7 - f : f, flipped ? r : 7 - r];
}
function sqXY(sq) {
  const [col, row] = sqColRow(sq);
  return [col + 0.5, row + 0.5];
}
function arrow(uci, color) {
  const [x1, y1] = sqXY(uci.slice(0, 2)), [x2, y2] = sqXY(uci.slice(2, 4));
  const len = Math.hypot(x2 - x1, y2 - y1), k = (len - 0.34) / len, id = "m" + color.slice(1);
  return `<marker id="${id}" viewBox="0 0 10 10" refX="2.5" refY="5" markerWidth="2.4" markerHeight="2.4" orient="auto"><path d="M0 0L10 5L0 10z" fill="${color}"/></marker>
    <line x1="${x1}" y1="${y1}" x2="${x1 + (x2 - x1) * k}" y2="${y1 + (y2 - y1) * k}" stroke="${color}" stroke-width=".18" stroke-linecap="round" opacity=".9" marker-end="url(#${id})"/>`;
}
function squareAt(x, y) {
  const r = $("board").getBoundingClientRect();
  const col = Math.floor(((x - r.left) / r.width) * 8), row = Math.floor(((y - r.top) / r.height) * 8);
  if (col < 0 || col > 7 || row < 0 || row > 7) return null;
  const f = flipped ? 7 - col : col, rank = flipped ? row : 7 - row;
  return String.fromCharCode(97 + f) + (rank + 1);
}

function castlingRookMove(uci, reverse) {
  const pairs = {
    e1g1: ["h1", "f1"], e1c1: ["a1", "d1"],
    e8g8: ["h8", "f8"], e8c8: ["a8", "d8"],
  };
  const pair = pairs[uci];
  if (!pair) return null;
  return reverse ? [pair[1], pair[0]] : pair;
}

function getTransitionMove() {
  if (prevView.flipped !== flipped) return null;
  // Same branch, 1 ply step
  if (vbase === null && prevView.vbase === null) {
    if (i === prevView.i + 1 && i > 0) {
      const uci = GN[i - 1].uci;
      return { from: uci.slice(0, 2), to: uci.slice(2, 4), rook: castlingRookMove(uci, false) };
    }
    if (i === prevView.i - 1 && prevView.i > 0) {
      const uci = GN[prevView.i - 1].uci;
      return { from: uci.slice(2, 4), to: uci.slice(0, 2), rook: castlingRookMove(uci, true) };
    }
  } else if (vbase !== null && prevView.vbase === vbase) {
    if (vi === prevView.vi + 1 && vi > 0) {
      const uci = vars[vi - 1].uci;
      return { from: uci.slice(0, 2), to: uci.slice(2, 4), rook: castlingRookMove(uci, false) };
    }
    if (vi === prevView.vi - 1 && prevView.vi > 0) {
      const uci = vars[prevView.vi - 1].uci;
      return { from: uci.slice(2, 4), to: uci.slice(0, 2), rook: castlingRookMove(uci, true) };
    }
  } else if (vbase !== null && prevView.vbase === null && vi === 1 && prevView.i === vbase) {
    const uci = vars[0].uci;
    return { from: uci.slice(0, 2), to: uci.slice(2, 4), rook: castlingRookMove(uci, false) };
  }
  return null;
}

function renderBoard(animate = true) {
  if (prevView.flipped !== flipped) buildBoardGrid();
  const c = new Chess(curFen());
  const grid = c.board();
  const last = lastMove();
  const from = last && last.uci.slice(0, 2), to = last && last.uci.slice(2, 4);
  const targets = selected ? new Set(c.moves({ square: selected, verbose: true }).map((m) => m.to)) : new Set();

  let piecesHtml = "";
  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const sq = String.fromCharCode(97 + f) + (r + 1);
      const p = grid[7 - r][f];
      const el = sqElems.get(sq);
      if (el) {
        el.classList.toggle("hl", sq === from || sq === to);
        el.classList.toggle("sel", sq === selected);
        el.classList.toggle("marked", marked.has(sq));
        const ind = el.querySelector(".sq-ind");
        ind.className = targets.has(sq) ? (p ? "sq-ind cap" : "sq-ind dot") : "sq-ind";
        const bEl = el.querySelector(".sq-badge");
        const nextBadge = (sq === to && last.cls) ? badge(last.cls) : "";
        if (bEl.dataset.cls !== (sq === to ? (last.cls || "") : "")) {
          bEl.innerHTML = nextBadge;
          bEl.dataset.cls = sq === to ? (last.cls || "") : "";
        }
      }
      if (p) {
        const [col, row] = sqColRow(sq);
        const name = p.color + p.type.toUpperCase();
        piecesHtml += `<img class="piece" data-sq="${sq}" src="assets/pieces/${name}.svg" alt="" draggable="false" style="transform:translate3d(${col * 100}%,${row * 100}%,0)">`;
      }
    }
  }
  const piecesLayer = $("pieces");
  piecesLayer.innerHTML = piecesHtml;

  if (animate && !REDUCED_MOTION()) {
    const trans = getTransitionMove();
    if (trans) {
      const animateSq = (fromSq, toSq) => {
        const img = piecesLayer.querySelector(`.piece[data-sq="${toSq}"]`);
        if (!img) return;
        const [fc, fr] = sqColRow(fromSq);
        const [tc, tr] = sqColRow(toSq);
        const slideDur = autoTimer ? Math.min(115, Math.max(55, Math.round(autoDelay() * 0.45))) : 115;
        img.animate(
          [
            { transform: `translate3d(${fc * 100}%, ${fr * 100}%, 0)` },
            { transform: `translate3d(${tc * 100}%, ${tr * 100}%, 0)` },
          ],
          { duration: slideDur, easing: "cubic-bezier(0.2, 0.9, 0.3, 1)" }
        );
      };
      animateSq(trans.from, trans.to);
      if (trans.rook) animateSq(trans.rook[0], trans.rook[1]);
    }
  }

  $("squares").setAttribute("aria-label", `Board, ${c.turn() === "w" ? "White" : "Black"} to move`);
  const showBest = last && last.best && last.best !== last.uci && last.cls && !["best", "book", "forced", "brilliant", "great"].includes(last.cls);
  $("arrows").innerHTML = showBest ? arrow(last.best, GREEN) : "";
}

function renderEval() {
  const ev = curEval();
  const bar = $("evalbar"), lbl = $("evallbl");
  bar.classList.toggle("flipped", flipped);
  bar.classList.toggle("thinking", !ev || !ev.done);
  if (!ev) { lbl.textContent = "…"; return; }
  $("evalfill").style.height = ev.w + "%";
  const over = vbase === null && i === N && g.result !== "*";
  lbl.textContent = over ? g.result.replace("1/2-1/2", "½")
    : ev.mate != null ? (ev.mate === 0 ? "#" : "M" + Math.abs(ev.mate))
    : (Math.abs(ev.cp ?? 0) / 100).toFixed(1);
  const whiteAhead = ev.w >= 50;
  lbl.className = "lbl num " + (whiteAhead !== flipped ? "low" : "high");
  lbl.style.color = whiteAhead ? "#1d1b18" : "#f3f2ef";
  bar.setAttribute("aria-label", ev.mate ? `Mate in ${Math.abs(ev.mate)} for ${ev.mate > 0 ? "White" : "Black"}`
    : `Evaluation ${(ev.cp ?? 0) >= 0 ? "+" : ""}${((ev.cp ?? 0) / 100).toFixed(1)}`);
}

function evalText(ev) {
  if (!ev) return "";
  if (ev.mate != null) return ev.mate === 0 ? "#" : `${ev.mate > 0 ? "+" : "-"}M${Math.abs(ev.mate)}`;
  const p = (ev.cp ?? 0) / 100;
  return (p >= 0 ? "+" : "") + p.toFixed(2);
}

function playerBar(side, capData) {
  const p = SIDE[side];
  const capHtml = capData.pieces.map((code) => `<img src="assets/pieces/${code}.svg" alt="">`).join("");
  const advHtml = capData.adv ? `<span class="mat-adv num">+${capData.adv}</span>` : "";
  return `<span class="pa ${side[0]}" aria-hidden="true">${esc(p.name[0].toUpperCase())}</span>
    <span class="name">${esc(p.name)}</span>
    ${p.elo ? `<span class="elo num">(${p.elo})</span>` : ""}
    ${side === g.me ? `<span class="you">You</span>` : ""}
    <span class="captured" aria-hidden="true">${capHtml}${advHtml}</span>`;
}

const headline = (cls, num, san, extra = "") =>
  `<div class="headline t-${cls}">${badge(cls)}<span>${num} ${esc(san)} ${CLASS[cls].phrase}${extra}</span></div>`;

function renderCoach() {
  const coach = $("coach"), actions = $("actions"), pillSlot = $("cls-pill-slot");
  let html = "", acts = "", pill = "";
  if (vbase === null) {
    if (i === 0) {
      pill = `<span class="cls-pill">Start</span>`;
      html = `<div class="headline">Starting position</div><p>Step forward with <kbd>→</kbd> or press <kbd>Space</kbd> to play through the game.</p>`;
    } else {
      const m = GN[i - 1];
      pill = classPill(m.cls);
      const body = m.cls === "book" ? m.text.replace(/^.*? in the /, "")
        : m.text.startsWith(m.san + " ") ? m.text.replace(/^.*?[.!](\s|$)/, "") : m.text;
      html = headline(m.cls, moveNum(m.n, m.color), m.san) + (body ? `<p>${esc(body)}</p>` : "");
      if (i === N) html += `<p class="muted game-over-line">Game over · ${esc(g.result)}</p>`;
      if (m.best && m.best !== m.uci && !["best", "book", "forced", "brilliant", "great"].includes(m.cls)) {
        acts = `<button class="btn primary" type="button" data-act="best">Show best move</button><button class="btn" type="button" data-act="retry">Retry move</button>`;
      }
    }
  } else {
    const path = vars.slice(0, vi).map((v, k) => (k === 0 || v.color === "white" ? moveNum(v.n, v.color) + " " : "") + v.san).join(" ");
    if (vi === 0) {
      pill = `<span class="cls-pill">${retry ? "Retry" : "Variation"}</span>`;
      html = retry ? `<div class="headline">Retry: find a better move than ${esc(retry.san)}</div><p>Play a move on the board.</p>`
                   : `<div class="headline">Exploring variation</div><p>Move a piece on the board to analyze.</p>`;
    } else {
      const v = vars[vi - 1];
      if (!v.cls) {
        pill = `<span class="cls-pill">Analyzing</span>`;
        html = `<div class="headline"><span class="spinner" aria-hidden="true"></span><span>${moveNum(v.n, v.color)} ${esc(v.san)}: analyzing…</span></div>`;
      } else {
        pill = classPill(v.cls);
        const pe = parentEval(vi - 1);
        const bestSan = pe && pe.best ? sanLine(vi > 1 ? vars[vi - 2].fen : GN[vbase].fen, [pe.best])[0] : null;
        const good = ["brilliant", "great", "best", "excellent", "forced"].includes(v.cls);
        html = headline(v.cls, moveNum(v.n, v.color), v.san, retry && vi === 1 && good ? ". Well found!" : "");
        if (v.opening) html += `<p>${esc(v.opening)}</p>`;
        else if (!["best", "great", "brilliant", "forced"].includes(v.cls) && bestSan) html += `<p>Best was <b class="t-best">${esc(bestSan)}</b>.</p>`;
        if (retry && vi === 1 && !good) acts += `<button class="btn primary" type="button" data-act="again">Try again</button>`;
      }
      html += `<p class="line">Line: ${esc(path)}</p>`;
    }
    acts += `<button class="btn${acts ? "" : " primary"}" type="button" data-act="back">Back to game</button>`;
  }
  if (engine.failed && vbase !== null) html += `<p class="muted">The in-browser engine couldn't start, so moves you try can't be rated.</p>`;
  pillSlot.innerHTML = pill;
  coach.innerHTML = html;
  actions.innerHTML = acts;

  const ev = curEval();
  $("engine-line").innerHTML = ev && ev.pvSan && ev.pvSan.length
    ? `<span class="ev num">${evalText(ev)}</span><span class="pv">${esc(ev.pvSan.join(" "))}</span>${ev.done ? "" : `<span class="muted">d${ev.depth}</span>`}`
    : ev && ev.done ? "" : `<span class="muted">Engine thinking…</span>`;
}

function render(opts = {}) {
  const { animate = true } = opts;
  const bottom = flipped ? "black" : "white";
  const top = bottom === "white" ? "black" : "white";
  const caps = capturedFor(curFen());
  $("top-player").innerHTML = playerBar(top, caps[top]);
  $("bottom-player").innerHTML = playerBar(bottom, caps[bottom]);
  renderBoard(animate);
  renderEval();
  renderCoach();
  const onMain = vbase === null;
  $("first").disabled = onMain && i === 0;
  $("prev").disabled = onMain && i === 0;
  $("next").disabled = onMain ? i === N : vi === vars.length;
  $("last").disabled = onMain && i === N;
  $("autoplay").classList.toggle("playing", !!autoTimer);
  $("autoplay").setAttribute("aria-label", autoTimer ? "Pause auto-play" : "Play moves automatically");

  const at = onMain ? i : vbase;
  document.querySelectorAll(".mv").forEach((b) => b.setAttribute("aria-current", +b.dataset.i === at ? "true" : "false"));
  const cur = document.querySelector('.mv[aria-current="true"]'), box = $("moves");
  if (cur && box.offsetParent !== null) {
    const topPos = cur.offsetTop - box.offsetTop;
    if (topPos < box.scrollTop || topPos > box.scrollTop + box.clientHeight - 44) box.scrollTop = topPos - box.clientHeight / 2;
  }
  $("cursor").setAttribute("x1", at);
  $("cursor").setAttribute("x2", at);
  updateGraphReadout(at);
  if (!onMain && vi > 0 && !vars[vi - 1].cls && !vars[vi - 1].pending) rate(vars[vi - 1]);
  prevView = { vbase, i, vi, flipped };
}

// ---------- auto-play ----------
const autoDelay = () => Math.round(AUTO_BASE_MS / autoSpeed);
function syncSpeedBtn() {
  const btn = $("speed");
  if (!btn) return;
  $("speed-lbl").textContent = `${autoSpeed}×`;
  btn.classList.toggle("is-custom", autoSpeed !== 1);
  btn.setAttribute("aria-label", `Autoplay speed: ${autoSpeed}x. Click to change.`);
  btn.title = `Autoplay speed (${autoSpeed}×) · [ slower · ] faster`;
}
function startAutoLoop() {
  clearInterval(autoTimer);
  autoTimer = setInterval(() => {
    if (vbase !== null || i >= N) { stopAuto(); return; }
    go(i + 1, { sound: true });
    if (i >= N) stopAuto();
  }, autoDelay());
}
function setAutoSpeed(nextSpeed) {
  autoSpeed = nextSpeed;
  try { localStorage.setItem("chess_autoplay_speed", String(autoSpeed)); } catch {}
  syncSpeedBtn();
  if (autoTimer) startAutoLoop();
}
function cycleAutoSpeed() {
  const idx = AUTO_SPEEDS.indexOf(autoSpeed);
  // Step forward from 1x -> 1.5x -> 2x -> 3x -> 0.5x -> 1x
  setAutoSpeed(AUTO_SPEEDS[(idx + 1) % AUTO_SPEEDS.length]);
}
syncSpeedBtn();

function stopAuto() {
  if (!autoTimer) return;
  clearInterval(autoTimer);
  autoTimer = null;
  $("autoplay").classList.remove("playing");
  $("autoplay").setAttribute("aria-label", "Play moves automatically");
}
function toggleAuto() {
  if (autoTimer) { stopAuto(); return; }
  if (vbase !== null) go(i);
  if (i >= N) go(0);
  startAutoLoop();
  render({ animate: false });
}

// ---------- actions ----------
function go(k, opts = {}) {
  vbase = null; vars = []; vi = 0; retry = null; selected = null; marked.clear();
  const target = Math.max(0, Math.min(N, k));
  const moved = target !== i;
  i = target;
  if (opts.sound && moved && i > 0) SoundFX.play(soundForMove(GN[i - 1].san));
  render({ animate: opts.animate !== false });
}

async function ensureEval(v) {
  if (v.eval) return v.eval;
  const ev = await engine.analyse(v.fen, (p) => { v.partial = p; if (vars[vi - 1] === v) { renderEval(); renderCoach(); } });
  if (ev) v.eval = ev;
  return v.eval || null;
}

async function rate(v) {
  v.pending = true;
  const idx = vars.indexOf(v);
  const pe = idx > 0 ? await ensureEval(vars[idx - 1]) : gameEval(vbase);
  const ce = vars.includes(v) ? await ensureEval(v) : null;
  v.pending = false;
  if (!pe || !ce || !vars.includes(v)) return;
  const prev = idx > 0 ? vars[idx - 1].uci : vbase > 0 ? GN[vbase - 1].uci : null;
  const book = await loadBook();
  const lineInBook = idx > 0 ? vars[idx - 1].cls === "book" : GN.slice(0, vbase).every((n) => n.cls === "book");
  if (lineInBook && book[epd(v.fen)]) { v.cls = "book"; v.opening = book[epd(v.fen)]; v.loss = 0; if (vars[vi - 1] === v) render({ animate: false }); return; }
  [v.cls, v.loss] = classifyLive(pe, ce, v.uci, v.color === "white", v.forced, !!(prev && v.capture && prev.slice(2, 4) === v.uci.slice(2, 4)));
  if (vars[vi - 1] === v) render({ animate: false });
}

function play(from, to, opts = {}) {
  stopAuto();
  marked.clear();
  const fen = curFen();
  const c = new Chess(fen);
  let mv;
  try { mv = c.move({ from, to, promotion: "q" }); } catch (e) { return false; }
  const uci = mv.from + mv.to + (mv.promotion || "");
  selected = null;
  if (vbase === null && i < N && uci === GN[i].uci) {
    go(i + 1, { sound: true, animate: opts.animate });
    return true;
  }
  if (vbase === null) { vbase = i; vars = []; vi = 0; }
  vars = vars.slice(0, vi);
  const v = { uci, san: mv.san, fen: c.fen(), color: mv.color === "w" ? "white" : "black", n: +fen.split(" ")[5],
              forced: new Chess(fen).moves().length === 1, capture: !!mv.captured };
  vars.push(v);
  vi = vars.length;
  SoundFX.play(soundForMove(mv.san));
  render({ animate: opts.animate !== false });
  rate(v);
  return true;
}

$("actions").addEventListener("click", (e) => {
  const act = e.target.closest("button")?.dataset.act;
  if (!act) return;
  stopAuto();
  if (act === "back") return go(i);
  if (act === "best" || act === "retry") {
    const m = GN[i - 1];
    vbase = i - 1; vars = []; vi = 0; selected = null;
    retry = act === "retry" ? { san: m.san } : null;
    if (act === "best") { play(m.best.slice(0, 2), m.best.slice(2, 4)); return; }
    render({ animate: false });
    engine.boot();
  }
  if (act === "again") { vars = []; vi = 0; render({ animate: false }); }
});

$("first").onclick = () => { stopAuto(); go(0, { sound: false }); };
$("prev").onclick = () => {
  stopAuto();
  if (vbase === null) go(i - 1, { sound: true });
  else if (vi > 0) { vi--; selected = null; SoundFX.play("move"); render({ animate: true }); }
  else go(vbase, { sound: true });
};
$("autoplay").onclick = toggleAuto;
$("next").onclick = () => {
  stopAuto();
  if (vbase === null) go(i + 1, { sound: true });
  else if (vi < vars.length) { vi++; SoundFX.play(soundForMove(vars[vi - 1].san)); render({ animate: true }); }
};
$("last").onclick = () => { stopAuto(); go(N, { sound: true }); };
$("flip").onclick = () => { flipped = !flipped; render({ animate: false }); };
$("speed").onclick = cycleAutoSpeed;

document.addEventListener("keydown", (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.target.closest("input, textarea")) return;
  const map = { ArrowLeft: "prev", ArrowRight: "next", Home: "first", End: "last" };
  if (map[e.key]) { e.preventDefault(); $(map[e.key]).click(); }
  else if (e.key === " ") { e.preventDefault(); toggleAuto(); }
  else if (e.key === "[") setAutoSpeed(AUTO_SPEEDS[Math.max(0, AUTO_SPEEDS.indexOf(autoSpeed) - 1)]);
  else if (e.key === "]") setAutoSpeed(AUTO_SPEEDS[Math.min(AUTO_SPEEDS.length - 1, AUTO_SPEEDS.indexOf(autoSpeed) + 1)]);
  else if (e.key === "f" || e.key === "F") $("flip").click();
  else if (e.key === "Escape" && vbase !== null) { stopAuto(); go(i); }
});

// ---------- pointer: tap-to-move, drag, and right-click mark ----------
let drag = null;
const board = $("board");
board.addEventListener("contextmenu", (e) => e.preventDefault());
board.addEventListener("pointerdown", (e) => {
  const sq = squareAt(e.clientX, e.clientY);
  if (!sq) return;
  if (e.button === 2) {
    if (marked.has(sq)) marked.delete(sq); else marked.add(sq);
    renderBoard(false);
    return;
  }
  if (e.button !== 0) return;
  if (marked.size) { marked.clear(); renderBoard(false); }
  const c = new Chess(curFen());
  const p = c.get(sq);
  if (selected && selected !== sq && (!p || p.color !== c.turn())) {
    if (play(selected, sq)) return;
  }
  if (p && p.color === c.turn()) {
    selected = sq;
    renderBoard(false);
    const img = $("pieces").querySelector(`.piece[data-sq="${sq}"]`);
    drag = { from: sq, x: e.clientX, y: e.clientY, img, ghost: null };
    board.setPointerCapture(e.pointerId);
  } else if (selected) {
    selected = null;
    renderBoard(false);
  }
});
board.addEventListener("pointermove", (e) => {
  if (!drag) return;
  if (!drag.ghost) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5 || !drag.img) return;
    const size = board.getBoundingClientRect().width / 8;
    drag.ghost = drag.img.cloneNode();
    drag.ghost.className = "ghost";
    drag.ghost.style.width = drag.ghost.style.height = size + "px";
    document.body.appendChild(drag.ghost);
    drag.img.style.opacity = "0.22";
  }
  drag.ghost.style.transform = `translate3d(${e.clientX - drag.ghost.offsetWidth / 2}px, ${e.clientY - drag.ghost.offsetHeight / 2}px, 0) scale(1.08)`;
});
function endDrag(e) {
  if (!drag) return;
  const d = drag;
  drag = null;
  if (d.ghost) {
    d.ghost.remove();
    const to = squareAt(e.clientX, e.clientY);
    if (!(to && to !== d.from && play(d.from, to, { animate: false }))) renderBoard(false);
  }
}
board.addEventListener("pointerup", endDrag);
board.addEventListener("pointercancel", endDrag);

render({ animate: false });
