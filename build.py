"""Fetch my recent Chess.com games, review new ones with Stockfish, and write JSON for the site.

Move classification follows Chess.com's *published* Game Review model (support article
"How are moves classified?"): expected points (0..1 win chance for the mover) are derived from the
engine eval, and the expected points a move loses versus the engine's best decide its band:
Best 0, Excellent <=0.02, Good <=0.05, Inaccuracy <=0.10, Mistake <=0.20, Blunder >0.20.
Book, Forced, Great, Brilliant and Miss use the rules the article describes in words; their exact
conditions here are my own heuristics (Chess.com does not publish them, nor its rating-adjusted
expected-points curve, so a plain eval->win% curve is used for every rating).
assets/game.js mirrors classify() so moves tried on the board are rated the same way.

Only games whose JSON is missing or has an older SCHEMA are analyzed.

Local run (TOOL_DIR defaults to the local tintins-chess-analysis checkout):
    uv run --directory C:/Users/antho/tools/tintins-chess-analysis python C:/Users/antho/tools/chess-site/build.py Anthony_Ven 30
"""
import glob
import io
import json
import math
import os
import sys
import time
from datetime import datetime, timezone

TOOL_DIR = os.environ.get("TOOL_DIR", "C:/Users/antho/tools/tintins-chess-analysis")
sys.path.insert(0, TOOL_DIR)

import chess  # noqa: E402
import chess.engine  # noqa: E402
import chess.pgn  # noqa: E402
import chess.svg  # noqa: E402
from server import config  # noqa: E402
from server.core import chesscom, openings  # noqa: E402

SCHEMA = 3
DEPTH = int(os.environ.get("ANALYSIS_DEPTH", "16"))
K = 0.00368208  # same eval->win% curve as assets/common.js
OUT = os.path.dirname(os.path.abspath(__file__))
GAMES_DIR = os.path.join(OUT, "data", "games")
PIECES_DIR = os.path.join(OUT, "assets", "pieces")
VALUE = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 0}
NAME = {chess.PAWN: "pawn", chess.KNIGHT: "knight", chess.BISHOP: "bishop", chess.ROOK: "rook",
        chess.QUEEN: "queen", chess.KING: "king"}
BANDS = [(0.02, "excellent"), (0.05, "good"), (0.10, "inaccuracy"), (0.20, "mistake")]
BAD = ("inaccuracy", "mistake", "blunder", "miss")

# Time-control tolerance factors (blitz = 1.0 baseline, matching tintins-chess-analysis).
# Faster modes (bullet) allow slightly wider expected-points loss; slower modes (rapid, daily)
# apply tighter thresholds and stricter accuracy scaling because players have more thinking time.
SPEED_FACTORS = {
    "bullet": 1.15,
    "blitz": 1.0,
    "rapid": 0.90,
    "classical": 0.80,
    "daily": 0.75,
    "correspondence": 0.75,
    "unknown": 1.0,
}

# Game accuracy, fitted to Chess.com's own accuracies (public API "accuracies" field) for 65 reviewed
# games / 130 player scores: 5-fold cross-validated mean absolute error 4.6 points (the old plain
# Lichess-curve mean was off by 15.1, Lichess's exact method by 8.0). Chess.com's CAPS2 formula is
# not public; this is a fit, not their code. Per move: expected-points loss L (0..100, flatter
# eval curve than the move-rating one, scaled by time-control factor), score = 85.98*exp(-0.1331*L)
# + 14.02 (book/forced = 100); game = 0.217*mean + 0.783*harmonic mean.
ACC_MODEL = 3
RATING_MODEL = 1
ACC_K, ACC_B, ACC_FLOOR, ACC_T = 0.002138, 0.1331, 14.02, 0.217
ARTICLE = {"inaccuracy": "an inaccuracy", "mistake": "a mistake", "blunder": "a blunder", "miss": "a miss"}


def win_from_cp(cp):
    return 100 / (1 + math.exp(-K * cp))


def material(board, color):
    return sum(VALUE[p.piece_type] * (1 if p.color == color else -1) for p in board.piece_map().values())


def loss_words(n):
    if n >= 8:
        return "the queen"
    if n >= 4:
        return "a rook"
    if n >= 2:
        return "a piece" if n != 2 else "the exchange"
    return "a pawn"


def accuracy_cp(n):
    """Node eval in White centipawns for the accuracy model (mates count as +-1000)."""
    if n.get("mate") is not None:
        if n["mate"] == 0:
            return -1000 if n["fen"].split()[1] == "w" else 1000
        return 1000 if n["mate"] > 0 else -1000
    return max(-1000, min(1000, n.get("cp", 0)))


def speed_factor(speed):
    return SPEED_FACTORS.get((speed or "unknown").lower(), 1.0)


def game_accuracy(nodes, color, speed="blitz"):
    factor = speed_factor(speed)
    scores = []
    for k in range(len(nodes) - 1):
        n = nodes[k]
        if n.get("color") != color:
            continue
        if n.get("cls") in ("book", "forced"):
            scores.append(100.0)
            continue
        pb = 1 / (1 + math.exp(-ACC_K * accuracy_cp(n)))
        pa = 1 / (1 + math.exp(-ACC_K * accuracy_cp(nodes[k + 1])))
        loss = max(0.0, (pb - pa) * (1 if color == "white" else -1)) * 100 / factor
        scores.append(min(100.0, (100 - ACC_FLOOR) * math.exp(-ACC_B * loss) + ACC_FLOOR))
    if not scores:
        return 100.0
    harmonic = len(scores) / sum(1 / max(x, 1.0) for x in scores)
    return round(ACC_T * sum(scores) / len(scores) + (1 - ACC_T) * harmonic, 1)


def game_rating(elo, opp_elo, acc, result, color, plies=None):
    """Estimate a Chess.com-style Game Rating (performance Elo) from accuracy, ratings, and result."""
    if elo and opp_elo:
        base = 0.5 * (elo + opp_elo)
    elif elo or opp_elo:
        base = float(elo or opp_elo)
    else:
        base = 800.0
    expected = 53.0 + 37.0 / (1.0 + math.exp(-(base - 1100.0) / 550.0))
    diff = acc - expected
    if result == "1/2-1/2":
        res_adj = 0.0
    elif (result == "1-0") == (color == "white"):
        res_adj = 40.0
    else:
        res_adj = -40.0
    damp = min(1.0, max(0.35, (plies or 40) / 16.0))
    raw = base + (26.0 * diff + res_adj) * damp
    clamped = max(100.0, min(3200.0, raw))
    return int(round(clamped / 50.0) * 50)


# ---------- engine ----------

def score_fields(board, info):
    """win% for White plus display eval (cp or mate) for a position."""
    if board.is_checkmate():
        return {"w": 0.0 if board.turn == chess.WHITE else 100.0, "mate": 0}
    if board.is_game_over():
        return {"w": 50.0, "cp": 0}
    s = info["score"].white()
    if s.is_mate():
        m = s.mate()
        return {"w": 100.0 if m > 0 else 0.0, "mate": m}
    cp = s.score()
    return {"w": round(win_from_cp(cp), 2), "cp": cp}


def analyse_position(eng, board):
    node = {"fen": board.fen()}
    if board.is_game_over():
        node.update(score_fields(board, None))
        return node
    infos = eng.analyse(board, chess.engine.Limit(depth=DEPTH), multipv=2)
    top = infos[0]
    node.update(score_fields(board, top))
    pv = top.get("pv", [])
    if pv:
        node["best"] = pv[0].uci()
        node["pv"] = san_line(board, [m.uci() for m in pv[:8]])
    if len(infos) > 1 and infos[1].get("pv"):
        node["alt"] = infos[1]["pv"][0].uci()
        node["alt_w"] = score_fields(board, infos[1])["w"]
    return node


def san_line(board, ucis):
    b, out = board.copy(), []
    for u in ucis:
        m = chess.Move.from_uci(u)
        if m not in b.legal_moves:
            break
        out.append(b.san(m))
        b.push(m)
    return out


# ---------- classification (mirrored in assets/game.js) ----------

def mover_e(w, mover_white):
    return (w if mover_white else 100 - w) / 100


def classify(before, after, move, mover_white, prev_cls, in_book, is_recapture, sac, speed="blitz"):
    """before/after = analysed nodes around the move. Returns (classification, loss)."""
    factor = speed_factor(speed)
    e_best = mover_e(before["w"], mover_white)
    e_after = mover_e(after["w"], mover_white)
    loss = max(0.0, e_best - e_after)
    if in_book:
        return "book", loss
    if before.get("forced"):
        return "forced", loss
    if move == before.get("best") or loss < 0.005 * factor:
        cls = "best"
    else:
        cls = next((c for limit, c in BANDS if loss <= limit * factor), "blunder")
    if cls in ("mistake", "blunder") and prev_cls in ("mistake", "blunder", "miss") \
            and e_best >= 0.70 and e_after < 0.60:
        return "miss", loss
    e_alt = mover_e(before["alt_w"], mover_white) if "alt_w" in before else None
    if cls in ("best", "excellent") and sac and e_after >= 0.45 and (e_alt is None or e_alt < 0.85):
        return "brilliant", loss
    if cls == "best" and e_alt is not None and e_best - e_alt >= 0.15 and e_after >= 0.40 \
            and e_best < 0.92 and not is_recapture:
        return "great", loss
    return cls, loss


# ---------- explanations ----------

def move_facts(board, move):
    """Short phrase about what a move does, from the board alone."""
    san = board.san(move)
    if san.endswith("#"):
        return "It's checkmate."
    bits = []
    if board.is_castling(move):
        bits.append("castles the king to safety")
    elif board.is_capture(move):
        victim = board.piece_at(move.to_square) or chess.Piece(chess.PAWN, not board.turn)
        bits.append(f"captures a {NAME[victim.piece_type]}")
    if move.promotion:
        bits.append(f"promotes to a {NAME[move.promotion]}")
    piece = board.piece_at(move.from_square)
    back = 0 if board.turn == chess.WHITE else 7
    if piece and piece.piece_type in (chess.KNIGHT, chess.BISHOP) and chess.square_rank(move.from_square) == back \
            and board.fullmove_number <= 12 and not board.is_capture(move):
        bits.append(f"develops the {NAME[piece.piece_type]}")
    if san.endswith("+"):
        bits.append("gives check")
    return ("It " + " and ".join(bits) + ".") if bits else ""


def line_material_drop(board, ucis, color, plies):
    """Material `color` loses along a line, read once the captures settle (not mid-exchange)."""
    b = board.copy()
    start = material(b, color)
    drop = 0
    for i, u in enumerate(ucis[:max(plies, 1) + 4]):
        m = chess.Move.from_uci(u)
        if m not in b.legal_moves:
            break
        b.push(m)
        drop = start - material(b, color)
        nxt = chess.Move.from_uci(ucis[i + 1]) if i + 1 < len(ucis) else None
        if i + 1 >= plies and (nxt is None or nxt not in b.legal_moves or not b.is_capture(nxt)):
            break
    return drop


def explain(board, move, cls, before, after, opening_name, mover):
    san = board.san(move)
    best_uci = before.get("best")
    best_san = board.san(chess.Move.from_uci(best_uci)) if best_uci else None
    best_facts = move_facts(board, chess.Move.from_uci(best_uci)) if best_uci else ""
    facts = move_facts(board, move)
    if cls == "book":
        return f"{san} is a book move" + (f" in the {opening_name}." if opening_name else ".")
    if cls == "forced":
        return f"{san} was the only legal move."
    if cls == "brilliant":
        return f"{san} is brilliant! It gives up material, but the engine says it is the strongest move here."
    if cls == "great":
        e = mover_e(after["w"], mover == chess.WHITE)
        tail = "keeps your advantage" if e >= 0.6 else "holds the balance" if e >= 0.4 else "keeps you in the game"
        return f"{san} is a great move. It's the only move that {tail}. {facts}".strip()
    if cls == "best":
        return f"{san} is the best move. {facts}".strip()
    if cls in ("excellent", "good"):
        word = "excellent" if cls == "excellent" else "good"
        return f"{san} is {word}, but {best_san} was {'slightly ' if cls == 'excellent' else ''}better. {facts}".strip()

    # inaccuracy / mistake / blunder / miss
    parts = [f"{san} is {ARTICLE[cls]}."]
    b2 = board.copy()
    b2.push(move)
    reply = after.get("best")
    if after.get("mate") is not None and after["mate"] != 0 and (after["mate"] > 0) != (mover == chess.WHITE):
        parts.append(f"It allows a forced mate in {abs(after['mate'])}"
                     + (f", starting with {b2.san(chess.Move.from_uci(reply))}." if reply else "."))
    elif reply:
        drop = line_material_drop(b2, _pv_ucis(b2, after), mover, 1)
        if drop >= 1:
            parts.append(f"It allows {b2.san(chess.Move.from_uci(reply))}, which wins {loss_words(drop)}.")
    if cls == "miss":
        parts.append(f"Your opponent's last move was a mistake, and {best_san} would have punished it.")
    if before.get("mate") is not None and before["mate"] != 0 and (before["mate"] > 0) == (mover == chess.WHITE):
        parts.append(f"You had mate in {abs(before['mate'])} starting with {best_san}.")
    elif best_san:
        parts.append(f"Best was {best_san}" + (", which " + best_facts[3:].replace("'s ", "is ", 1)
                                                if best_facts else ".") )
    return " ".join(parts)


def _pv_ucis(board, node):
    """The stored SAN pv as UCI moves (for material counting along the line)."""
    b, out = board.copy(), []
    for san in node.get("pv", []):
        try:
            m = b.parse_san(san)
        except ValueError:
            break
        out.append(m.uci())
        b.push(m)
    return out


# ---------- game review ----------

def review(g, me, eng, book):
    game = chess.pgn.read_game(io.StringIO(g.pgn))
    board = game.board()
    moves = list(game.mainline_moves())
    nodes = []
    for mv in moves + [None]:
        node = analyse_position(eng, board)
        if board.legal_moves.count() == 1:
            node["forced"] = True
        nodes.append(node)
        if mv is not None:
            board.push(mv)

    board = game.board()
    in_book, prev_cls, opening_name = True, None, None
    for k, mv in enumerate(moves):
        mover = board.turn
        before, after = nodes[k], nodes[k + 1]
        b_after = board.copy()
        b_after.push(mv)
        hit = book.get(b_after.epd())
        in_book = in_book and hit is not None and k < 30
        if hit:
            opening_name = hit[1]
        last = moves[k - 1] if k else None
        is_recapture = bool(last and board.is_capture(mv) and mv.to_square == last.to_square)
        # Sacrifice: material down 2+ after the opponent's best reply (a piece, not a pawn).
        sac = line_material_drop(board, [mv.uci()] + _pv_ucis(b_after, after), mover, 2) >= 2
        cls, loss = classify(before, after, mv.uci(), mover == chess.WHITE, prev_cls, in_book,
                             is_recapture, sac, g.speed)
        before.update({
            "ply": k + 1, "san": board.san(mv), "uci": mv.uci(), "cls": cls, "loss": round(loss, 4),
            "best_san": board.san(chess.Move.from_uci(before["best"])) if before.get("best") else None,
            "text": explain(board, mv, cls, before, after, opening_name, mover),
            "color": "white" if mover == chess.WHITE else "black", "n": board.fullmove_number,
        })
        prev_cls = cls
        board.push(mv)
    for n in nodes:
        n.pop("forced", None)

    w_acc = game_accuracy(nodes, "white", g.speed)
    b_acc = game_accuracy(nodes, "black", g.speed)
    plies = len(moves)
    return {
        "schema": SCHEMA, "acc_model": ACC_MODEL, "rating_model": RATING_MODEL, "id": g.game_id, "url": g.url,
        "date": g.date, "end_time": g.end_time, "speed": g.speed, "opening": opening_name or g.opening,
        "result": g.result, "me": me,
        "white": {"name": g.white, "elo": g.white_elo, "accuracy": w_acc,
                  "game_rating": game_rating(g.white_elo, g.black_elo, w_acc, g.result, "white", plies)},
        "black": {"name": g.black, "elo": g.black_elo, "accuracy": b_acc,
                  "game_rating": game_rating(g.black_elo, g.white_elo, b_acc, g.result, "black", plies)},
        "nodes": nodes,
    }


def write_pieces():
    """Piece SVGs (cburnett set, as shipped with python-chess) for the board renderer."""
    os.makedirs(PIECES_DIR, exist_ok=True)
    for color in (chess.WHITE, chess.BLACK):
        for pt in chess.PIECE_TYPES:
            p = chess.Piece(pt, color)
            path = os.path.join(PIECES_DIR, ("w" if color else "b") + p.symbol().upper() + ".svg")
            if not os.path.exists(path):
                with open(path, "w", encoding="utf-8") as fh:
                    fh.write(chess.svg.piece(p, size=45))


def needs_review(path):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh).get("schema") != SCHEMA
    except (OSError, ValueError):
        return True


def fetch_recent_games(user, count, attempts=3):
    """Fetch recent games from Chess.com with retry/backoff for transient errors."""
    last_err = None
    for attempt in range(1, attempts + 1):
        try:
            games = chesscom.fetch_user_games(user, max=count)
            if games:
                return games
            print(f"attempt {attempt}/{attempts}: Chess.com returned 0 games", flush=True)
        except Exception as exc:
            last_err = exc
            print(f"attempt {attempt}/{attempts}: fetch failed: {exc}", flush=True)
        if attempt < attempts:
            time.sleep(attempt * 3)
    if last_err is not None:
        raise last_err
    return []


def main():
    user, count = sys.argv[1], int(sys.argv[2])
    os.makedirs(GAMES_DIR, exist_ok=True)
    write_pieces()
    book = openings._book()
    # Opening book for the browser (EPD -> name), so moves tried on the board can be rated "Book".
    with open(os.path.join(OUT, "data", "book.json"), "w", encoding="utf-8") as fh:
        json.dump({epd: name for epd, (_eco, name) in sorted(book.items())}, fh, separators=(",", ":"))
    new = 0
    fetched = fetch_recent_games(user, count)
    if fetched and os.environ.get("KEEP_ONLY_LATEST") == "1":
        # Show only the latest `count` games: drop reviews of games that fell out of the window.
        # Guarded on non-empty `fetched` so a transient Chess.com outage never wipes saved games.
        keep = {f"{g.game_id}.json" for g in fetched}
        for path in glob.glob(os.path.join(GAMES_DIR, "*.json")):
            if os.path.basename(path) not in keep:
                os.remove(path)
    todo = [g for g in fetched if needs_review(os.path.join(GAMES_DIR, f"{g.game_id}.json"))]
    if todo:
        with chess.engine.SimpleEngine.popen_uci(config.STOCKFISH_PATH) as eng:
            for g in todo:
                me = "white" if g.white.lower() == user.lower() else "black"
                print(f"analyzing {g.white} vs {g.black} ({g.date})", flush=True)
                try:
                    data = review(g, me, eng, book)
                except Exception as exc:
                    print(f"skipping {g.game_id} ({g.white} vs {g.black}): {exc}", flush=True)
                    continue
                with open(os.path.join(GAMES_DIR, f"{g.game_id}.json"), "w", encoding="utf-8") as fh:
                    json.dump(data, fh, separators=(",", ":"))
                new += 1
    summary = []
    for path in glob.glob(os.path.join(GAMES_DIR, "*.json")):
        with open(path, encoding="utf-8") as fh:
            d = json.load(fh)
        if d.get("schema") != SCHEMA:
            continue  # older than the fetch window; left out rather than shown half-broken
        if d.get("acc_model") != ACC_MODEL or d.get("rating_model") != RATING_MODEL:  # cheap: reuses saved evals
            if d.get("acc_model") != ACC_MODEL:
                for side in ("white", "black"):
                    d[side]["accuracy"] = game_accuracy(d["nodes"], side, d.get("speed", "unknown"))
                d["acc_model"] = ACC_MODEL
            plies = max(len(d["nodes"]) - 1, 1)
            for side, opp in (("white", "black"), ("black", "white")):
                d[side]["game_rating"] = game_rating(
                    d[side].get("elo"), d[opp].get("elo"), d[side]["accuracy"], d["result"], side, plies
                )
            d["rating_model"] = RATING_MODEL
            with open(path, "w", encoding="utf-8") as fh:
                json.dump(d, fh, separators=(",", ":"))
        counts = {}
        for n in d["nodes"]:
            if n.get("color") == d["me"] and n.get("cls"):
                counts[n["cls"]] = counts.get(n["cls"], 0) + 1
        keep = ("id", "url", "date", "end_time", "speed", "opening", "result", "me", "white", "black")
        summary.append({k: d[k] for k in keep} | {"counts": counts, "plies": max(len(d["nodes"]) - 1, 0)})
    summary.sort(key=lambda d: d["end_time"], reverse=True)
    index_path = os.path.join(OUT, "data", "index.json")
    prev_index = {}
    try:
        with open(index_path, encoding="utf-8") as fh:
            prev_index = json.load(fh)
    except (OSError, ValueError):
        pass
    if prev_index.get("user") != user or prev_index.get("games") != summary or "updated_at" not in prev_index:
        updated_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        with open(index_path, "w", encoding="utf-8") as fh:
            json.dump({"user": user, "updated_at": updated_at, "games": summary}, fh, separators=(",", ":"))
    print(f"{new} game(s) analyzed, {len(summary)} total")


if __name__ == "__main__":
    main()
