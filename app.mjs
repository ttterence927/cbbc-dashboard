import { dayKey, holdingHours, rollingMetrics, summarize, tradeExposure, tradeReturn } from "./stats.mjs?v=e4c46053bd9116db373d4db21248e4aa489fa8a4";
import { combineHistory, hasCoverage } from "./history.mjs?v=e4c46053bd9116db373d4db21248e4aa489fa8a4";

const $ = id => document.getElementById(id);
const pct = value => value == null ? "--" : `${value > 0 ? "+" : ""}${(value * 100).toFixed(2)}%`;
const pctPlain = value => value == null ? "--" : `${(value * 100).toFixed(1)}%`;
const ratio = value => value == null || !Number.isFinite(value) ? "--" : value.toFixed(2);
const hoursText = value => value == null || !Number.isFinite(value) ? "--" : `${value.toFixed(1)}h`;
const price = value => value == null ? "--" : value.toLocaleString("en-HK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const date = value => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Hong_Kong", day: "2-digit", month: "short" }).format(new Date(value));
const datetime = value => value ? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Hong_Kong", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value)) : "--";
const escape = value => String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const tone = value => value > 0 ? "positive" : value < 0 ? "negative" : "";
let ledger = null;
let backtest = null;
let days = 90;
let tier = "base";
let visibleTrades = [];

function metric(id, value, numeric) {
  $(id).textContent = value;
  $(id).className = tone(numeric);
}

function selectDays(nextDays) {
  days = Number(nextDays);
  document.querySelectorAll("[data-days]").forEach(item => {
    item.setAttribute("aria-pressed", String(Number(item.dataset.days) === days));
  });
  render();
}

function renderRolling(history) {
  const rolling = rollingMetrics(history, tier);
  const cards = [7, 14, 30, 90].map(w => {
    const m = rolling[`d${w}`];
    const active = w === days;
    const hasTrades = m.closedCount > 0;
    return `<button type="button" class="rolling-card${active ? " active" : ""}" data-rolling-days="${w}" aria-pressed="${active}">
      <div class="rolling-card-head"><strong>${w} days</strong><span>${m.closedCount} ${m.closedCount === 1 ? "trade" : "trades"}</span></div>
      <div class="rolling-card-metrics">
        <div><span>Return</span><strong class="${hasTrades ? tone(m.pnl) : ""}">${hasTrades ? pct(m.pnl) : "--"}</strong></div>
        <div><span>Win rate</span><strong>${m.winRate == null ? "--" : `${(m.winRate * 100).toFixed(1)}%`}</strong></div>
        <div><span>Sharpe</span><strong class="${m.sharpe != null ? tone(m.sharpe) : ""}">${ratio(m.sharpe)}</strong></div>
        <div><span>Max DD</span><strong class="${hasTrades ? tone(m.drawdown) : ""}">${hasTrades ? pct(m.drawdown) : "--"}</strong></div>
      </div>
    </button>`;
  }).join("");
  $("rolling-grid").innerHTML = cards;
  $("rolling-grid").querySelectorAll("[data-rolling-days]").forEach(btn => {
    btn.addEventListener("click", () => selectDays(btn.dataset.rollingDays));
  });
}

function renderEquity(stats) {
  const width = Math.max(260, $("equity-chart").clientWidth), height = 228;
  const left = 51, right = 12, top = 14, bottom = 31;
  const values = [0, ...stats.series.map(d => d.cumulative * 100)];
  let low = Math.min(...values), high = Math.max(...values);
  const padding = Math.max((high - low) * .2, .15);
  low -= padding;
  high += padding;
  const x = i => left + i / (days - 1) * (width - left - right);
  const y = value => top + (high - value) / (high - low) * (height - top - bottom);
  const segments = [];
  let segment = [];
  stats.series.forEach((point, i) => {
    if (point.covered) segment.push({ x: x(i), y: y(point.cumulative * 100) });
    else if (segment.length) { segments.push(segment); segment = []; }
  });
  if (segment.length) segments.push(segment);
  const step = (width - left - right) / (days - 1);
  const gaps = stats.series.map((point, i) => point.covered ? "" : `<rect x="${Math.max(left, x(i) - step / 2)}" y="${top}" width="${Math.min(step, width - right - Math.max(left, x(i) - step / 2))}" height="${height - top - bottom}" fill="url(#equity-gap)"><title>${point.date}: no coverage; not a zero-return day</title></rect>`).join("");
  const curves = segments.map(points => points.length === 1
    ? `<circle cx="${points[0].x}" cy="${points[0].y}" r="3" fill="#326447"/>`
    : `<polyline points="${points.map(p => `${p.x},${p.y}`).join(" ")}" fill="none" stroke="#326447" stroke-width="2.4" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`).join("");
  const grid = Array.from({ length: 5 }, (_, i) => {
    const value = low + (high - low) * i / 4;
    return `<line class="chart-grid" x1="${left}" x2="${width - right}" y1="${y(value)}" y2="${y(value)}"/><text class="chart-label" x="${left - 10}" y="${y(value) + 3}" text-anchor="end">${value.toFixed(2)}%</text>`;
  }).join("");
  const ticks = [...new Set([0, Math.round((days - 1) / 3), Math.round((days - 1) * 2 / 3), days - 1])];
  const labels = ticks.map(i => `<text class="chart-label" x="${x(i)}" y="${height - 7}" text-anchor="${i === 0 ? "start" : i === days - 1 ? "end" : "middle"}">${date(`${stats.series[i].date}T12:00:00+08:00`)}</text>`).join("");
  const title = stats.closed.length ? `Available closed-trade return ${pct(stats.pnl)} within ${days} days; gaps are not simulated` : "No closed trades in this period";
  $("equity-chart").innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(title)}" preserveAspectRatio="none"><title>${escape(title)}</title><defs><pattern id="equity-gap" width="6" height="6" patternUnits="userSpaceOnUse"><path d="M0 6L6 0" stroke="#d7ccae" stroke-width="1"/></pattern></defs>${gaps}${grid}<line class="chart-zero" x1="${left}" x2="${width - right}" y1="${y(0)}" y2="${y(0)}"/>${stats.closed.length ? curves : ""}${labels}</svg>${stats.closed.length ? "" : '<div class="chart-message"><strong>No closed trades in this view.</strong><span>Try another period or include the historical backtest.</span></div>'}`;
}

function renderDrawdown(stats) {
  const width = Math.max(260, $("drawdown-chart").clientWidth), height = 104;
  const left = 51, right = 12, top = 10, bottom = 24;
  const minDd = Math.min(0, ...stats.series.map(d => d.drawdown * 100));
  const low = Math.min(minDd * 1.15, -0.5);
  const high = 0;
  const x = i => left + i / (days - 1) * (width - left - right);
  const y = value => top + (high - value) / (high - low) * (height - top - bottom);
  const step = (width - left - right) / (days - 1);
  const gaps = stats.series.map((point, i) => point.covered ? "" : `<rect x="${Math.max(left, x(i) - step / 2)}" y="${top}" width="${Math.min(step, width - right - Math.max(left, x(i) - step / 2))}" height="${height - top - bottom}" fill="url(#dd-gap)"><title>${point.date}: no coverage</title></rect>`).join("");
  const segments = [];
  let segment = [];
  stats.series.forEach((point, i) => {
    if (point.covered) segment.push({ x: x(i), y: y(point.drawdown * 100) });
    else if (segment.length) { segments.push(segment); segment = []; }
  });
  if (segment.length) segments.push(segment);
  const areas = segments.map(points => {
    if (points.length === 1) return `<circle cx="${points[0].x}" cy="${points[0].y}" r="2.5" fill="#a8493e"/>`;
    const baseline = y(0);
    const poly = `${points[0].x},${baseline} ${points.map(p => `${p.x},${p.y}`).join(" ")} ${points.at(-1).x},${baseline}`;
    return `<polygon points="${poly}" fill="#a8493e1f"/><polyline points="${points.map(p => `${p.x},${p.y}`).join(" ")}" fill="none" stroke="#a8493e" stroke-width="1.8" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
  }).join("");
  const gridVals = [0, low / 2, low];
  const grid = gridVals.map(value => `<line class="chart-grid" x1="${left}" x2="${width - right}" y1="${y(value)}" y2="${y(value)}"/><text class="chart-label" x="${left - 10}" y="${y(value) + 3}" text-anchor="end">${value.toFixed(1)}%</text>`).join("");
  const ticks = [...new Set([0, Math.round((days - 1) / 3), Math.round((days - 1) * 2 / 3), days - 1])];
  const labels = ticks.map(i => `<text class="chart-label" x="${x(i)}" y="${height - 5}" text-anchor="${i === 0 ? "start" : i === days - 1 ? "end" : "middle"}">${date(`${stats.series[i].date}T12:00:00+08:00`)}</text>`).join("");
  $("drawdown-chart").innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Exit drawdown chart; max drawdown ${pct(stats.drawdown)}" preserveAspectRatio="none"><defs><pattern id="dd-gap" width="6" height="6" patternUnits="userSpaceOnUse"><path d="M0 6L6 0" stroke="#d7ccae" stroke-width="1"/></pattern></defs>${gaps}${grid}<line class="chart-zero" x1="${left}" x2="${width - right}" y1="${y(0)}" y2="${y(0)}"/>${stats.closed.length ? areas : ""}${labels}</svg>`;
}

function renderDaily(stats) {
  const width = Math.max(260, $("daily-chart").clientWidth), height = 115, left = 10, right = 10, baseline = 49;
  const scale = 35 / Math.max(.001, ...stats.series.map(d => Math.abs(d.value)));
  const step = (width - left - right) / days;
  const bars = stats.series.map((point, i) => {
    if (!point.covered) return `<rect x="${left + i * step + step * .14}" y="14" width="${step * .72}" height="68" fill="url(#daily-gap)"><title>${point.date}: no coverage; not a zero-return day</title></rect>`;
    const barHeight = point.value ? Math.max(2, Math.abs(point.value) * scale) : 2;
    return `<rect x="${left + i * step + step * .14}" y="${point.value > 0 ? baseline - barHeight : baseline}" width="${step * .72}" height="${barHeight}" rx="1" fill="${point.value > 0 ? "#63865b" : point.value < 0 ? "#bd7764" : "#e2e7d8"}"><title>${point.date}: ${point.count ? pct(point.value) + ` / ${point.count} closed trades` : "No recorded exits"}</title></rect>`;
  }).join("");
  const labels = [0, Math.floor((days - 1) / 2), days - 1].map(i => `<text class="chart-label" x="${left + i * step}" y="106" text-anchor="${i === days - 1 ? "end" : "start"}">${date(`${stats.series[i].date}T12:00:00+08:00`)}</text>`).join("");
  $("daily-chart").innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Daily closed-trade returns; hatched dates have no coverage. Exact values are available in the trade journal." preserveAspectRatio="none"><defs><pattern id="daily-gap" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M0 5L5 0" stroke="#c9bb98" stroke-width="1"/></pattern></defs><line x1="${left}" x2="${width - right}" y1="${baseline}" y2="${baseline}" stroke="#dfe3d8"/>${bars}${labels}</svg>`;
}

function renderBreakdown(stats) {
  const rows = [
    ["All", stats.bySide.all, "neutral"],
    ["Long", stats.bySide.long, "long"],
    ["Short", stats.bySide.short, "short"],
  ].map(([label, g, cls]) => {
    const has = g.count > 0;
    return `<tr>
      <td><span class="badge ${cls}">${label.toUpperCase()}</span></td>
      <td>${g.count}</td>
      <td>${has ? pctPlain(g.winRate) : "--"}</td>
      <td class="${has ? tone(g.pnl) : ""}">${has ? pct(g.pnl) : "--"}</td>
      <td>${ratio(g.profitFactor)}</td>
      <td>${ratio(g.payoffRatio)}</td>
      <td class="positive">${pct(g.avgWin)}</td>
      <td class="negative">${pct(g.avgLoss)}</td>
      <td>${hoursText(g.avgHoldingHours)}</td>
      <td>${g.takeProfitExits} / ${g.stopLossExits} / ${g.rebalanceExits}</td>
    </tr>`;
  }).join("");
  $("side-rows").innerHTML = rows;

  const total = stats.closed.length;
  const exitDefs = [
    ["take_profit", "Take-profit (2%)", "positive-bar"],
    ["stop_loss", "Stop-loss (1%)", "negative-bar"],
    ["rebalance", "Scheduled rebalance", "neutral-bar"],
    ["other", "Other exits", "muted-bar"],
  ];
  const exitHtml = exitDefs
    .filter(([key]) => key !== "other" || stats.exits.other.count > 0)
    .map(([key, label, barCls]) => {
      const item = stats.exits[key];
      const share = total ? (item.count / total) * 100 : 0;
      const wr = item.count ? `${((item.wins / item.count) * 100).toFixed(0)}% win` : "no exits";
      return `<div class="exit-row">
        <div class="exit-row-head"><span>${label}</span><span><strong>${item.count}</strong> (${share.toFixed(0)}%) &middot; ${wr} &middot; <em class="${tone(item.pnlSum)}">${pct(item.pnlSum)}</em></span></div>
        <div class="exit-track"><div class="exit-fill ${barCls}" style="width:${share.toFixed(1)}%"></div></div>
      </div>`;
    }).join("");
  $("exit-bars").innerHTML = exitHtml;

  const qItems = [
    ["Sortino ratio", ratio(stats.sortino), tone(stats.sortino)],
    ["Annualized vol.", stats.annVol == null ? "--" : `${(stats.annVol * 100).toFixed(1)}%`, ""],
    ["Recovery factor", ratio(stats.recoveryFactor), tone(stats.recoveryFactor)],
    ["Avg. trade return", pct(stats.avgReturn), tone(stats.avgReturn)],
    ["Best / worst trade", `${pct(stats.bestTrade)} / ${pct(stats.worstTrade)}`, ""],
    ["Max win / loss streak", `${stats.maxWinStreak}W / ${stats.maxLossStreak}L`, ""],
    ["Avg. / peak exposure", stats.avgExposure == null ? "--" : `${stats.avgExposure.toFixed(2)}x / ${stats.peakExposure.toFixed(2)}x`, ""],
    ["Active exit days", `${stats.activeDays} days`, ""],
  ];
  $("quality-stats").innerHTML = qItems.map(([k, v, cls]) => `<div><dt>${k}</dt><dd class="${cls}">${v}</dd></div>`).join("");
}

function renderPosition() {
  const position = ledger.position;
  if (!position) return;
  const active = position.status === "ACTIVE";
  const exposure = tier === "base" ? position.activeExposure : position.activeExposureLeveraged;
  const scheduled = tier === "base" ? position.exposure : position.exposureLeveraged;
  const direction = scheduled > 0 ? "LONG" : scheduled < 0 ? "SHORT" : "FLAT";
  $("position-badge").textContent = active ? direction : position.status.startsWith("EXITED") ? "EXITED" : "FLAT";
  $("position-badge").className = `badge ${active ? direction.toLowerCase() : "neutral"}`;
  const unrealized = active ? scheduled * (position.currentPrice / position.entryPrice - 1) : null;
  metric("open-return", pct(unrealized), unrealized);
  $("entry-price").textContent = price(position.entryPrice);
  $("current-price").textContent = price(position.currentPrice);
  $("exposure").textContent = `${exposure.toFixed(2)}x`;
  $("stop-loss").textContent = price(position.stopLoss);
  $("take-profit").textContent = price(position.takeProfit);
  $("position-time").textContent = `Observed ${datetime(position.checkedAt)} HKT. ${active ? "Unrealized; excluded from realized returns." : "No active exposure."}`;
}

function reason(trade) {
  return trade.exitTime ? String(trade.exitReason ?? "closed").replaceAll("_", " ") : "Open";
}

function sourceLabel(trade) {
  return trade.source === "backtest" ? "backtest" : trade.recoveredFrom ? "recovered" : "recorded";
}

function renderJournal(stats) {
  const query = $("search").value.trim().toLowerCase();
  const status = $("status-filter").value;
  const side = $("side-filter").value;
  visibleTrades = stats.trades.filter(trade => {
    return (status === "all" || (status === "open" ? !trade.exitTime : !!trade.exitTime))
      && (side === "all" || trade.direction === side)
      && [sourceLabel(trade), trade.direction, trade.entryTime, datetime(trade.entryTime), trade.exitTime, reason(trade)].join(" ").toLowerCase().includes(query);
  });
  $("journal-count").textContent = stats.trades.length;
  $("results-count").textContent = `${visibleTrades.length} ${visibleTrades.length === 1 ? "position" : "positions"}`;
  $("export").disabled = visibleTrades.length === 0;
  $("trade-rows").innerHTML = visibleTrades.map(trade => {
    const value = trade.exitTime ? tradeReturn(trade, tier) : null;
    const exp = tradeExposure(trade, tier);
    const hold = holdingHours(trade);
    return `<tr><td>${escape(datetime(trade.entryTime))}</td><td><span class="badge ${trade.source === "backtest" ? "simulated" : "neutral"}">${sourceLabel(trade).toUpperCase()}</span></td><td><span class="badge ${trade.direction.toLowerCase()}">${escape(trade.direction)}</span></td><td>${exp > 0 ? "+" : ""}${exp.toFixed(2)}x</td><td>${price(trade.entryPrice)}</td><td>${escape(datetime(trade.exitTime))}</td><td>${price(trade.exitPrice)}</td><td>${hoursText(hold)}</td><td class="${tone(value)}">${pct(value)}</td><td>${trade.exitTime ? escape(reason(trade)) : '<span class="badge open">OPEN</span>'}</td></tr>`;
  }).join("");
  $("journal-empty").hidden = visibleTrades.length > 0;
  const hasHistory = ledger.trades.length || backtest.trades.length;
  $("journal-empty").querySelector("h3").textContent = hasHistory ? "No positions match this view." : "Your next trade starts the story.";
  $("journal-empty").querySelector("p").textContent = hasHistory ? "Try another reporting period or source, clear your search, or choose all positions. Open positions are included regardless of entry date." : "Future strategy entries and exits will be recorded automatically after a successful prediction run. No historical trades are invented.";
}

function render() {
  if (!ledger || !backtest) return;
  const history = combineHistory(ledger, backtest, $("source").value);
  const stats = summarize(history, days, tier);
  stats.series = stats.series.map(point => ({ ...point, covered: hasCoverage(history, point.date) }));
  const simulated = stats.closed.filter(t => t.source === "backtest").length;
  const recovered = stats.closed.filter(t => t.source === "recorded" && t.recoveredFrom).length;
  const uncovered = stats.series.filter(point => !point.covered).length;
  const weekends = stats.series.filter(point => !point.covered
    && [0, 6].includes(new Date(`${point.date}T12:00:00+08:00`).getUTCDay())).length;
  const invalidDates = ledger.recovery?.unrecoverableDates ?? [];
  $("coverage-status").textContent = `${simulated} simulated backtest / ${stats.closed.length - simulated} recorded closed trades (${recovered} recovered from hourly archives) in this view. Backtest coverage: ${datetime(backtest.coverage.start)} to ${datetime(backtest.coverage.end)} HKT. ${uncovered ? `${uncovered} dates have no observations (hatched; ${weekends} fall on weekends). Recorded snapshots do not prove continuous monitoring. Returns compound available trades only, not a complete period. ` : ""}${invalidDates.length ? `Invalid archive positions were quarantined; no result was invented for ${invalidDates.join(", ")}. ` : ""}Recovered signals are not a new backtest.`;
  const hasTrades = stats.closed.length > 0;
  metric("metric-pnl", hasTrades ? pct(stats.pnl) : "--", stats.pnl);
  $("pnl-detail").textContent = hasTrades ? `Avg ${pct(stats.avgReturn)} / trade · before costs` : "Available trades; before costs";
  metric("metric-sharpe", ratio(stats.sharpe), stats.sharpe);
  $("sharpe-detail").textContent = stats.sharpe != null
    ? `Sortino ${ratio(stats.sortino)} · Vol ${stats.annVol != null ? `${(stats.annVol * 100).toFixed(1)}%` : "--"}`
    : `Needs ≥2 exit days (${stats.activeDays} active)`;
  $("metric-win").textContent = stats.winRate == null ? "--" : `${(stats.winRate * 100).toFixed(1)}%`;
  $("win-detail").textContent = hasTrades ? `${stats.wins}W / ${stats.lossesCount}L${stats.breakevenCount ? ` / ${stats.breakevenCount}BE` : ""}` : "Awaiting closed positions";
  metric("metric-pf", ratio(stats.profitFactor), stats.profitFactor != null ? stats.profitFactor - 1 : 0);
  $("pf-detail").textContent = `Payoff ${ratio(stats.payoffRatio)} · Rec. ${ratio(stats.recoveryFactor)}`;
  $("metric-trades").textContent = stats.closed.length;
  $("trade-detail").textContent = `${stats.bySide.long.count}L / ${stats.bySide.short.count}S · avg ${hoursText(stats.avgHoldingHours)}`;
  metric("metric-drawdown", hasTrades ? pct(stats.drawdown) : "--", stats.drawdown);
  $("drawdown-detail").textContent = hasTrades ? `Worst ${pct(stats.worstTrade)} · Best ${pct(stats.bestTrade)}` : "At recorded trade exits";
  $("date-range").textContent = `${date(`${stats.series[0].date}T12:00:00+08:00`)} - ${date(`${stats.series.at(-1).date}T12:00:00+08:00`)} / HKT`;
  $("history-start").textContent = ledger.startedAt ? `Recording since ${datetime(ledger.startedAt)} HKT` : "Recording has not started";
  renderRolling(history);
  renderEquity(stats);
  renderDrawdown(stats);
  renderDaily(stats);
  renderBreakdown(stats);
  renderPosition();
  renderJournal(stats);
}

function validateLedger(data) {
  if (!data || data.version !== 1 || !Array.isArray(data.trades)) throw new Error("Unsupported or malformed trade data");
  const finite = value => typeof value === "number" && Number.isFinite(value);
  const validDate = value => typeof value === "string" && Number.isFinite(Date.parse(value));
  if ((data.startedAt != null && !validDate(data.startedAt)) || (data.updatedAt != null && !validDate(data.updatedAt))) throw new Error("Invalid recording timestamp");
  for (const trade of data.trades) {
    if (!validDate(trade.entryTime) || !finite(trade.entryPrice) || trade.entryPrice <= 0
      || !finite(trade.exposure) || !finite(trade.exposureLeveraged)
      || !["LONG", "SHORT"].includes(trade.direction)
      || (trade.exitTime != null && (!validDate(trade.exitTime) || !finite(trade.exitPrice) || trade.exitPrice <= 0))) {
      throw new Error("Invalid trade record");
    }
  }
  if (data.position) {
    const p = data.position;
    if (!validDate(p.checkedAt) || !finite(p.entryPrice) || p.entryPrice <= 0 || !finite(p.currentPrice) || p.currentPrice <= 0
      || ![p.exposure, p.exposureLeveraged, p.activeExposure, p.activeExposureLeveraged].every(finite)
      || typeof p.status !== "string"
      || ![p.stopLoss, p.takeProfit].every(value => value == null || finite(value))) throw new Error("Invalid latest position");
  }
}

async function load() {
  $("refresh").disabled = true;
  $("load-status").textContent = "Loading recorded signals and historical backtest...";
  $("load-status").className = "notice";
  try {
    const [data, historical] = await Promise.all(["trades", "backtest"].map(async name => {
      const response = await fetch(`./data/${name}.json`, { cache: "no-store", signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`${name} data request failed (HTTP ${response.status})`);
      return response.json();
    }));
    validateLedger(data);
    validateLedger(historical);
    combineHistory(data, historical);
    ledger = data;
    backtest = historical;
    const checkedAt = ledger.position?.checkedAt ?? ledger.updatedAt;
    const stale = checkedAt && Date.now() - Date.parse(checkedAt) > 6 * 3600000;
    $("load-status").textContent = ledger.updatedAt
      ? `${stale ? "Snapshot is over 6 hours old. " : ""}Last recorded ${datetime(checkedAt)} HKT. Model signals only, before fees and slippage.${ledger.trades.length ? "" : " No new entries have been observed yet."}`
      : "The forward-recorded journal has not started yet. Historical rows below are simulated backtest results, not recorded executions.";
    render();
  } catch (error) {
    console.error("Could not load trading journal:", error);
    if (!ledger) $("coverage-status").textContent = "Coverage cannot be verified until both recorded and backtest data load successfully.";
    $("load-status").className = "notice error";
    $("load-status").textContent = `Unable to load trading data: ${error.message}. ${ledger ? "The previous snapshot is still displayed. " : ""}Use Refresh data to retry.`;
  } finally {
    $("refresh").disabled = false;
  }
}

document.querySelectorAll("[data-days]").forEach(button => button.addEventListener("click", () => {
  selectDays(button.dataset.days);
}));
$("tier").addEventListener("change", event => { tier = event.target.value; render(); });
$("source").addEventListener("change", render);
$("search").addEventListener("input", render);
$("side-filter").addEventListener("change", render);
$("status-filter").addEventListener("change", render);
$("refresh").addEventListener("click", load);
let resizeFrame;
window.addEventListener("resize", () => {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(render);
});
$("export").addEventListener("click", () => {
  const safeCell = value => {
    const text = typeof value === "number" ? String(value) : String(value ?? "").replace(/^[=+@\t\r-]/, "'$&");
    return `"${text.replaceAll('"', '""')}"`;
  };
  const rows = [["entry_hkt", "source", "direction", "exposure", "entry_price", "exit_hkt", "exit_price", "holding_hours", "return_pct", "reason", "allocation", "entry_artifact_id", "exit_artifact_id"],
    ...visibleTrades.map(t => [datetime(t.entryTime), sourceLabel(t), t.direction, Number(tradeExposure(t, tier).toFixed(4)), t.entryPrice, t.exitTime ? datetime(t.exitTime) : "", t.exitPrice,
      t.exitTime && holdingHours(t) != null ? Number(holdingHours(t).toFixed(2)) : "",
      t.exitTime ? Number((tradeReturn(t, tier) * 100).toFixed(6)) : "", reason(t), tier,
      t.recoveredFrom?.entryArtifactId, t.recoveredFrom?.exitArtifactId])];
  const url = URL.createObjectURL(new Blob([rows.map(row => row.map(safeCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `cdrf-${days}d-${$("source").value}-${tier}-${dayKey(new Date())}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
load();
