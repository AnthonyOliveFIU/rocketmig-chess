(async function () {
  const list = document.getElementById("games");
  const refreshBtn = document.getElementById("refresh-games");
  const state = { speed: "all", result: "all", query: "" };
  const speedBox = document.getElementById("speed-filters");
  const resultBox = document.getElementById("result-filters");
  const searchInput = document.getElementById("search");
  let games = [];
  let listenersBound = false;

  async function fetchIndex(bustCache = false) {
    const url = bustCache ? `data/index.json?t=${Date.now()}` : "data/index.json";
    const res = await fetch(url, { cache: bustCache ? "no-store" : "no-cache" });
    if (!res.ok) throw new Error(res.status);
    return res.json();
  }

  function formatSyncLabel(latest, updatedAt) {
    const parts = [];
    if (latest) parts.push("Latest game " + fmtDate(latest.date));
    if (updatedAt) {
      const dt = new Date(updatedAt);
      if (!Number.isNaN(dt.getTime())) {
        parts.push("Synced " + dt.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }));
      }
    }
    return parts.join(" · ");
  }

  function renderFilters() {
    const speeds = ["all", ...new Set(games.map((g) => (g.speed || "rapid").toLowerCase()))];
    if (!speeds.includes(state.speed)) state.speed = "all";
    speedBox.innerHTML = speeds.map((s) =>
      `<button class="chip${state.speed === s ? " active" : ""}" type="button" data-speed="${esc(s)}">${s === "all" ? "All speeds" : cap(s)}</button>`
    ).join("");
    const resOpts = [["all", "All"], ["win", "Wins"], ["loss", "Losses"], ["draw", "Draws"]];
    resultBox.innerHTML = resOpts.map(([k, lbl]) =>
      `<button class="chip${state.result === k ? " active" : ""}" type="button" data-res="${k}">${lbl}</button>`
    ).join("");
  }

  function renderGames() {
    const q = state.query.trim().toLowerCase();
    const filtered = games.filter((g) => {
      if (state.speed !== "all" && (g.speed || "rapid").toLowerCase() !== state.speed) return false;
      if (state.result !== "all" && outcome(g.result, g.me).key !== state.result) return false;
      if (q) {
        const opp = g.me === "white" ? g.black : g.white;
        const hay = `${opp.name} ${g.opening || ""} ${g.speed || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    document.getElementById("list-heading").textContent =
      filtered.length === games.length ? `Recent games (${games.length})` : `Showing ${filtered.length} of ${games.length} games`;

    if (!filtered.length) {
      list.innerHTML = `<li class="empty muted">No games match your filter. <button class="link-btn" type="button" id="reset-filters">Reset filters</button></li>`;
      const rst = document.getElementById("reset-filters");
      if (rst) rst.onclick = () => { state.speed = "all"; state.result = "all"; state.query = ""; searchInput.value = ""; renderFilters(); renderGames(); };
      return;
    }

    list.innerHTML = filtered.map((g) => {
      const o = outcome(g.result, g.me);
      const opp = g.me === "white" ? g.black : g.white;
      const my = g[g.me];
      const perf = gameRating(g, g.me);
      const c = g.counts || {};
      const highlights = ["brilliant", "great"].filter((k) => (c[k] || 0) > 0);
      const errs = [...highlights, ...BAD]
        .map((k) => `<span class="err-pill">${badge(k)}<span class="num">${c[k] || 0}</span></span>`).join("");
      const movesCount = g.plies ? Math.ceil(g.plies / 2) : null;
      return `<li><a class="game-row" href="game.html?id=${encodeURIComponent(g.id)}">
        <span class="result ${o.key}" role="img" aria-label="${o.label}">${o.short}</span>
        <span class="game-main">
          <span class="opp-line">
            <span class="color-dot ${g.me}" title="Played as ${cap(g.me)}" aria-label="Played as ${cap(g.me)}"></span>
            <span class="opp">vs ${esc(opp.name)}</span>${opp.elo ? `<span class="opp-elo num">(${opp.elo})</span>` : ""}
            ${speedBadge(g.speed)}
          </span>
          <span class="meta">${esc(g.opening || "Unknown opening")}${movesCount ? ` · ${movesCount} moves` : ""} · ${fmtDate(g.date)}</span>
        </span>
        <span class="errs" aria-label="Move highlights and errors">${errs}</span>
        <span class="row-scores">
          <span class="perf-pill" title="Estimated Game Rating (played-at Elo)">
            <span class="perf-lbl">Played</span>
            <b class="num">${perf}</b>
          </span>
          <span class="acc">
            <b class="num">${my.accuracy.toFixed(1)}%</b>
            <span>accuracy</span>
          </span>
        </span>
        <svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6"/></svg>
      </a></li>`;
    }).join("");
  }

  async function load(bustCache = false) {
    let data;
    try {
      data = await fetchIndex(bustCache);
    } catch (e) {
      document.getElementById("who").textContent = "Couldn't load games";
      list.innerHTML = `<li class="empty muted">The game data failed to load. <a href="">Try again</a>.</li>`;
      return;
    }

    games = data.games || [];
    const user = data.user || "Player";
    document.getElementById("who").textContent = user;
    document.title = `${user} · Game Review`;
    document.getElementById("avatar").textContent = user[0].toUpperCase();
    document.getElementById("profile-link").href = `https://www.chess.com/member/${encodeURIComponent(user)}`;

    const latest = games[0];
    const myElo = latest ? latest[latest.me].elo : null;
    const chip = document.getElementById("current-elo");
    if (myElo) {
      chip.textContent = `${myElo} ${cap(latest.speed)}`;
      chip.hidden = false;
    } else {
      chip.hidden = true;
    }
    document.getElementById("sub").textContent =
      `Chess.com profile · ${games.length} game${games.length === 1 ? "" : "s"} reviewed`;
    document.getElementById("updated").textContent = formatSyncLabel(latest, data.updated_at);

    const tally = { win: 0, loss: 0, draw: 0 };
    let accSum = 0;
    let perfSum = 0;
    for (const g of games) {
      tally[outcome(g.result, g.me).key]++;
      accSum += g[g.me].accuracy;
      perfSum += gameRating(g, g.me);
    }
    const total = games.length || 1;
    const wPct = ((tally.win / total) * 100).toFixed(1);
    const dPct = ((tally.draw / total) * 100).toFixed(1);
    const lPct = ((tally.loss / total) * 100).toFixed(1);
    const avgAcc = games.length ? (accSum / games.length).toFixed(1) + "%" : "–";
    const avgPerf = games.length ? Math.round(perfSum / games.length) : "–";

    document.getElementById("stats").innerHTML = `
      <div class="metric metric-rating">
        <span class="metric-lbl">Avg. Game Rating</span>
        <b class="metric-val num">${avgPerf}</b>
      </div>
      <div class="metric">
        <span class="metric-lbl">Avg. Accuracy</span>
        <b class="metric-val num">${avgAcc}</b>
      </div>
      <div class="metric metric-wdl">
        <span class="metric-lbl">Win / Draw / Loss</span>
        <b class="metric-val num">${tally.win} / ${tally.draw} / ${tally.loss}</b>
        <div class="wdl-bar" aria-hidden="true">
          <span class="wdl-w" style="width:${wPct}%"></span>
          <span class="wdl-d" style="width:${dPct}%"></span>
          <span class="wdl-l" style="width:${lPct}%"></span>
        </div>
      </div>`;

    if (!games.length) {
      document.querySelector(".list-toolbar").hidden = true;
      list.innerHTML = `<li class="empty muted">No games yet. Play a game on Chess.com and it will appear here after the next sync.</li>`;
      return;
    }

    document.querySelector(".list-toolbar").hidden = false;
    if (!listenersBound) {
      listenersBound = true;
      speedBox.addEventListener("click", (e) => {
        const b = e.target.closest("[data-speed]");
        if (!b) return;
        state.speed = b.dataset.speed;
        renderFilters();
        renderGames();
      });
      resultBox.addEventListener("click", (e) => {
        const b = e.target.closest("[data-res]");
        if (!b) return;
        state.result = b.dataset.res;
        renderFilters();
        renderGames();
      });
      searchInput.addEventListener("input", () => {
        state.query = searchInput.value;
        renderGames();
      });
    }

    renderFilters();
    renderGames();
  }

  if (refreshBtn) {
    refreshBtn.addEventListener("click", async () => {
      if (refreshBtn.disabled) return;
      refreshBtn.disabled = true;
      refreshBtn.classList.add("is-spinning");
      try {
        await load(true);
      } finally {
        refreshBtn.disabled = false;
        refreshBtn.classList.remove("is-spinning");
      }
    });
  }

  await load(false);
})();
