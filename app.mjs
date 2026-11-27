import { dayKey, summarize, tradeReturn } from "./stats.mjs";

const $ = id => document.getElementById(id);
const pct = value => value == null ? "--" : `${value > 0 ? "+" : ""}${(value * 100).toFixed(2)}%`;
const price = value => value == null ? "--" : value.toLocaleString("en-HK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const date = value => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Hong_Kong", day: "2-digit", month: "short" }).format(new Date(value));
const datetime = value => value ? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Hong_Kong", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value)) : "--";
const escape = value => String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const tone = value => value > 0 ? "positive" : value < 0 ? "negative" : "";
let ledger = null;
let days = 30;
let tier = "base";
let visibleTrades = [];

function metric(id, value, numeric) {
  $(id).textContent = value;
  $(id).className = tone(numeric);
}

function renderEquity(stats) {
  const width = Math.max(260, $("equity-chart").clientWidth), height = 238;
  const left = 51, right = 12, top = 14, bottom = 31;
  const values = [0, ...stats.series.map(d => d.cumulative * 100)];
  let low = Math.min(...values), high = Math.max(...values);
  const padding = Math.max((high - low) * .2, .15);
  low -= padding;
  high += padding;
  const x = i => left + i / (days - 1) * (width - left - right);
  const y = value => top + (high - value) / (high - low) * (height - top - bottom);
  const points = stats.series.map((point, i) => `${x(i)},${y(point.cumulative * 100)}`);
  const grid = Array.from({ length: 5 }, (_, i) => {
    const value = low + (high - low) * i / 4;
    return `<line class="chart-grid" x1="${left}" x2="${width - right}" y1="${y(value)}" y2="${y(value)}"/><text class="chart-label" x="${left - 10}" y="${y(value) + 3}" text-anchor="end">${value.toFixed(2)}%</text>`;
  }).join("");
  const ticks = [...new Set([0, Math.round((days - 1) / 3), Math.round((days - 1) * 2 / 3), days - 1])];
  const labels = ticks.map(i => `<text class="chart-label" x="${x(i)}" y="${height - 7}" text-anchor="${i === 0 ? "start" : i === days - 1 ? "end" : "middle"}">${date(`${stats.series[i].date}T12:00:00+08:00`)}</text>`).join("");
  const title = stats.closed.length ? `Cumulative realized return ${pct(stats.pnl)} over ${days} days` : "No recorded exits in this period";
  $("equity-chart").innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(title)}" preserveAspectRatio="none"><title>${escape(title)}</title>${grid}<line class="chart-zero" x1="${left}" x2="${width - right}" y1="${y(0)}" y2="${y(0)}"/>${stats.closed.length ? `<polygon points="${x(0)},${y(0)} ${points.join(" ")} ${x(days - 1)},${y(0)}" fill="#e7eedc" opacity=".8"/><polyline points="${points.join(" ")}" fill="none" stroke="#326447" stroke-width="2.4" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>` : ""}${labels}</svg>${stats.closed.length ? "" : '<div class="chart-message"><strong>A clean slate.</strong><span>Your performance curve begins with the first recorded exit.</span></div>'}`;
}

function renderDaily(stats) {
  const width = Math.max(260, $("daily-chart").clientWidth), height = 115, left = 10, right = 10, baseline = 49;
  const scale = 35 / Math.max(.001, ...stats.series.map(d => Math.abs(d.value)));
  const step = (width - left - right) / days;
  const bars = stats.series.map((point, i) => {
    const barHeight = point.value ? Math.max(2, Math.abs(point.value) * scale) : 2;
    return `<rect x="${left + i * step + step * .14}" y="${point.value > 0 ? baseline - barHeight : baseline}" width="${step * .72}" height="${barHeight}" rx="1" fill="${point.value > 0 ? "#63865b" : point.value < 0 ? "#bd7764" : "#e2e7d8"}"><title>${point.date}: ${point.count ? pct(point.value) + ` / ${point.count} closed trades` : "No recorded exits"}</title></rect>`;
  }).join("");
  const labels = [0, Math.floor((days - 1) / 2), days - 1].map(i => `<text class="chart-label" x="${left + i * step}" y="106" text-anchor="${i === days - 1 ? "end" : "start"}">${date(`${stats.series[i].date}T12:00:00+08:00`)}</text>`).join("");
  $("daily-chart").innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Daily realized returns in the selected period. Exact values are available in the trade journal." preserveAspectRatio="none"><line x1="${left}" x2="${width - right}" y1="${baseline}" y2="${baseline}" stroke="#dfe3d8"/>${bars}${labels}</svg>`;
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

function renderJournal(stats) {
  const query = $("search").value.trim().toLowerCase();
  const status = $("status-filter").value;
  visibleTrades = stats.trades.filter(trade => {
    return (status === "all" || (status === "open" ? !trade.exitTime : !!trade.exitTime))
      && [trade.direction, trade.entryTime, datetime(trade.entryTime), trade.exitTime, reason(trade)].join(" ").toLowerCase().includes(query);
  });
  $("journal-count").textContent = stats.trades.length;
  $("results-count").textContent = `${visibleTrades.length} ${visibleTrades.length === 1 ? "position" : "positions"}`;
  $("export").disabled = visibleTrades.length === 0;
  $("trade-rows").innerHTML = visibleTrades.map(trade => {
    const value = trade.exitTime ? tradeReturn(trade, tier) : null;
    return `<tr><td>${escape(datetime(trade.entryTime))}</td><td><span class="badge ${trade.direction.toLowerCase()}">${escape(trade.direction)}</span></td><td>${price(trade.entryPrice)}</td><td>${escape(datetime(trade.exitTime))}</td><td>${price(trade.exitPrice)}</td><td class="${tone(value)}">${pct(value)}</td><td>${trade.exitTime ? escape(reason(trade)) : '<span class="badge open">OPEN</span>'}</td></tr>`;
  }).join("");
  $("journal-empty").hidden = visibleTrades.length > 0;
  $("journal-empty").querySelector("h3").textContent = ledger.trades.length ? "No positions match this view." : "Your next trade starts the story.";
  $("journal-empty").querySelector("p").textContent = ledger.trades.length ? "Try another reporting period, clear your search, or choose all positions. Open positions are included regardless of entry date." : "Future strategy entries and exits will be recorded automatically after a successful prediction run. No historical trades are invented.";
}

function render() {
  if (!ledger) return;
  const stats = summarize(ledger, days, tier);
  const hasTrades = stats.closed.length > 0;
  metric("metric-pnl", hasTrades ? pct(stats.pnl) : "--", stats.pnl);
  $("metric-win").textContent = stats.winRate == null ? "--" : `${(stats.winRate * 100).toFixed(1)}%`;
  $("metric-trades").textContent = stats.closed.length;
  metric("metric-drawdown", hasTrades ? pct(stats.drawdown) : "--", stats.drawdown);
  $("win-detail").textContent = hasTrades ? `${stats.wins} winning / ${stats.closed.length} closed` : "Awaiting closed positions";
  $("trade-detail").textContent = `${stats.closed.filter(t => t.direction === "LONG").length} long / ${stats.closed.filter(t => t.direction === "SHORT").length} short`;
  $("date-range").textContent = `${date(`${stats.series[0].date}T12:00:00+08:00`)} - ${date(`${stats.series.at(-1).date}T12:00:00+08:00`)} / HKT`;
  $("history-start").textContent = ledger.startedAt ? `Recording since ${datetime(ledger.startedAt)} HKT` : "Recording has not started";
  renderEquity(stats);
  renderDaily(stats);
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
  $("load-status").textContent = "Loading recorded strategy data...";
  $("load-status").className = "notice";
  try {
    const response = await fetch("./data/trades.json", { cache: "no-store", signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`Data request failed (HTTP ${response.status})`);
    const data = await response.json();
    validateLedger(data);
    ledger = data;
    const checkedAt = ledger.position?.checkedAt ?? ledger.updatedAt;
    const stale = checkedAt && Date.now() - Date.parse(checkedAt) > 6 * 3600000;
    $("load-status").textContent = ledger.updatedAt
      ? `${stale ? "Snapshot is over 6 hours old. " : ""}Last recorded ${datetime(checkedAt)} HKT. Model signals only, before fees and slippage.${ledger.trades.length ? "" : " No new entries have been observed yet."}`
      : "Ready to record. The first successful prediction run starts your journal. No historical trades have been backfilled.";
    render();
  } catch (error) {
    console.error("Could not load trading journal:", error);
    $("load-status").className = "notice error";
    $("load-status").textContent = `Unable to load trading data: ${error.message}. ${ledger ? "The previous snapshot is still displayed. " : ""}Use Refresh data to retry.`;
  } finally {
    $("refresh").disabled = false;
  }
}

document.querySelectorAll("[data-days]").forEach(button => button.addEventListener("click", () => {
  days = Number(button.dataset.days);
  document.querySelectorAll("[data-days]").forEach(item => item.setAttribute("aria-pressed", String(item === button)));
  render();
}));
$("tier").addEventListener("change", event => { tier = event.target.value; render(); });
$("search").addEventListener("input", render);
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
  const rows = [["entry_hkt", "direction", "entry_price", "exit_hkt", "exit_price", "return_pct", "reason", "allocation"],
    ...visibleTrades.map(t => [datetime(t.entryTime), t.direction, t.entryPrice, t.exitTime ? datetime(t.exitTime) : "", t.exitPrice,
      t.exitTime ? Number((tradeReturn(t, tier) * 100).toFixed(6)) : "", reason(t), tier])];
  const url = URL.createObjectURL(new Blob([rows.map(row => row.map(safeCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `cdrf-${days}d-${tier}-${dayKey(new Date())}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
load();
