// Shared helpers, Game Rating model, icons, and Web Audio sound engine.
const ICON = {
  star: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6L2.5 9.4l6.6-.8z"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  thumb: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2 10h4v11H2zM8 21V10l5-8c1.7 0 2.6 1.3 2.2 2.9L14.4 9H20a2 2 0 0 1 2 2.3l-1.4 8A2 2 0 0 1 18.6 21z"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v16H6.5a1.5 1.5 0 0 0 0 3H20v1H6.5A2.5 2.5 0 0 1 4 19.5z"/></svg>',
  cross: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h13M13 6l6 6-6 6"/></svg>',
};

const SPEED_ICON = {
  rapid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2h6"/></svg>',
  blitz: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z"/></svg>',
  bullet: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5 19l4.5-1.5 9-9a3.2 3.2 0 0 0-4.5-4.5l-9 9L5 19zM3 21l2-2"/></svg>',
  daily: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
};

const CLASS = {
  brilliant: { label: "Brilliant", phrase: "is brilliant", glyph: "!!" },
  great: { label: "Great", phrase: "is a great move", glyph: "!" },
  best: { label: "Best", phrase: "is best", glyph: ICON.star },
  excellent: { label: "Excellent", phrase: "is excellent", glyph: ICON.thumb },
  good: { label: "Good", phrase: "is good", glyph: ICON.check },
  book: { label: "Book", phrase: "is a book move", glyph: ICON.book },
  inaccuracy: { label: "Inaccuracy", phrase: "is an inaccuracy", glyph: "?!" },
  mistake: { label: "Mistake", phrase: "is a mistake", glyph: "?" },
  miss: { label: "Miss", phrase: "is a miss", glyph: ICON.cross },
  blunder: { label: "Blunder", phrase: "is a blunder", glyph: "??" },
  forced: { label: "Forced", phrase: "is forced", glyph: ICON.arrow },
};
const CLASS_ORDER = ["brilliant", "great", "best", "excellent", "good", "book", "inaccuracy", "mistake", "miss", "blunder"];
const BAD = ["inaccuracy", "mistake", "miss", "blunder"];

function badge(cls) {
  const c = CLASS[cls];
  return c ? `<span class="badge ${cls}" title="${c.label}" role="img" aria-label="${c.label}">${c.glyph}</span>` : "";
}

function classPill(cls) {
  const c = CLASS[cls];
  return c ? `<span class="cls-pill ${cls}">${badge(cls)}<span>${esc(c.label)}</span></span>` : "";
}

function speedBadge(speed) {
  const s = (speed || "rapid").toLowerCase();
  const ico = SPEED_ICON[s] || SPEED_ICON.rapid;
  return `<span class="speed-tag ${esc(s)}" title="${cap(s)}">${ico}<span>${cap(s)}</span></span>`;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}

function outcome(result, me) {
  if (result === "1/2-1/2") return { key: "draw", short: "½", label: "Draw" };
  const won = (result === "1-0") === (me === "white");
  return won ? { key: "win", short: "W", label: "Win" } : { key: "loss", short: "L", label: "Loss" };
}

function winFromCp(cp) { return 100 / (1 + Math.exp(-0.00368208 * cp)); }
const SPEED_FACTOR = { bullet: 1.15, blitz: 1.0, rapid: 0.9, classical: 0.8, daily: 0.75, correspondence: 0.75, unknown: 1.0 };
function cap(s) { return s ? s[0].toUpperCase() + s.slice(1) : ""; }

function fmtDate(d) {
  if (!d) return "";
  const [y, m, day] = d.split(".").map(Number);
  return new Date(y, m - 1, day).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function fmtShortDate(d) {
  if (!d) return "";
  const [y, m, day] = d.split(".").map(Number);
  return new Date(y, m - 1, day).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

// Mirrors build.py's game_rating() so older cached JSONs also display estimated Game Rating.
function gameRating(g, side) {
  const p = g[side];
  if (p && typeof p.game_rating === "number") return p.game_rating;
  const opp = g[side === "white" ? "black" : "white"];
  const elo = p && p.elo ? p.elo : 0;
  const oppElo = opp && opp.elo ? opp.elo : 0;
  const base = elo && oppElo ? 0.5 * (elo + oppElo) : (elo || oppElo || 800);
  const expected = 53 + 37 / (1 + Math.exp(-(base - 1100) / 550));
  const diff = (p ? p.accuracy : 70) - expected;
  let resAdj = 0;
  if (g.result !== "1/2-1/2") resAdj = ((g.result === "1-0") === (side === "white")) ? 40 : -40;
  const plies = g.plies || (g.nodes ? Math.max(g.nodes.length - 1, 1) : 40);
  const damp = Math.min(1, Math.max(0.35, plies / 16));
  const raw = base + (26 * diff + resAdj) * damp;
  const clamped = Math.max(100, Math.min(3200, raw));
  return Math.round(clamped / 50) * 50;
}

// Synthesized crisp board sounds via Web Audio API (zero external audio files).
const SoundFX = {
  ctx: null,
  enabled: (() => { try { return localStorage.getItem("chess_sound") !== "off"; } catch { return true; } })(),
  setEnabled(on) {
    this.enabled = !!on;
    try { localStorage.setItem("chess_sound", this.enabled ? "on" : "off"); } catch {}
  },
  ensure() {
    if (!this.enabled) return null;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!this.ctx) this.ctx = new AC();
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
    return this.ctx;
  },
  thock(ctx, when, freqStart, freqEnd, gainVal, noiseFreq, noiseGain) {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freqStart, when);
    osc.frequency.exponentialRampToValueAtTime(freqEnd, when + 0.045);
    g.gain.setValueAtTime(gainVal, when);
    g.gain.exponentialRampToValueAtTime(0.001, when + 0.065);
    osc.connect(g).connect(ctx.destination);
    osc.start(when);
    osc.stop(when + 0.07);

    const len = Math.floor(ctx.sampleRate * 0.025);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let k = 0; k < len; k++) ch[k] = (Math.random() * 2 - 1) * Math.exp(-k / (len * 0.35));
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = noiseFreq;
    bp.Q.value = 1.6;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(noiseGain, when);
    ng.gain.exponentialRampToValueAtTime(0.001, when + 0.025);
    src.connect(bp).connect(ng).connect(ctx.destination);
    src.start(when);
  },
  play(kind) {
    const ctx = this.ensure();
    if (!ctx) return;
    const t = ctx.currentTime;
    if (kind === "castle") {
      this.thock(ctx, t, 175, 72, 0.22, 900, 0.16);
      this.thock(ctx, t + 0.068, 160, 68, 0.19, 850, 0.14);
    } else if (kind === "capture") {
      this.thock(ctx, t, 220, 65, 0.28, 1500, 0.28);
    } else if (kind === "check") {
      this.thock(ctx, t, 185, 75, 0.22, 1050, 0.18);
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(920, t);
      osc.frequency.exponentialRampToValueAtTime(680, t + 0.11);
      g.gain.setValueAtTime(0.11, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
      osc.connect(g).connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 0.14);
    } else if (kind === "promote") {
      [523.25, 659.25, 783.99].forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.value = f;
        const st = t + idx * 0.045;
        g.gain.setValueAtTime(0.12, st);
        g.gain.exponentialRampToValueAtTime(0.001, st + 0.14);
        osc.connect(g).connect(ctx.destination);
        osc.start(st);
        osc.stop(st + 0.15);
      });
    } else {
      this.thock(ctx, t, 170, 70, 0.22, 850, 0.16);
    }
  },
};
