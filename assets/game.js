import { Chess } from "./vendor/chess.js";

const $ = (id) => document.getElementById(id);
const DEPTH = 16; // browser search depth, close to build.py's ANALYSIS_DEPTH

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
const GREEN = "#22a355";

// ---------- state ----------
let i = N;            // plies played on the main line
let flipped = g.me === "black";
let vbase = null;     // null = main line; otherwise the main-line index the variation branches from
let vars = [];        // variation moves: {uci, san, fen, color, n, forced, eval, partial, cls, loss}
let vi = 0;           // how many variation moves are shown
let retry = null;     // {ply, san} while retrying a game move
let selected = null;  // selected square for tap-to-move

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
      if (r.stopping) return; // stale lines from a search we already replaced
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

// Mirrors classify() in build.py for the categories that need no game history.
function classifyLive(pe, ce, uci, moverWhite, forced, recapture) {
  const mv = (w) => (moverWhite ? w : 100 - w) / 100;
  const eb = mv(pe.w), ea = mv(ce.w), loss = Math.max(0, eb - ea);
  if (forced) return ["forced", loss];
  let cls = uci === pe.best || loss < 0.005 ? "best"
    : loss <= 0.02 ? "excellent" : loss <= 0.05 ? "good" : loss <= 0.10 ? "inaccuracy" : loss <= 0.20 ? "mistake" : "blunder";
  const ealt = pe.alt_w != null ? mv(pe.alt_w) : null;
  if (cls === "best" && ealt != null && eb - ealt >= 0.15 && ea >= 0.40 && eb < 0.92 && !recapture) cls = "great";
  return [cls, loss];
}

// Opening book (EPD -> opening name), loaded on the first move tried on the board.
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
    return k > 0 ? { uci: GN[k - 1].uci, cls: GN[k - 1].cls, best: GN[k - 1].best } : null;
  }
  const v = vars[vi - 1], pe = parentEval(vi - 1);
  return { uci: v.uci, cls: v.cls, best: pe && pe.best };
}
const moveNum = (n, color) => `${n}${color === "white" ? "." : "…"}`;

// ---------- static panels ----------
document.title = `${g.white.name} vs ${g.black.name} · Game Review`;
$("title").textContent = `${g.white.name} vs ${g.black.name}, game review`;
$("ext").href = g.url;
$("meta").textContent = `${cap(g.speed)} · ${fmtDate(g.date)}`;
$("accs").innerHTML = `
  <div><div class="big w num">${g.white.accuracy.toFixed(1)}</div><div class="lbl">${esc(g.white.name)}</div></div>
  <div class="lbl">Accuracy</div>
  <div><div class="big b num">${g.black.accuracy.toFixed(1)}</div><div class="lbl">${esc(g.black.name)}</div></div>`;

const counts = { white: {}, black: {} };
for (const n of GN) if (n.cls) counts[n.color][n.cls] = (counts[n.color][n.cls] || 0) + 1;
$("counts").insertAdjacentHTML("beforeend", CLASS_ORDER.map((k) => `<tr>
    <td class="num t-${k}">${counts.white[k] || 0}</td>
    <td><span class="k">${badge(k)}${CLASS[k].label}</span></td>
    <td class="num t-${k}">${counts.black[k] || 0}</td></tr>`).join(""));

let rows = "";
for (let k = 0; k < N; k += 2) {
  const cell = (n) => n && n.san
    ? `<button class="mv" data-i="${n.ply}" aria-label="${n.color} ${esc(n.san)}, ${CLASS[n.cls].label}">${esc(n.san)}${badge(n.cls)}</button>` : "";
  rows += `<tr><td class="n num">${GN[k].n}.</td><td>${cell(GN[k])}</td><td>${cell(k + 1 < N ? GN[k + 1] : null)}</td></tr>`;
}
$("moves").innerHTML = `<table>${rows}</table>`;
$("moves").addEventListener("click", (e) => { const b = e.target.closest(".mv"); if (b) go(+b.dataset.i); });

const bad = GN.filter((n) => n.color === g.me && BAD.includes(n.cls));
$("moments").innerHTML = bad.length ? bad.map((n) => `<li><button data-i="${n.ply}">${badge(n.cls)}
    <span><b>${moveNum(n.n, n.color)} ${esc(n.san)}</b>
    <span class="muted"> · ${CLASS[n.cls].label} · best was ${esc(n.best_san || "?")}</span></span></button></li>`).join("")
  : `<li class="muted">No inaccuracies, mistakes or blunders. Clean game.</li>`;
$("moments").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) go(+b.dataset.i); });

const graph = $("graph");
const W = Math.max(N, 1);
graph.setAttribute("viewBox", `0 0 ${W} 100`);
graph.innerHTML = `<polygon points="0,100 ${GN.map((n, k) => `${k},${(100 - n.w).toFixed(1)}`).join(" ")} ${N},100" fill="#f1f5f9"/>
  <line x1="0" x2="${W}" y1="50" y2="50" stroke="#94a3b8" stroke-width="1" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>
  ${GN.filter((n) => n.color === g.me && ["mistake", "miss", "blunder"].includes(n.cls)).map((n) =>
    `<line x1="${n.ply}" x2="${n.ply}" y1="0" y2="100" stroke="var(--c-${n.cls})" stroke-width="2" vector-effect="non-scaling-stroke" opacity=".85"/>`).join("")}
  <line id="cursor" y1="0" y2="100" stroke="#facc15" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
graph.addEventListener("click", (e) => {
  const r = graph.getBoundingClientRect();
  go(Math.round(((e.clientX - r.left) / r.width) * W));
});

// ---------- board ----------
function sqXY(sq) {
  const f = sq.charCodeAt(0) - 97, r = +sq[1] - 1;
  return flipped ? [7 - f + 0.5, r + 0.5] : [f + 0.5, 7 - r + 0.5];
}
function arrow(uci, color) {
  const [x1, y1] = sqXY(uci.slice(0, 2)), [x2, y2] = sqXY(uci.slice(2, 4));
  const len = Math.hypot(x2 - x1, y2 - y1), k = (len - 0.32) / len, id = "m" + color.slice(1);
  return `<marker id="${id}" viewBox="0 0 10 10" refX="2" refY="5" markerWidth="2.4" markerHeight="2.4" orient="auto"><path d="M0 0L10 5L0 10z" fill="${color}"/></marker>
    <line x1="${x1}" y1="${y1}" x2="${x1 + (x2 - x1) * k}" y2="${y1 + (y2 - y1) * k}" stroke="${color}" stroke-width=".17" stroke-linecap="round" opacity=".85" marker-end="url(#${id})"/>`;
}
function squareAt(x, y) {
  const r = $("board").getBoundingClientRect();
  const col = Math.floor(((x - r.left) / r.width) * 8), row = Math.floor(((y - r.top) / r.height) * 8);
  if (col < 0 || col > 7 || row < 0 || row > 7) return null;
  const f = flipped ? 7 - col : col, rank = flipped ? row : 7 - row;
  return String.fromCharCode(97 + f) + (rank + 1);
}

function renderBoard() {
  const c = new Chess(curFen());
  const grid = c.board(); // grid[0] = rank 8
  const last = lastMove();
  const from = last && last.uci.slice(0, 2), to = last && last.uci.slice(2, 4);
  const targets = selected ? c.moves({ square: selected, verbose: true }).map((m) => m.to) : [];
  let html = "";
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const r = flipped ? row : 7 - row, f = flipped ? 7 - col : col;
      const sq = String.fromCharCode(97 + f) + (r + 1);
      const p = grid[7 - r][f];
      const name = p ? p.color + p.type.toUpperCase() : null;
      let inner = p ? `<img src="assets/pieces/${name}.svg" alt="" draggable="false">` : "";
      if (col === 0) inner += `<span class="coord rank">${r + 1}</span>`;
      if (row === 7) inner += `<span class="coord file">${String.fromCharCode(97 + f)}</span>`;
      if (sq === to && last.cls) inner += badge(last.cls);
      if (targets.includes(sq)) inner += `<span class="${p ? "cap" : "dot"}"></span>`;
      const cls = ["sq", (r + f) % 2 ? "l" : "d", sq === from || sq === to ? "hl" : "", sq === selected ? "sel" : ""].join(" ");
      html += `<div class="${cls}" data-sq="${sq}">${inner}</div>`;
    }
  }
  $("squares").innerHTML = html;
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
  lbl.className = "lbl " + (whiteAhead !== flipped ? "low" : "high");
  lbl.style.color = whiteAhead ? "#0f172a" : "#f1f5f9";
  bar.setAttribute("aria-label", ev.mate ? `Mate in ${Math.abs(ev.mate)} for ${ev.mate > 0 ? "White" : "Black"}`
    : `Evaluation ${(ev.cp ?? 0) >= 0 ? "+" : ""}${((ev.cp ?? 0) / 100).toFixed(1)}`);
}

function evalText(ev) {
  if (!ev) return "";
  if (ev.mate != null) return ev.mate === 0 ? "#" : `${ev.mate > 0 ? "+" : "-"}M${Math.abs(ev.mate)}`;
  const p = (ev.cp ?? 0) / 100;
  return (p >= 0 ? "+" : "") + p.toFixed(2);
}

function playerBar(side) {
  const p = SIDE[side];
  return `<span class="pa ${side[0]}" aria-hidden="true">${esc(p.name[0].toUpperCase())}</span>
    <span class="name">${esc(p.name)}</span>${p.elo ? `<span class="elo num">(${p.elo})</span>` : ""}
    ${side === g.me ? `<span class="you">You</span>` : ""}`;
}

const headline = (cls, num, san, extra = "") =>
  `<div class="headline t-${cls}">${badge(cls)}<span>${num} ${esc(san)} ${CLASS[cls].phrase}${extra}</span></div>`;

function renderCoach() {
  const coach = $("coach"), actions = $("actions");
  let html = "", acts = "";
  if (vbase === null) {
    if (i === 0) {
      html = `<div class="headline">Starting position</div><p>Press <kbd>→</kbd> to go through the game move by move, or move a piece yourself.</p>`;
    } else {
      const m = GN[i - 1];
      // The headline already says "<move> is <class>"; keep only the explanation after it.
      const body = m.cls === "book" ? m.text.replace(/^.*? in the /, "")
        : m.text.startsWith(m.san + " ") ? m.text.replace(/^.*?[.!](\s|$)/, "") : m.text;
      html = headline(m.cls, moveNum(m.n, m.color), m.san) + (body ? `<p>${esc(body)}</p>` : "");
      if (i === N) html += `<p class="muted">Game over · ${esc(g.result)}</p>`;
      if (m.best && m.best !== m.uci && !["best", "book", "forced", "brilliant", "great"].includes(m.cls)) {
        acts = `<button class="btn primary" data-act="best">Show best move</button><button class="btn" data-act="retry">Retry</button>`;
      }
    }
  } else {
    const path = vars.slice(0, vi).map((v, k) => (k === 0 || v.color === "white" ? moveNum(v.n, v.color) + " " : "") + v.san).join(" ");
    if (vi === 0) {
      html = retry ? `<div class="headline">Retry: find a better move than ${esc(retry.san)}</div><p>Move a piece on the board.</p>`
                   : `<div class="headline">Your variation</div><p>Move a piece to continue.</p>`;
    } else {
      const v = vars[vi - 1];
      if (!v.cls) {
        html = `<div class="headline"><span class="spinner" aria-hidden="true"></span><span>${moveNum(v.n, v.color)} ${esc(v.san)}: analyzing…</span></div>`;
      } else {
        const pe = parentEval(vi - 1);
        const bestSan = pe && pe.best ? sanLine(vi > 1 ? vars[vi - 2].fen : GN[vbase].fen, [pe.best])[0] : null;
        const good = ["brilliant", "great", "best", "excellent", "forced"].includes(v.cls);
        html = headline(v.cls, moveNum(v.n, v.color), v.san, retry && vi === 1 && good ? ". Well found!" : "");
        if (v.opening) html += `<p>${esc(v.opening)}</p>`;
        else if (!["best", "great", "brilliant", "forced"].includes(v.cls) && bestSan) html += `<p>Best was <b class="t-best">${esc(bestSan)}</b>.</p>`;
        if (retry && vi === 1 && !good) acts += `<button class="btn primary" data-act="again">Try again</button>`;
      }
      html += `<p class="line">Line: ${esc(path)}</p>`;
    }
    acts += `<button class="btn${acts ? "" : " primary"}" data-act="back">Back to game</button>`;
  }
  if (engine.failed && vbase !== null) html += `<p class="muted">The in-browser engine couldn't start, so moves you try can't be rated.</p>`;
  coach.innerHTML = html;
  actions.innerHTML = acts;

  const ev = curEval();
  $("engine-line").innerHTML = ev && ev.pvSan && ev.pvSan.length
    ? `<span class="ev num">${evalText(ev)}</span><span class="pv">${esc(ev.pvSan.join(" "))}</span>${ev.done ? "" : `<span class="muted">depth ${ev.depth}</span>`}`
    : ev && ev.done ? "" : `<span class="muted">Engine thinking…</span>`;
}

function render() {
  const bottom = flipped ? "black" : "white";
  $("top-player").innerHTML = playerBar(bottom === "white" ? "black" : "white");
  $("bottom-player").innerHTML = playerBar(bottom);
  renderBoard();
  renderEval();
  renderCoach();
  const onMain = vbase === null;
  $("first").disabled = onMain && i === 0;
  $("prev").disabled = onMain && i === 0;
  $("next").disabled = onMain ? i === N : vi === vars.length;
  $("last").disabled = onMain && i === N;
  const at = onMain ? i : vbase;
  document.querySelectorAll(".mv").forEach((b) => b.setAttribute("aria-current", +b.dataset.i === at ? "true" : "false"));
  const cur = document.querySelector('.mv[aria-current="true"]'), box = $("moves");
  if (cur) {
    const top = cur.offsetTop - box.offsetTop;
    if (top < box.scrollTop || top > box.scrollTop + box.clientHeight - 40) box.scrollTop = top - box.clientHeight / 2;
  }
  $("cursor").setAttribute("x1", at); $("cursor").setAttribute("x2", at);
  // A variation move whose rating was interrupted by a faster move: rate it now.
  if (!onMain && vi > 0 && !vars[vi - 1].cls && !vars[vi - 1].pending) rate(vars[vi - 1]);
}

// ---------- actions ----------
function go(k) { vbase = null; vars = []; vi = 0; retry = null; selected = null; i = Math.max(0, Math.min(N, k)); render(); }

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
  if (lineInBook && book[epd(v.fen)]) { v.cls = "book"; v.opening = book[epd(v.fen)]; v.loss = 0; if (vars[vi - 1] === v) render(); return; }
  [v.cls, v.loss] = classifyLive(pe, ce, v.uci, v.color === "white", v.forced, !!(prev && v.capture && prev.slice(2, 4) === v.uci.slice(2, 4)));
  if (vars[vi - 1] === v) render();
}

function play(from, to) {
  const fen = curFen();
  const c = new Chess(fen);
  let mv;
  try { mv = c.move({ from, to, promotion: "q" }); } catch (e) { return false; }
  const uci = mv.from + mv.to + (mv.promotion || "");
  selected = null;
  if (vbase === null && i < N && uci === GN[i].uci) { go(i + 1); return true; } // played the game move
  if (vbase === null) { vbase = i; vars = []; vi = 0; }
  vars = vars.slice(0, vi);
  const v = { uci, san: mv.san, fen: c.fen(), color: mv.color === "w" ? "white" : "black", n: +fen.split(" ")[5],
              forced: new Chess(fen).moves().length === 1, capture: !!mv.captured };
  vars.push(v);
  vi = vars.length;
  render();
  rate(v);
  return true;
}

$("actions").addEventListener("click", (e) => {
  const act = e.target.closest("button")?.dataset.act;
  if (!act) return;
  if (act === "back") return go(i);
  if (act === "best" || act === "retry") {
    const m = GN[i - 1];
    vbase = i - 1; vars = []; vi = 0; selected = null;
    retry = act === "retry" ? { san: m.san } : null;
    if (act === "best") { play(m.best.slice(0, 2), m.best.slice(2, 4)); return; }
    render();
    engine.boot(); // warm up while the user thinks
  }
  if (act === "again") { vars = []; vi = 0; render(); }
});

$("first").onclick = () => go(0);
$("prev").onclick = () => { if (vbase === null) go(i - 1); else if (vi > 0) { vi--; selected = null; render(); } else go(vbase); };
$("next").onclick = () => { if (vbase === null) go(i + 1); else if (vi < vars.length) { vi++; render(); } };
$("last").onclick = () => go(N);
$("flip").onclick = () => { flipped = !flipped; render(); };
document.addEventListener("keydown", (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.target.closest("input, textarea")) return;
  const map = { ArrowLeft: "prev", ArrowRight: "next", Home: "first", End: "last" };
  if (map[e.key]) { e.preventDefault(); $(map[e.key]).click(); }
  else if (e.key === "f") $("flip").click();
  else if (e.key === "Escape" && vbase !== null) go(i);
});

// ---------- pointer: tap-to-move and drag ----------
let drag = null;
const board = $("board");
board.addEventListener("pointerdown", (e) => {
  const sq = squareAt(e.clientX, e.clientY);
  if (!sq) return;
  const c = new Chess(curFen());
  const p = c.get(sq);
  if (selected && selected !== sq && (!p || p.color !== c.turn())) {
    if (play(selected, sq)) return;
  }
  if (p && p.color === c.turn()) {
    selected = sq;
    renderBoard();
    const img = board.querySelector(`[data-sq="${sq}"] img`);
    drag = { from: sq, x: e.clientX, y: e.clientY, img, ghost: null };
    board.setPointerCapture(e.pointerId);
  } else if (selected) {
    selected = null;
    renderBoard();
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
    drag.img.style.opacity = "0.3";
  }
  drag.ghost.style.transform = `translate(${e.clientX - drag.ghost.offsetWidth / 2}px, ${e.clientY - drag.ghost.offsetHeight / 2}px)`;
});
function endDrag(e) {
  if (!drag) return;
  const d = drag;
  drag = null;
  if (d.ghost) {
    d.ghost.remove();
    const to = squareAt(e.clientX, e.clientY);
    if (!(to && to !== d.from && play(d.from, to))) renderBoard();
  }
}
board.addEventListener("pointerup", endDrag);
board.addEventListener("pointercancel", endDrag);

render();
