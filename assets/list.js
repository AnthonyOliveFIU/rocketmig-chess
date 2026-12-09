(async function () {
  const list = document.getElementById("games");
  const refreshBtn = document.getElementById("refresh-games");
  const state = { speed: "all", result: "all", sort: "latest", opening: "", query: "" };
  const speedBox = document.getElementById("speed-filters");
  const resultBox = document.getElementById("result-filters");
  const sortSelect = document.getElementById("sort-select");
  const searchInput = document.getElementById("search");
  const trendSvg = document.getElementById("trend-svg");
  const trendFoot = document.getElementById("trend-foot");
  const openingsBox = document.getElementById("openings-list");
  const openingPill = document.getElementById("opening-filter-pill");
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

  function baseOpening(name) {
    if (!name) return "Unknown";
    const colon = name.indexOf(":");
    const comma = name.indexOf(",");
    let cut = name.length;
    if (colon > 0) cut = Math.min(cut, colon);
    if (comma > 0) cut = Math.min(cut, comma);
    return name.slice(0, cut).trim();
  }

  function renderTrend() {
    const recent = games.slice(0, 20).reverse();
    if (recent.length < 2) {
      trendSvg.innerHTML = `<text x="50%" y="50%" text-anchor="middle" fill="#b0aba3" font-size="12">Need 2+ games for trend</text>`;
      trendFoot.textContent = recent.length ? "1 game reviewed" : "No games yet";
      return;
    }

    const W = 360, H = 86, padX = 8, padY = 10;
    const accs = recent.map((g) => g[g.me].accuracy);
    const rats = recent.map((g) => gameRating(g, g.me));
    const minAcc = Math.max(0, Math.min(...accs) - 6);
    const maxAcc = Math.min(100, Math.max(...accs) + 6);
    const minRat = Math.min(...rats) - 80;
    const maxRat = Math.max(...rats) + 80;

    const xFor = (idx) => padX + (idx / (recent.length - 1)) * (W - padX * 2);
    const yAcc = (v) => padY + (1 - (v - minAcc) / Math.max(1, maxAcc - minAcc)) * (H - padY * 2);
    const yRat = (v) => padY + (1 - (v - minRat) / Math.max(1, maxRat - minRat)) * (H - padY * 2);

    const accPts = recent.map((g, i) => `${xFor(i).toFixed(1)},${yAcc(accs[i]).toFixed(1)}`).join(" ");
    const ratPts = recent.map((g, i) => `${xFor(i).toFixed(1)},${yRat(rats[i]).toFixed(1)}`).join(" ");
    const grid = [0.25, 0.5, 0.75].map((f) => {
      const y = (padY + f * (H - padY * 2)).toFixed(1);
      return `<line x1="${padX}" x2="${W - padX}" y1="${y}" y2="${y}" stroke="rgba(255,255,255,0.06)" stroke-width="1"/>`;
    }).join("");

    const pts = recent.map((g, i) => {
      const x = xFor(i).toFixed(1);
      const ya = yAcc(accs[i]).toFixed(1);
      const yr = yRat(rats[i]).toFixed(1);
      return `<g class="trend-pt" data-idx="${i}">
        <circle cx="${x}" cy="${yr}" r="2.3" fill="#e5b94c" opacity="0.82"/>
        <circle cx="${x}" cy="${ya}" r="2.8" fill="#81b64c"/>
        <rect x="${(xFor(i) - (W / recent.length) / 2).toFixed(1)}" y="0" width="${(W / recent.length).toFixed(1)}" height="${H}" fill="transparent"/>
      </g>`;
    }).join("");

    trendSvg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    trendSvg.innerHTML = `${grid}
      <polyline fill="none" stroke="#e5b94c" stroke-width="1.6" stroke-dasharray="3 2.5" opacity="0.82" points="${ratPts}"/>
      <polyline fill="none" stroke="#81b64c" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="${accPts}"/>
      ${pts}`;

    const latestAcc = accs[accs.length - 1].toFixed(1);
    const latestRat = rats[rats.length - 1];
    const baseLabel = `Last ${recent.length} games · Latest: ${latestAcc}% accuracy · ${latestRat} rating`;
    trendFoot.textContent = baseLabel;

    trendSvg.onmousemove = (e) => {
      const pt = e.target.closest(".trend-pt");
      if (!pt) return;
      const g = recent[+pt.dataset.idx];
      const opp = g.me === "white" ? g.black : g.white;
      trendFoot.textContent = `vs ${opp.name} · ${g[g.me].accuracy.toFixed(1)}% · ${gameRating(g, g.me)} rating · ${fmtShortDate(g.date)}`;
    };
    trendSvg.onmouseleave = () => { trendFoot.textContent = baseLabel; };
  }

  function renderTopOpenings() {
    const map = new Map();
    for (const g of games) {
      const name = baseOpening(g.opening);
      const entry = map.get(name) || { name, count: 0, wins: 0, accSum: 0 };
      entry.count++;
      entry.accSum += g[g.me].accuracy;
      if (outcome(g.result, g.me).key === "win") entry.wins++;
      map.set(name, entry);
    }
    const top = [...map.values()].sort((a, b) => b.count - a.count || b.wins - a.wins).slice(0, 3);
    if (!top.length) {
      openingsBox.innerHTML = `<p class="muted" style="margin:0;font-size:13px">No openings recorded yet.</p>`;
      return;
    }
    openingsBox.innerHTML = top.map((o) => {
      const winPct = Math.round((o.wins / o.count) * 100);
      const avgAcc = (o.accSum / o.count).toFixed(1);
      const active = state.opening === o.name;
      return `<button type="button" class="opening-chip${active ? " active" : ""}" data-opening="${esc(o.name)}">
        <span class="opening-chip-name">${esc(o.name)}</span>
        <span class="opening-chip-meta num">${o.count} game${o.count === 1 ? "" : "s"} · ${winPct}% wins · ${avgAcc}% acc</span>
      </button>`;
    }).join("");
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

  function errorScore(g) {
    const c = g.counts || {};
    return (c.blunder || 0) * 4 + (c.miss || 0) * 3 + (c.mistake || 0) * 2 + (c.inaccuracy || 0);
  }

  function renderGames() {
    const q = state.query.trim().toLowerCase();
    let filtered = games.filter((g) => {
      if (state.speed !== "all" && (g.speed || "rapid").toLowerCase() !== state.speed) return false;
      if (state.result !== "all" && outcome(g.result, g.me).key !== state.result) return false;
      if (state.opening && baseOpening(g.opening) !== state.opening) return false;
      if (q) {
        const opp = g.me === "white" ? g.black : g.white;
        const hay = `${opp.name} ${g.opening || ""} ${g.speed || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (state.sort === "rating") {
      filtered = [...filtered].sort((a, b) => gameRating(b, b.me) - gameRating(a, a.me));
    } else if (state.sort === "accuracy") {
      filtered = [...filtered].sort((a, b) => b[b.me].accuracy - a[a.me].accuracy);
    } else if (state.sort === "errors") {
      filtered = [...filtered].sort((a, b) => errorScore(b) - errorScore(a));
    }

    document.getElementById("list-heading").textContent =
      filtered.length === games.length ? `Recent games (${games.length})` : `Showing ${filtered.length} of ${games.length} games`;

    if (state.opening) {
      openingPill.hidden = false;
      openingPill.innerHTML = `Opening: ${esc(state.opening)} <button type="button" id="clear-opening" aria-label="Clear opening filter">×</button>`;
      document.getElementById("clear-opening").onclick = () => {
        state.opening = "";
        renderTopOpenings();
        renderGames();
      };
    } else {
      openingPill.hidden = true;
    }

    if (!filtered.length) {
      list.innerHTML = `<li class="empty muted">No games match your filter. <button class="link-btn" type="button" id="reset-filters">Reset filters</button></li>`;
      const rst = document.getElementById("reset-filters");
      if (rst) rst.onclick = () => {
        state.speed = "all"; state.result = "all"; state.opening = ""; state.query = "";
        searchInput.value = "";
        renderTopOpenings(); renderFilters(); renderGames();
      };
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

    const insightsGrid = document.getElementById("insights-grid");
    if (!games.length) {
      if (insightsGrid) insightsGrid.hidden = true;
      document.querySelector(".list-toolbar").hidden = true;
      list.innerHTML = `<li class="empty muted">No games yet. Play a game on Chess.com and it will appear here after the next sync.</li>`;
      return;
    }

    if (insightsGrid) insightsGrid.hidden = false;
    renderTrend();
    renderTopOpenings();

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
      openingsBox.addEventListener("click", (e) => {
        const b = e.target.closest("[data-opening]");
        if (!b) return;
        state.opening = state.opening === b.dataset.opening ? "" : b.dataset.opening;
        renderTopOpenings();
        renderGames();
      });
      sortSelect.addEventListener("change", () => {
        state.sort = sortSelect.value;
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
