// Shared helpers for the list and review pages.
const ICON = {
  star: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.3l-5.9 3.3 1.3-6.6L2.5 9.4l6.6-.8z"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  thumb: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M2 10h4v11H2zM8 21V10l5-8c1.7 0 2.6 1.3 2.2 2.9L14.4 9H20a2 2 0 0 1 2 2.3l-1.4 8A2 2 0 0 1 18.6 21z"/></svg>',
  book: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v16H6.5a1.5 1.5 0 0 0 0 3H20v1H6.5A2.5 2.5 0 0 1 4 19.5z"/></svg>',
  cross: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h13M13 6l6 6-6 6"/></svg>',
};

// Classification names follow the published Game Review categories; colors and icons are our own.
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

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}

// "W" / "L" / "D" from my perspective.
function outcome(result, me) {
  if (result === "1/2-1/2") return { key: "draw", short: "D", label: "Draw" };
  const won = (result === "1-0") === (me === "white");
  return won ? { key: "win", short: "W", label: "Win" } : { key: "loss", short: "L", label: "Loss" };
}

// Same eval -> win% curve as build.py (K = 0.00368208).
function winFromCp(cp) { return 100 / (1 + Math.exp(-0.00368208 * cp)); }

function cap(s) { return s ? s[0].toUpperCase() + s.slice(1) : ""; }

function fmtDate(d) {
  if (!d) return "";
  const [y, m, day] = d.split(".").map(Number);
  return new Date(y, m - 1, day).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
