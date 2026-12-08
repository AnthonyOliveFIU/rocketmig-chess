# Rocketmig's chess games

Rocketmig's latest 30 Chess.com games, reviewed move by move by Stockfish:
https://anthonyolivefiu.github.io/rocketmig-chess/

## How it updates

`.github/workflows/update.yml` runs every hour. It fetches the latest 30 Chess.com games, drops older ones,
analyzes any game it has not seen (both sides, so every move gets a classification), commits the
JSON under `data/`, and redeploys the site. Run it by hand from the Actions tab
("Update games" > "Run workflow").

## Move ratings

Every move is rated with the categories from Chess.com's published Game Review article
(Brilliant, Great, Best, Excellent, Good, Book, Inaccuracy, Mistake, Miss, Blunder, Forced), using
the published expected-points-loss bands scaled by time control (bullet is more forgiving, blitz is
the baseline, rapid/daily are stricter). Chess.com's rating-adjusted curve and accuracy formula
are not public, so `build.py` uses a plain eval-to-win% curve for ratings; some moves may be rated
differently there. Accuracy uses a time-scaled formula fitted to the accuracies Chess.com publishes in its API
for 65 reviewed games (cross-validated mean error 4.6 points; see `game_accuracy` in `build.py`). On the review page you can move pieces: a Stockfish 19 build runs
in the browser (`assets/engine/`, GPL-3, from https://github.com/nmrugg/stockfish.js) to rate them.

## Layout

- `build.py`: fetch + analyze, writes `data/index.json` and `data/games/<id>.json`. Uses
  [tintins-chess-analysis](https://github.com/Chess-analysis-mcp/tintins-chess-analysis) (pinned commit).
- `index.html`, `game.html`, `assets/`: static pages that render the JSON (no build step).
- Piece images: the cburnett set as shipped with python-chess.

## Run locally

    $env:KEEP_ONLY_LATEST = "1"
    uv run --directory C:/Users/antho/tools/tintins-chess-analysis python build.py Rocketmig 30
    python -m http.server 8000
