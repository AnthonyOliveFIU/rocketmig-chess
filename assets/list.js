(async function () {
  const list = document.getElementById("games");
  let data;
  try {
    const res = await fetch("data/index.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(res.status);
    data = await res.json();
  } catch (e) {
    document.getElementById("who").textContent = "Couldn't load games";
    list.innerHTML = `<li class="empty muted">The game data failed to load. <a href="">Try again</a>.</li>`;
    return;
  }

  const games = data.games;
  document.getElementById("who").textContent = data.user;
  document.title = `${data.user}'s chess games`;
  document.getElementById("avatar").textContent = data.user[0].toUpperCase();
  const latest = games[0];
  const myElo = latest ? latest[latest.me].elo : null;
  document.getElementById("sub").textContent =
    `Chess.com${myElo ? " · rated " + myElo : ""} · ${games.length} game${games.length === 1 ? "" : "s"} reviewed`;
  if (latest) document.getElementById("updated").textContent = "Latest game: " + fmtDate(latest.date);

  const tally = { win: 0, loss: 0, draw: 0 };
  let accSum = 0;
  for (const g of games) {
    tally[outcome(g.result, g.me).key]++;
    accSum += g[g.me].accuracy;
  }
  const stat = (v, l) => `<div class="stat"><b class="num">${v}</b><span>${l}</span></div>`;
  document.getElementById("stats").innerHTML =
    stat(`${tally.win}/${tally.loss}/${tally.draw}`, "Win / Loss / Draw") +
    stat(games.length ? (accSum / games.length).toFixed(1) + "%" : "–", "Avg. accuracy");

  if (!games.length) {
    list.innerHTML = `<li class="empty muted">No games yet. Play a game on Chess.com and it shows up here within the hour.</li>`;
    return;
  }

  list.innerHTML = games.map((g) => {
    const o = outcome(g.result, g.me);
    const opp = g.me === "white" ? g.black : g.white;
    const c = g.counts || {};
    const errs = BAD
      .map((k) => `<span>${badge(k)}<span class="num">${c[k] || 0}</span></span>`).join("");
    return `<li><a class="game-row" href="game.html?id=${encodeURIComponent(g.id)}">
      <span class="result ${o.key}" role="img" aria-label="${o.label}">${o.short}</span>
      <span><span class="opp">vs ${esc(opp.name)}${opp.elo ? ` <span class="muted">(${opp.elo})</span>` : ""}</span>
        <span class="meta" style="display:block">${cap(g.speed)} · played ${cap(g.me)} · ${esc(g.opening || "Unknown opening")} · ${fmtDate(g.date)}</span></span>
      <span class="errs" aria-label="Your inaccuracies, mistakes and blunders">${errs}</span>
      <span class="acc"><b class="num">${g[g.me].accuracy.toFixed(1)}</b><span>accuracy</span></span>
    </a></li>`;
  }).join("");
})();
