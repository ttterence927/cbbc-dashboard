import { dayKey, holdingHours, rollingMetrics, summarize, tradeExposure, tradeReturn } from "./stats.mjs?v=752903478754a5f9c021111eaea08ab488de5833";
import { combineHistory, hasCoverage } from "./history.mjs?v=752903478754a5f9c021111eaea08ab488de5833";
import { WORKFLOW_URL, dispatchWorkflow, fetchLatestWorkflowRun } from "./workflow.mjs?v=752903478754a5f9c021111eaea08ab488de5833";
import { decryptEnvelope, verifyPassword } from "./crypto.mjs?v=752903478754a5f9c021111eaea08ab488de5833";

const $ = id => document.getElementById(id);
const pct = value => value == null ? "--" : `${value > 0 ? "+" : ""}${(value * 100).toFixed(2)}%`;
const pctPlain = value => value == null ? "--" : `${(value * 100).toFixed(1)}%`;
const ratio = value => value == null || !Number.isFinite(value) ? "--" : value.toFixed(2);
const hoursText = value => value == null || !Number.isFinite(value) ? "--" : `${value.toFixed(1)}h`;
const price = value => value == null ? "--" : value.toLocaleString("en-HK", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const date = value => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Hong_Kong", day: "2-digit", month: "short" }).format(new Date(value));
const datetime = value => value ? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Hong_Kong", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value)) : "--";
const datetimeFull = value => value ? new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Hong_Kong", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value)) : "--";
const escape = value => String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const tone = value => value > 0 ? "positive" : value < 0 ? "negative" : "";
let ledger = null;
let backtest = null;
let ws5Data = null;
let ws5PayoffMode = "both";
let days = 180;
let tier = "base";
let visibleTrades = [];
let activePassword = null;

const AUTH_STORAGE_KEY = "cdrf_dashboard_pass_v1";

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
  const cards = [7, 14, 30, 90, 180].map(w => {
    const m = rolling[`d${w}`];
    const active = w === days;
    const has = m.closedCount > 0;
    return `<button type="button" class="rolling-card${active ? " active" : ""}" data-rolling-days="${w}" aria-pressed="${active}">
      <div class="rolling-head"><strong>${w}D</strong><span>${m.closedCount}T</span></div>
      <div class="rolling-nums">
        <div><span>Ret</span><strong class="${has ? tone(m.pnl) : ""}">${has ? pct(m.pnl) : "--"}</strong></div>
        <div><span>Win</span><strong>${m.winRate == null ? "--" : pctPlain(m.winRate)}</strong></div>
        <div><span>Sharpe</span><strong class="${m.sharpe != null ? tone(m.sharpe) : ""}">${ratio(m.sharpe)}</strong></div>
        <div><span>DD</span><strong class="${has ? tone(m.drawdown) : ""}">${has ? pct(m.drawdown) : "--"}</strong></div>
      </div>
    </button>`;
  }).join("");
  $("rolling-grid").innerHTML = cards;
  $("rolling-grid").querySelectorAll("[data-rolling-days]").forEach(btn => {
    btn.addEventListener("click", () => selectDays(btn.dataset.rollingDays));
  });
}

function renderEquity(stats, benchStats = null) {
  const width = Math.max(260, $("equity-chart").clientWidth), height = 216;
  const left = 52, right = 12, top = 12, bottom = 26;
  const benchVals = benchStats?.closed?.length ? benchStats.series.map(d => d.cumulative * 100) : [];
  const values = [0, ...stats.series.map(d => d.cumulative * 100), ...benchVals];
  let low = Math.min(...values), high = Math.max(...values);
  const padding = Math.max((high - low) * .18, .15);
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
  const benchCurves = [];
  if (benchStats?.closed?.length) {
    let bSeg = [];
    benchStats.series.forEach((point, i) => {
      if (stats.series[i]?.covered) bSeg.push({ x: x(i), y: y(point.cumulative * 100) });
      else if (bSeg.length) { benchCurves.push(bSeg); bSeg = []; }
    });
    if (bSeg.length) benchCurves.push(bSeg);
  }
  const step = (width - left - right) / (days - 1);
  const gaps = stats.series.map((point, i) => point.covered ? "" : `<rect x="${Math.max(left, x(i) - step / 2)}" y="${top}" width="${Math.min(step, width - right - Math.max(left, x(i) - step / 2))}" height="${height - top - bottom}" fill="url(#equity-gap)"><title>${point.date}: no data</title></rect>`).join("");
  const zeroY = y(0);
  const curves = segments.map(points => {
    if (points.length === 1) return `<circle cx="${points[0].x}" cy="${points[0].y}" r="3" fill="#22c55e"/>`;
    const area = `${points[0].x},${zeroY} ${points.map(p => `${p.x},${p.y}`).join(" ")} ${points.at(-1).x},${zeroY}`;
    return `<polygon points="${area}" fill="url(#equity-fill)"/><polyline points="${points.map(p => `${p.x},${p.y}`).join(" ")}" fill="none" stroke="#22c55e" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
  }).join("");
  const benchLines = benchCurves.map(points => {
    if (points.length === 1) return `<circle cx="${points[0].x}" cy="${points[0].y}" r="2.2" fill="#f59e0b"/>`;
    return `<polyline points="${points.map(p => `${p.x},${p.y}`).join(" ")}" fill="none" stroke="#f59e0b" stroke-width="1.6" stroke-dasharray="4 3" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
  }).join("");
  const grid = Array.from({ length: 5 }, (_, i) => {
    const value = low + (high - low) * i / 4;
    return `<line class="chart-grid" x1="${left}" x2="${width - right}" y1="${y(value)}" y2="${y(value)}"/><text class="chart-label" x="${left - 8}" y="${y(value) + 3}" text-anchor="end">${value.toFixed(1)}%</text>`;
  }).join("");
  const ticks = [...new Set([0, Math.round((days - 1) / 3), Math.round((days - 1) * 2 / 3), days - 1])];
  const labels = ticks.map(i => `<text class="chart-label" x="${x(i)}" y="${height - 6}" text-anchor="${i === 0 ? "start" : i === days - 1 ? "end" : "middle"}">${date(`${stats.series[i].date}T12:00:00+08:00`)}</text>`).join("");
  const title = stats.closed.length ? `Return ${pct(stats.pnl)} (${days}D)` : "No closed trades";
  $("equity-chart").innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(title)}" preserveAspectRatio="none"><defs><pattern id="equity-gap" width="6" height="6" patternUnits="userSpaceOnUse"><path d="M0 6L6 0" stroke="#263040" stroke-width="1"/></pattern><linearGradient id="equity-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#22c55e" stop-opacity="0.18"/><stop offset="100%" stop-color="#22c55e" stop-opacity="0"/></linearGradient></defs>${gaps}${grid}<line class="chart-zero" x1="${left}" x2="${width - right}" y1="${zeroY}" y2="${zeroY}"/>${stats.closed.length ? curves : ""}${benchLines}${labels}</svg>${stats.closed.length ? "" : '<div class="chart-message"><strong>No closed trades</strong><span>Switch period or source</span></div>'}`;
}

function renderBenchmarkComparison(stats, benchStats, futOnlyStats = null, ws5OnlyStats = null, longOptOnlyStats = null) {
  const panel = $("benchmark-panel");
  const tbody = $("benchmark-rows");
  if (!panel || !tbody) return;
  if (!benchStats || !benchStats.closed.length) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  const dRet = stats.pnl - benchStats.pnl;
  const dSh = (stats.sharpe != null && benchStats.sharpe != null) ? stats.sharpe - benchStats.sharpe : null;
  const dSo = (stats.sortino != null && benchStats.sortino != null) ? stats.sortino - benchStats.sortino : null;
  const dWr = (stats.winRate != null && benchStats.winRate != null) ? stats.winRate - benchStats.winRate : null;
  const dDd = stats.drawdown - benchStats.drawdown;
  const signedRatio = v => v == null || !Number.isFinite(v) ? "--" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}`;
  const rows = [
    `<tr class="bench-row-primary">
      <td><span class="badge long">CURRENT</span> Causal_3SleeveRP_F4 (A9+P6 + WS5-Tiered + Long_V2a_RP · 34/33/33 RP + VRP Tilt + IV Ramp)</td>
      <td>${stats.closed.length}</td>
      <td class="${tone(stats.pnl)}">${pct(stats.pnl)}</td>
      <td class="${tone(stats.sharpe)}">${ratio(stats.sharpe)}</td>
      <td class="${tone(stats.sortino)}">${ratio(stats.sortino)}</td>
      <td>${stats.winRate == null ? "--" : pctPlain(stats.winRate)}</td>
      <td>${ratio(stats.profitFactor)}</td>
      <td class="${tone(stats.drawdown)}">${pct(stats.drawdown)}</td>
    </tr>`,
  ];
  if (futOnlyStats && futOnlyStats.closed.length) {
    rows.push(
      `<tr>
        <td><span class="badge neutral">A9+P6 FUT</span> A9+P6 Directional Futures Only (Unscaled · VolCap25 + Sh0.8x + F12 + A9 SL-Rev)</td>
        <td>${futOnlyStats.closed.length}</td>
        <td class="${tone(futOnlyStats.pnl)}">${pct(futOnlyStats.pnl)}</td>
        <td class="${tone(futOnlyStats.sharpe)}">${ratio(futOnlyStats.sharpe)}</td>
        <td class="${tone(futOnlyStats.sortino)}">${ratio(futOnlyStats.sortino)}</td>
        <td>${futOnlyStats.winRate == null ? "--" : pctPlain(futOnlyStats.winRate)}</td>
        <td>${ratio(futOnlyStats.profitFactor)}</td>
        <td class="${tone(futOnlyStats.drawdown)}">${pct(futOnlyStats.drawdown)}</td>
      </tr>`,
    );
  }
  if (ws5OnlyStats && ws5OnlyStats.closed.length) {
    rows.push(
      `<tr>
        <td><span class="badge put">WS5-TIERED</span> WS5-Tiered Short Options Only (SP4 &minus;5% Put + SC_D4 +4% Call · 0.75x/1.50x)</td>
        <td>${ws5OnlyStats.closed.length}</td>
        <td class="${tone(ws5OnlyStats.pnl)}">${pct(ws5OnlyStats.pnl)}</td>
        <td class="${tone(ws5OnlyStats.sharpe)}">${ratio(ws5OnlyStats.sharpe)}</td>
        <td class="${tone(ws5OnlyStats.sortino)}">${ratio(ws5OnlyStats.sortino)}</td>
        <td>${ws5OnlyStats.winRate == null ? "--" : pctPlain(ws5OnlyStats.winRate)}</td>
        <td>${ratio(ws5OnlyStats.profitFactor)}</td>
        <td class="${tone(ws5OnlyStats.drawdown)}">${pct(ws5OnlyStats.drawdown)}</td>
      </tr>`,
    );
  }
  if (longOptOnlyStats && longOptOnlyStats.closed.length) {
    rows.push(
      `<tr>
        <td><span class="badge longopt">LONG_V2A</span> Long_V2a_RP Buy Options Only (Unscaled 1.0x: LC_V1 ATM Call + LP_N2 Put Spread)</td>
        <td>${longOptOnlyStats.closed.length}</td>
        <td class="${tone(longOptOnlyStats.pnl)}">${pct(longOptOnlyStats.pnl)}</td>
        <td class="${tone(longOptOnlyStats.sharpe)}">${ratio(longOptOnlyStats.sharpe)}</td>
        <td class="${tone(longOptOnlyStats.sortino)}">${ratio(longOptOnlyStats.sortino)}</td>
        <td>${longOptOnlyStats.winRate == null ? "--" : pctPlain(longOptOnlyStats.winRate)}</td>
        <td>${ratio(longOptOnlyStats.profitFactor)}</td>
        <td class="${tone(longOptOnlyStats.drawdown)}">${pct(longOptOnlyStats.drawdown)}</td>
      </tr>`,
    );
  }
  rows.push(
    `<tr>
      <td><span class="badge simulated">OLD</span> ${escape(backtest?.benchmark?.name ?? "Old Prod Pool (pool_multi)")}</td>
      <td>${benchStats.closed.length}</td>
      <td class="${tone(benchStats.pnl)}">${pct(benchStats.pnl)}</td>
      <td class="${tone(benchStats.sharpe)}">${ratio(benchStats.sharpe)}</td>
      <td class="${tone(benchStats.sortino)}">${ratio(benchStats.sortino)}</td>
      <td>${benchStats.winRate == null ? "--" : pctPlain(benchStats.winRate)}</td>
      <td>${ratio(benchStats.profitFactor)}</td>
      <td class="${tone(benchStats.drawdown)}">${pct(benchStats.drawdown)}</td>
    </tr>`,
    `<tr>
      <td><span class="badge neutral">DIFF</span> Current (3-Sleeve RP F4) &minus; Old Prod Pool</td>
      <td>${stats.closed.length - benchStats.closed.length >= 0 ? "+" : ""}${stats.closed.length - benchStats.closed.length}</td>
      <td class="${tone(dRet)}">${pct(dRet)}</td>
      <td class="${tone(dSh)}">${signedRatio(dSh)}</td>
      <td class="${tone(dSo)}">${signedRatio(dSo)}</td>
      <td class="${tone(dWr)}">${dWr == null ? "--" : pct(dWr)}</td>
      <td>--</td>
      <td class="${tone(dDd)}">${pct(dDd)}</td>
    </tr>`,
  );
  tbody.innerHTML = rows.join("");
}

function renderDrawdown(stats) {
  const width = Math.max(260, $("drawdown-chart").clientWidth), height = 84;
  const left = 52, right = 12, top = 8, bottom = 18;
  const minDd = Math.min(0, ...stats.series.map(d => d.drawdown * 100));
  const low = Math.min(minDd * 1.15, -0.5);
  const high = 0;
  const x = i => left + i / (days - 1) * (width - left - right);
  const y = value => top + (high - value) / (high - low) * (height - top - bottom);
  const step = (width - left - right) / (days - 1);
  const gaps = stats.series.map((point, i) => point.covered ? "" : `<rect x="${Math.max(left, x(i) - step / 2)}" y="${top}" width="${Math.min(step, width - right - Math.max(left, x(i) - step / 2))}" height="${height - top - bottom}" fill="url(#dd-gap)"/>`).join("");
  const segments = [];
  let segment = [];
  stats.series.forEach((point, i) => {
    if (point.covered) segment.push({ x: x(i), y: y(point.drawdown * 100) });
    else if (segment.length) { segments.push(segment); segment = []; }
  });
  if (segment.length) segments.push(segment);
  const areas = segments.map(points => {
    if (points.length === 1) return `<circle cx="${points[0].x}" cy="${points[0].y}" r="2.2" fill="#ef4444"/>`;
    const baseline = y(0);
    const poly = `${points[0].x},${baseline} ${points.map(p => `${p.x},${p.y}`).join(" ")} ${points.at(-1).x},${baseline}`;
    return `<polygon points="${poly}" fill="rgba(239,68,68,0.16)"/><polyline points="${points.map(p => `${p.x},${p.y}`).join(" ")}" fill="none" stroke="#ef4444" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
  }).join("");
  const grid = [0, low / 2, low].map(value => `<line class="chart-grid" x1="${left}" x2="${width - right}" y1="${y(value)}" y2="${y(value)}"/><text class="chart-label" x="${left - 8}" y="${y(value) + 3}" text-anchor="end">${value.toFixed(1)}%</text>`).join("");
  $("drawdown-chart").innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Max drawdown ${pct(stats.drawdown)}" preserveAspectRatio="none"><defs><pattern id="dd-gap" width="6" height="6" patternUnits="userSpaceOnUse"><path d="M0 6L6 0" stroke="#263040" stroke-width="1"/></pattern></defs>${gaps}${grid}<line class="chart-zero" x1="${left}" x2="${width - right}" y1="${y(0)}" y2="${y(0)}"/>${stats.closed.length ? areas : ""}</svg>`;
}

function renderDaily(stats) {
  const width = Math.max(260, $("daily-chart").clientWidth), height = 104, left = 8, right = 8, baseline = 46;
  const scale = 34 / Math.max(.001, ...stats.series.map(d => Math.abs(d.value)));
  const step = (width - left - right) / days;
  const bars = stats.series.map((point, i) => {
    if (!point.covered) return `<rect x="${left + i * step + step * .14}" y="10" width="${step * .72}" height="70" fill="url(#daily-gap)"><title>${point.date}: no data</title></rect>`;
    const barHeight = point.value ? Math.max(2, Math.abs(point.value) * scale) : 2;
    return `<rect x="${left + i * step + step * .14}" y="${point.value > 0 ? baseline - barHeight : baseline}" width="${step * .72}" height="${barHeight}" rx="1" fill="${point.value > 0 ? "#22c55e" : point.value < 0 ? "#ef4444" : "#263040"}"><title>${point.date}: ${point.count ? `${pct(point.value)} (${point.count}T)` : "0%"}</title></rect>`;
  }).join("");
  const labels = [0, Math.floor((days - 1) / 2), days - 1].map(i => `<text class="chart-label" x="${left + i * step}" y="97" text-anchor="${i === days - 1 ? "end" : "start"}">${date(`${stats.series[i].date}T12:00:00+08:00`)}</text>`).join("");
  $("daily-chart").innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Daily closed-trade returns" preserveAspectRatio="none"><defs><pattern id="daily-gap" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M0 5L5 0" stroke="#263040" stroke-width="1"/></pattern></defs><line x1="${left}" x2="${width - right}" y1="${baseline}" y2="${baseline}" stroke="#283242"/>${bars}${labels}</svg>`;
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
      <td>${g.takeProfitExits}/${g.stopLossExits}/${g.rebalanceExits}</td>
    </tr>`;
  }).join("");
  $("side-rows").innerHTML = rows;

  const total = stats.closed.length;
  const exitDefs = [
    ["take_profit", "Take-Profit", "positive-bar"],
    ["stop_loss", "Stop-Loss", "negative-bar"],
    ["rebalance", "Rebalance", "neutral-bar"],
    ["other", "Other", "muted-bar"],
  ];
  $("exit-bars").innerHTML = exitDefs
    .filter(([key]) => key !== "other" || stats.exits.other.count > 0)
    .map(([key, label, barCls]) => {
      const item = stats.exits[key];
      const share = total ? (item.count / total) * 100 : 0;
      return `<div class="exit-row">
        <div class="exit-row-head"><span>${label}</span><span><strong>${item.count}</strong> (${share.toFixed(0)}%) &middot; <em class="${tone(item.pnlSum)}">${pct(item.pnlSum)}</em></span></div>
        <div class="exit-track"><div class="exit-fill ${barCls}" style="width:${share.toFixed(1)}%"></div></div>
      </div>`;
    }).join("");

  const qItems = [
    ["Sortino", ratio(stats.sortino), tone(stats.sortino)],
    ["Ann. Vol", stats.annVol == null ? "--" : `${(stats.annVol * 100).toFixed(1)}%`, ""],
    ["Recovery", ratio(stats.recoveryFactor), tone(stats.recoveryFactor)],
    ["Avg Trade", pct(stats.avgReturn), tone(stats.avgReturn)],
    ["Best / Worst", `${pct(stats.bestTrade)} / ${pct(stats.worstTrade)}`, ""],
    ["Streaks", `${stats.maxWinStreak}W / ${stats.maxLossStreak}L`, ""],
    ["Exp Avg / Peak", stats.avgExposure == null ? "--" : `${stats.avgExposure.toFixed(2)}x / ${stats.peakExposure.toFixed(2)}x`, ""],
    ["Active Days", `${stats.activeDays}d`, ""],
  ];
  $("quality-stats").innerHTML = qItems.map(([k, v, cls]) => `<div><dt>${k}</dt><dd class="${cls}">${v}</dd></div>`).join("");
}

function reentryLabel(reentryType) {
  if (reentryType === "sl_reclaim") return "SL Reclaim 0.5x";
  if (reentryType === "trend_sl_rev") return "A9 Trend SL-Rev 0.5x";
  if (reentryType === "tp_fade") return "F12 TP Fade 1.50x";
  return reentryType ? String(reentryType).replaceAll("_", " ") : null;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function resolveShortOptionsSignal() {
  const liveSig = ledger?.position?.shortOptions;
  if (liveSig && liveSig.enabled) {
    return { signal: liveSig, isLive: true };
  }
  const snapSig = ws5Data?.latestSignal;
  if (snapSig && snapSig.enabled) {
    return { signal: snapSig, isLive: false };
  }
  return { signal: null, isLive: false };
}

function renderShortOptionsSummarySlot() {
  const ws5El = $("short-options");
  const longEl = $("long-options");
  const { signal: ws5 } = resolveShortOptionsSignal();
  if (ws5El) {
    if (!ws5 || !ws5.enabled) {
      ws5El.textContent = "--";
      ws5El.className = "";
    } else {
      const cm = ws5.contractMonth ?? "";
      const pAct = ws5.put?.action ?? "STANDBY";
      const cAct = ws5.call?.action ?? "STANDBY";
      const pK = ws5.put?.strike != null ? `${Number(ws5.put.strike).toLocaleString()}P` : "";
      const cK = ws5.call?.strike != null ? `${Number(ws5.call.strike).toLocaleString()}C` : "";
      const pT = ws5.put?.tier ? ` [T${ws5.put.tier} ${Number(ws5.put.sizeMult ?? 0).toFixed(2)}x]` : "";
      const cT = ws5.call?.tier ? ` [T${ws5.call.tier} ${Number(ws5.call.sizeMult ?? 0).toFixed(2)}x]` : "";
      const pStr = pAct === "SELL_PUT" ? `SELL ${pK}${pT}` : (pAct === "EXIT_CRASH_VETO" ? `PUT VETO (${pK || "--"})` : `Put ${pK || "--"} [Standby]`);
      const cStr = cAct === "SELL_CALL" ? `SELL ${cK}${cT}` : (cAct === "EXIT_RALLY_VETO" ? `CALL VETO (${cK || "--"})` : (cAct === "BLOCKED_MELTUP" ? `Call ${cK || "--"} [Blocked]` : `Call ${cK || "--"} [Standby]`));
      ws5El.textContent = `${cm ? `${cm} · ` : ""}${pStr} · ${cStr}`;
      const isVeto = pAct === "EXIT_CRASH_VETO" || cAct === "EXIT_RALLY_VETO";
      const isSell = pAct === "SELL_PUT" || cAct === "SELL_CALL";
      ws5El.className = isVeto ? "negative" : (isSell ? "positive" : "");
    }
  }
  if (longEl) {
    const lo = ws5?.longOptions ?? ws5Data?.latestSignal?.longOptions;
    if (!lo || !lo.enabled) {
      longEl.textContent = "--";
      longEl.className = "";
    } else {
      const lcm = lo.contractMonth ?? "";
      const lcAct = lo.call?.action ?? "STANDBY";
      const lpAct = lo.put?.action ?? "STANDBY";
      const lcK = lo.call?.strike != null ? `${Number(lo.call.strike).toLocaleString()}C` : "";
      const lpK = (lo.put?.longStrike != null && lo.put?.shortStrike != null)
        ? `${Number(lo.put.longStrike).toLocaleString()}/${Number(lo.put.shortStrike).toLocaleString()}P`
        : "";
      const lcStr = lcAct === "BUY_CALL"
        ? `BUY ${lcK} [0.35x]`
        : (lcAct === "BLOCKED_OVERBOUGHT" ? `Call ${lcK} [Overbgt]` : (lcAct === "EXIT_SIGNAL" ? `Call [Exit]` : `Call ${lcK} [Standby]`));
      const lpStr = lpAct === "BUY_PUT_SPREAD"
        ? `BUY ${lpK} [0.65x]`
        : (lpAct === "EXIT_RALLY_VETO" ? `Put Spr [Veto]` : (lpAct === "BLOCKED_MELTUP" ? `Put Spr [Blocked]` : `Put Spr [Standby]`));
      longEl.textContent = `${lcm ? `${lcm} · ` : ""}${lcStr} · ${lpStr}`;
      const isBuy = lcAct === "BUY_CALL" || lpAct === "BUY_PUT_SPREAD";
      longEl.className = isBuy ? "positive" : "";
    }
  }
}

function renderShortOptionsEquityChart(series) {
  const el = $("ws5-equity-chart");
  if (!el || !Array.isArray(series) || series.length < 2) return;
  const width = Math.max(280, el.clientWidth || 760);
  const height = 185;
  const left = 50, right = 12, top = 12, bottom = 24;
  const keys = [
    ["ws0", "#f59e0b", "1.3", "4 3"],
    ["ws5Base", "#94a3b8", "1.4", "3 2"],
    ["longV2a", "#38bdf8", "1.8", ""],
    ["ws5", "#22c55e", "2.0", ""],
    ["unifiedOpt", "#a855f7", "2.4", ""],
  ].filter(([k]) => series.some(pt => pt[k] != null && Number.isFinite(Number(pt[k]))));

  // Carry forward the last finite value for any missing/stale intraday field so curves never drop to 0%
  const resolvedSeries = new Map();
  const allVals = [0];
  for (const [k] of keys) {
    let lastVal = 0;
    const vals = series.map((pt, i) => {
      const raw = pt[k];
      const usePrev = i > 0 && (Boolean(pt.liveIntraday) || raw == null || !Number.isFinite(Number(raw)));
      if (!usePrev && raw != null && Number.isFinite(Number(raw))) {
        lastVal = Number(raw);
      }
      allVals.push(lastVal * 100);
      return lastVal;
    });
    resolvedSeries.set(k, vals);
  }
  let low = Math.min(...allVals);
  let high = Math.max(...allVals);
  const pad = Math.max((high - low) * 0.14, 0.4);
  low -= pad;
  high += pad;
  const n = series.length;
  const x = i => left + (i / (n - 1)) * (width - left - right);
  const y = v => top + ((high - v) / (high - low)) * (height - top - bottom);
  const zeroY = y(0);

  const grid = Array.from({ length: 5 }, (_, i) => {
    const v = low + ((high - low) * i) / 4;
    return `<line class="chart-grid" x1="${left}" x2="${width - right}" y1="${y(v)}" y2="${y(v)}"/><text class="chart-label" x="${left - 8}" y="${y(v) + 3}" text-anchor="end">${v.toFixed(1)}%</text>`;
  }).join("");

  const lines = keys.map(([k, color, sw, dash]) => {
    const vals = resolvedSeries.get(k) ?? [];
    const pts = vals.map((v, i) => `${x(i).toFixed(1)},${y(v * 100).toFixed(1)}`).join(" ");
    const dashAttr = dash ? ` stroke-dasharray="${dash}"` : "";
    if (k === "unifiedOpt") {
      const area = `${x(0).toFixed(1)},${zeroY.toFixed(1)} ${pts} ${x(n - 1).toFixed(1)},${zeroY.toFixed(1)}`;
      return `<polygon points="${area}" fill="url(#ws5-fill)"/><polyline points="${pts}" fill="none" stroke="${color}" stroke-width="${sw}"${dashAttr} vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
    }
    return `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="${sw}"${dashAttr} vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
  }).join("");

  const tickIdx = [0, Math.floor((n - 1) * 0.25), Math.floor((n - 1) * 0.5), Math.floor((n - 1) * 0.75), n - 1];
  const labels = [...new Set(tickIdx)].map(i => `<text class="chart-label" x="${x(i)}" y="${height - 6}" text-anchor="${i === 0 ? "start" : i === n - 1 ? "end" : "middle"}">${escape(series[i].date.slice(2, 7))}</text>`).join("");

  el.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="WS5-Tiered and Long_V2a_RP cumulative return" preserveAspectRatio="none"><defs><linearGradient id="ws5-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#a855f7" stop-opacity="0.16"/><stop offset="100%" stop-color="#a855f7" stop-opacity="0"/></linearGradient></defs>${grid}<line class="chart-zero" x1="${left}" x2="${width - right}" y1="${zeroY}" y2="${zeroY}"/>${lines}${labels}</svg>`;
}

function renderPayoffDiagram(sig, mode = ws5PayoffMode) {
  const el = $("ws5-payoff-diagram");
  const readout = $("ws5-payoff-readout");
  if (!el || !sig) return;

  const spot = Number(sig.spotRef ?? 22000);
  const kPut = Number(sig.put?.strike ?? Math.round((spot * 0.95) / 200) * 200);
  const wPut = Number(sig.put?.wingStrike ?? Math.round((kPut - spot * 0.08) / 200) * 200);
  const kCall = Number(sig.call?.strike ?? Math.round((spot * 1.04) / 200) * 200);
  const wCall = Number(sig.call?.wingStrike ?? Math.round((kCall + spot * 0.08) / 200) * 200);

  const avgPutCr = Number(ws5Data?.summary?.ws5?.avgPutCreditPts ?? 135);
  const avgCallCr = Number(ws5Data?.summary?.ws5?.avgCallCreditPts ?? 120);
  const wingCost = 14;
  const usePut = mode === "both" || mode === "put";
  const useCall = mode === "both" || mode === "call";

  const crNaked = (usePut ? avgPutCr : 0) + (useCall ? avgCallCr : 0);
  const crCapped = (usePut ? Math.max(avgPutCr - wingCost, 10) : 0) + (useCall ? Math.max(avgCallCr - wingCost, 10) : 0);

  const payoffNaked = s => {
    const pLoss = usePut ? Math.max(kPut - s, 0) : 0;
    const cLoss = useCall ? Math.max(s - kCall, 0) : 0;
    return crNaked - pLoss - cLoss;
  };
  const payoffCapped = s => {
    const pLoss = usePut ? (Math.max(kPut - s, 0) - Math.max(wPut - s, 0)) : 0;
    const cLoss = useCall ? (Math.max(s - kCall, 0) - Math.max(s - wCall, 0)) : 0;
    return crCapped - pLoss - cLoss;
  };

  const sMin = Math.floor((Math.min(wPut, spot * 0.85) - spot * 0.025) / 200) * 200;
  const sMax = Math.ceil((Math.max(wCall, spot * 1.15) + spot * 0.025) / 200) * 200;
  const steps = 160;
  const xs = Array.from({ length: steps + 1 }, (_, i) => sMin + ((sMax - sMin) * i) / steps);
  const yn = xs.map(payoffNaked);
  const yc = xs.map(payoffCapped);

  const minCap = Math.min(...yc);
  const yLow = Math.min(minCap * 1.22, -450);
  const yHigh = Math.max(crNaked * 2.15, 360);

  const width = Math.max(320, el.clientWidth || 640);
  const height = 228;
  const left = 54, right = 14, top = 26, bottom = 26;
  const sx = s => left + ((s - sMin) / (sMax - sMin)) * (width - left - right);
  const sy = v => top + ((yHigh - Math.max(yLow, Math.min(yHigh, v))) / (yHigh - yLow)) * (height - top - bottom);
  const zeroY = sy(0);

  const bePut = usePut ? kPut - crNaked : sMin;
  const beCall = useCall ? kCall + crNaked : sMax;

  const safeX1 = sx(Math.max(sMin, bePut));
  const safeX2 = sx(Math.min(sMax, beCall));
  const safeRect = safeX2 > safeX1
    ? `<rect x="${safeX1.toFixed(1)}" y="${top}" width="${(safeX2 - safeX1).toFixed(1)}" height="${(zeroY - top).toFixed(1)}" fill="rgba(34,197,94,0.09)"/>`
    : "";

  const lossLeft = usePut && safeX1 > left
    ? `<rect x="${left}" y="${zeroY.toFixed(1)}" width="${(safeX1 - left).toFixed(1)}" height="${(height - bottom - zeroY).toFixed(1)}" fill="rgba(239,68,68,0.06)"/>`
    : "";
  const lossRight = useCall && safeX2 < (width - right)
    ? `<rect x="${safeX2.toFixed(1)}" y="${zeroY.toFixed(1)}" width="${(width - right - safeX2).toFixed(1)}" height="${(height - bottom - zeroY).toFixed(1)}" fill="rgba(239,68,68,0.06)"/>`
    : "";

  const yTicks = [yLow, yLow / 2, 0, crNaked];
  const yGrid = yTicks.map(v => {
    const yy = sy(v);
    const lbl = v === 0 ? "0" : `${v > 0 ? "+" : ""}${Math.round(v)}`;
    return `<line class="chart-grid" x1="${left}" x2="${width - right}" y1="${yy.toFixed(1)}" y2="${yy.toFixed(1)}"/><text class="chart-label" x="${left - 7}" y="${(yy + 3).toFixed(1)}" text-anchor="end">${lbl}</text>`;
  }).join("");

  const ptsNaked = xs.map((s, i) => `${sx(s).toFixed(1)},${sy(yn[i]).toFixed(1)}`).join(" ");
  const ptsCapped = xs.map((s, i) => `${sx(s).toFixed(1)},${sy(yc[i]).toFixed(1)}`).join(" ");

  const markers = [];
  if (usePut) {
    markers.push({ s: wPut, color: "#94a3b8", label: `W ${wPut.toLocaleString()}P`, yOff: top + 12, dash: "2 3" });
    markers.push({ s: kPut, color: "#22c55e", label: `PUT ${kPut.toLocaleString()}P`, yOff: top - 8, dash: "4 3" });
  }
  markers.push({ s: spot, color: "#e7ecf3", label: `SPOT ${Math.round(spot).toLocaleString()}`, yOff: top - 8, dash: "2 2", isSpot: true });
  if (useCall) {
    markers.push({ s: kCall, color: "#38bdf8", label: `CALL ${kCall.toLocaleString()}C`, yOff: top - 8, dash: "4 3" });
    markers.push({ s: wCall, color: "#94a3b8", label: `W ${wCall.toLocaleString()}C`, yOff: top + 12, dash: "2 3" });
  }

  const markerSvg = markers.map(m => {
    const mx = sx(m.s);
    const dot = m.isSpot
      ? `<circle cx="${mx.toFixed(1)}" cy="${sy(payoffCapped(spot)).toFixed(1)}" r="4" fill="#22c55e" stroke="#e7ecf3" stroke-width="1.5"/>`
      : "";
    return `<line x1="${mx.toFixed(1)}" x2="${mx.toFixed(1)}" y1="${top}" y2="${height - bottom}" stroke="${m.color}" stroke-opacity="${m.isSpot ? "0.7" : "0.55"}" stroke-width="${m.isSpot ? "1.3" : "1.1"}" stroke-dasharray="${m.dash}"/>
      <text x="${mx.toFixed(1)}" y="${m.yOff}" fill="${m.color}" font-family="var(--font-mono)" font-size="9.5" font-weight="${m.isSpot ? "600" : "500"}" text-anchor="middle">${escape(m.label)}</text>${dot}`;
  }).join("");

  const xTicks = [...new Set([sMin, Math.round((sMin + spot) / 400) * 200, Math.round(spot / 200) * 200, Math.round((sMax + spot) / 400) * 200, sMax])];
  const xLabels = xTicks.map((s, idx) => `<text class="chart-label" x="${sx(s).toFixed(1)}" y="${height - 7}" text-anchor="${idx === 0 ? "start" : idx === xTicks.length - 1 ? "end" : "middle"}">${s.toLocaleString()}</text>`).join("");

  const subEl = $("ws5-payoff-sub");
  if (subEl) {
    const rangeTxt = mode === "both"
      ? `Safe Zone ${Math.round(bePut).toLocaleString()} – ${Math.round(beCall).toLocaleString()} · Est. Credit +${Math.round(crNaked)} pts (WS6 +${Math.round(crCapped)} pts)`
      : mode === "put"
        ? `SP4 Put BE ${Math.round(bePut).toLocaleString()} (−${((1 - bePut / spot) * 100).toFixed(1)}%) · Est. Credit +${Math.round(crNaked)} pts · Wing ${wPut.toLocaleString()}P`
        : `SC_D4 Call BE ${Math.round(beCall).toLocaleString()} (+${((beCall / spot - 1) * 100).toFixed(1)}%) · Est. Credit +${Math.round(crNaked)} pts · Wing ${wCall.toLocaleString()}C`;
    subEl.textContent = rangeTxt;
  }

  el.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="WS5 and WS6 expiry payoff profile" preserveAspectRatio="none">
    ${safeRect}${lossLeft}${lossRight}${yGrid}
    <line class="chart-zero" x1="${left}" x2="${width - right}" y1="${zeroY.toFixed(1)}" y2="${zeroY.toFixed(1)}"/>
    <polyline points="${ptsNaked}" fill="none" stroke="#f59e0b" stroke-width="1.5" stroke-dasharray="5 3" stroke-linejoin="round"/>
    <polyline points="${ptsCapped}" fill="none" stroke="#22c55e" stroke-width="2.2" stroke-linejoin="round"/>
    ${markerSvg}${xLabels}
    <line id="ws5-hover-line" x1="0" x2="0" y1="${top}" y2="${height - bottom}" stroke="#e7ecf3" stroke-width="1" stroke-dasharray="2 2" opacity="0"/>
    <circle id="ws5-hover-dot" cx="0" cy="0" r="3.5" fill="#38bdf8" stroke="#0b0e12" stroke-width="1.2" opacity="0"/>
  </svg>`;

  const defaultReadout = () => {
    if (!readout) return;
    readout.innerHTML = `<span>At Spot <strong>${Math.round(spot).toLocaleString()}</strong> · <strong class="positive">SAFE PROFIT ZONE</strong></span>`
      + `<span>WS5 Naked: <strong class="positive">+${Math.round(crNaked)} pts (+${((crNaked / spot) * 100).toFixed(2)}%)</strong> · WS6 Capped: <strong class="positive">+${Math.round(crCapped)} pts (+${((crCapped / spot) * 100).toFixed(2)}%)</strong></span>`;
  };
  defaultReadout();

  const svg = el.querySelector("svg");
  const hLine = el.querySelector("#ws5-hover-line");
  const hDot = el.querySelector("#ws5-hover-dot");
  if (svg && hLine && hDot && readout) {
    svg.addEventListener("pointermove", evt => {
      const rect = svg.getBoundingClientRect();
      const px = ((evt.clientX - rect.left) / Math.max(rect.width, 1)) * width;
      const clampedX = Math.max(left, Math.min(width - right, px));
      const sVal = sMin + ((clampedX - left) / (width - left - right)) * (sMax - sMin);
      const pN = payoffNaked(sVal);
      const pC = payoffCapped(sVal);
      const movePct = ((sVal / spot) - 1) * 100;
      const zone = (usePut && sVal < wPut) || (useCall && sVal > wCall)
        ? { lbl: "WS6 WING CAPPED", cls: "negative" }
        : (usePut && sVal < kPut) || (useCall && sVal > kCall)
          ? { lbl: pC >= 0 ? "ITM BUFFER" : "LOSS ZONE", cls: pC >= 0 ? "" : "negative" }
          : { lbl: "MAX PROFIT ZONE", cls: "positive" };
      hLine.setAttribute("x1", clampedX.toFixed(1));
      hLine.setAttribute("x2", clampedX.toFixed(1));
      hLine.setAttribute("opacity", "0.75");
      hDot.setAttribute("cx", clampedX.toFixed(1));
      hDot.setAttribute("cy", sy(pC).toFixed(1));
      hDot.setAttribute("opacity", "1");
      readout.innerHTML = `<span>HSI <strong>${Math.round(sVal).toLocaleString()}</strong> (${movePct >= 0 ? "+" : ""}${movePct.toFixed(1)}%) · <strong class="${zone.cls}">${zone.lbl}</strong></span>`
        + `<span>WS5: <strong class="${tone(pN)}">${pN >= 0 ? "+" : ""}${Math.round(pN)} pts (${pct(pN / spot)})</strong> · WS6: <strong class="${tone(pC)}">${pC >= 0 ? "+" : ""}${Math.round(pC)} pts (${pct(pC / spot)})</strong></span>`;
    });
    svg.addEventListener("pointerleave", () => {
      hLine.setAttribute("opacity", "0");
      hDot.setAttribute("opacity", "0");
      defaultReadout();
    });
  }
}

function renderSignalGauges(sig) {
  const el = $("ws5-gauges-diagram");
  if (!el || !sig) return;

  const put = sig.put ?? {};
  const call = sig.call ?? {};
  const lo = sig.longOptions ?? ws5Data?.latestSignal?.longOptions ?? {};
  const lp = lo.put ?? {};
  const lc = lo.call ?? {};
  const pScore = Number(put.score ?? 0);
  const cScore = Number(call.score ?? 0);
  const c3Fam = call.score3Fam != null ? Number(call.score3Fam) : null;
  const lpScore = Number(lp.score ?? 0);
  const fP6 = Number(sig.fP6 ?? 0);
  const comp = put.components ?? {};
  const lpComp = lp.components ?? {};

  const scoreGaugeSvg = (val, thr, minV, maxV, activeColor, zoneLabel, extraMark = null, tier2Thr = null) => {
    const w = 360, h = 34, padL = 8, padR = 8, trackY = 14, trackH = 8;
    const tx = v => padL + ((Math.max(minV, Math.min(maxV, v)) - minV) / (maxV - minV)) * (w - padL - padR);
    const thrX = tx(thr);
    const valX = tx(val);
    const zeroX = tx(0);
    const hit = val > thr;
    const t2Svg = tier2Thr != null
      ? (() => {
        const t2X = tx(tier2Thr);
        return `<rect x="${t2X.toFixed(1)}" y="${trackY}" width="${(w - padR - t2X).toFixed(1)}" height="${trackH}" rx="3" fill="${activeColor}" fill-opacity="0.48"/>`
          + `<line x1="${t2X.toFixed(1)}" x2="${t2X.toFixed(1)}" y1="${trackY - 4}" y2="${trackY + trackH + 4}" stroke="#f59e0b" stroke-width="1.5" stroke-dasharray="2 2"/>`
          + `<text x="${(t2X + 3).toFixed(1)}" y="9" fill="#f59e0b" font-family="var(--font-mono)" font-size="8.0">T2&gt;+${tier2Thr.toFixed(2)} (1.5x)</text>`;
      })()
      : "";
    const extraSvg = extraMark != null
      ? `<circle cx="${tx(extraMark).toFixed(1)}" cy="${trackY + trackH / 2}" r="3" fill="none" stroke="#94a3b8" stroke-width="1.4"><title>3-Fam Confirm: ${extraMark >= 0 ? "+" : ""}${extraMark.toFixed(2)}</title></circle>`
      : "";
    return `<svg class="ws5-gauge-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
      <rect x="${padL}" y="${trackY}" width="${w - padL - padR}" height="${trackH}" rx="4" fill="#1e2736"/>
      <rect x="${thrX.toFixed(1)}" y="${trackY}" width="${(w - padR - thrX).toFixed(1)}" height="${trackH}" rx="3" fill="${activeColor}" fill-opacity="0.22"/>
      ${t2Svg}
      <line x1="${zeroX.toFixed(1)}" x2="${zeroX.toFixed(1)}" y1="${trackY - 2}" y2="${trackY + trackH + 2}" stroke="#475569" stroke-width="1"/>
      <line x1="${thrX.toFixed(1)}" x2="${thrX.toFixed(1)}" y1="${trackY - 4}" y2="${trackY + trackH + 4}" stroke="${activeColor}" stroke-width="1.5" stroke-dasharray="2 2"/>
      <text x="${(thrX + 3).toFixed(1)}" y="9" fill="${activeColor}" font-family="var(--font-mono)" font-size="8.0">${escape(zoneLabel)}</text>
      <text x="${padL}" y="33" fill="#64748b" font-family="var(--font-mono)" font-size="8.5">${minV.toFixed(1)}</text>
      <text x="${zeroX.toFixed(1)}" y="33" fill="#64748b" font-family="var(--font-mono)" font-size="8.5" text-anchor="middle">0</text>
      <text x="${w - padR}" y="33" fill="#64748b" font-family="var(--font-mono)" font-size="8.5" text-anchor="end">+${maxV.toFixed(1)}</text>
      ${extraSvg}
      <circle cx="${valX.toFixed(1)}" cy="${trackY + trackH / 2}" r="5.5" fill="${hit ? activeColor : "#e7ecf3"}" stroke="#0b0e12" stroke-width="1.6"/>
    </svg>`;
  };

  const vetoRailSvg = () => {
    const w = 360, h = 38, padL = 8, padR = 8, trackY = 15, trackH = 9;
    const minV = -1.5, maxV = 1.5;
    const tx = v => padL + ((Math.max(minV, Math.min(maxV, v)) - minV) / (maxV - minV)) * (w - padL - padR);
    const xCrash = tx(-0.75);
    const xNoMelt = tx(0.50);
    const xRally = tx(0.60);
    const xVal = tx(fP6);
    const pinColor = (fP6 < -0.75 || fP6 > 0.60) ? "#ef4444" : (fP6 > 0.50 ? "#f59e0b" : "#22c55e");
    return `<svg class="ws5-gauge-svg" style="height:38px" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
      <rect x="${padL}" y="${trackY}" width="${(xCrash - padL).toFixed(1)}" height="${trackH}" rx="3" fill="rgba(239,68,68,0.34)"/>
      <rect x="${xCrash.toFixed(1)}" y="${trackY}" width="${(xNoMelt - xCrash).toFixed(1)}" height="${trackH}" fill="rgba(34,197,94,0.22)"/>
      <rect x="${xNoMelt.toFixed(1)}" y="${trackY}" width="${(xRally - xNoMelt).toFixed(1)}" height="${trackH}" fill="rgba(245,158,11,0.45)"/>
      <rect x="${xRally.toFixed(1)}" y="${trackY}" width="${(w - padR - xRally).toFixed(1)}" height="${trackH}" rx="3" fill="rgba(168,85,247,0.38)"/>
      <line x1="${xCrash.toFixed(1)}" x2="${xCrash.toFixed(1)}" y1="${trackY - 3}" y2="${trackY + trackH + 3}" stroke="#ef4444" stroke-width="1.3"/>
      <line x1="${xNoMelt.toFixed(1)}" x2="${xNoMelt.toFixed(1)}" y1="${trackY - 3}" y2="${trackY + trackH + 3}" stroke="#f59e0b" stroke-width="1.3"/>
      <line x1="${xRally.toFixed(1)}" x2="${xRally.toFixed(1)}" y1="${trackY - 3}" y2="${trackY + trackH + 3}" stroke="#ef4444" stroke-width="1.3"/>
      <text x="${padL + 2}" y="10" fill="#ef4444" font-family="var(--font-mono)" font-size="8.0">PUT VETO &lt;-0.75</text>
      <text x="${((xCrash + xNoMelt) / 2).toFixed(1)}" y="10" fill="#22c55e" font-family="var(--font-mono)" font-size="8.0" text-anchor="middle">SHORT SAFE ZONE</text>
      <text x="${w - padR - 2}" y="10" fill="#c084fc" font-family="var(--font-mono)" font-size="8.0" text-anchor="end">VETO / BUY CALL &gt;+0.50</text>
      <text x="${xCrash.toFixed(1)}" y="36" fill="#94a3b8" font-family="var(--font-mono)" font-size="8.2" text-anchor="middle">-0.75</text>
      <text x="${tx(0).toFixed(1)}" y="36" fill="#64748b" font-family="var(--font-mono)" font-size="8.2" text-anchor="middle">0.00</text>
      <text x="${xNoMelt.toFixed(1)}" y="36" fill="#f59e0b" font-family="var(--font-mono)" font-size="8.2" text-anchor="middle">+0.50</text>
      <polygon points="${xVal.toFixed(1)},${trackY - 2} ${(xVal + 5.5).toFixed(1)},${trackY + trackH / 2} ${xVal.toFixed(1)},${trackY + trackH + 2} ${(xVal - 5.5).toFixed(1)},${trackY + trackH / 2}" fill="${pinColor}" stroke="#0b0e12" stroke-width="1.4"/>
    </svg>`;
  };

  const fmtS = v => v == null || !Number.isFinite(Number(v)) ? "--" : `${Number(v) >= 0 ? "+" : ""}${Number(v).toFixed(2)}`;
  const pillarChips = [
    ["Opt", comp.z_opt],
    ["Px", comp.z_px],
    ["CDRF", comp.z_cdrf],
    ["CBBC", comp.z_cbbc],
  ].map(([lbl, v]) => `<div class="ws5-pillar-chip"><span>${lbl}</span><strong class="${Number(v) > 0 ? "positive" : Number(v) < 0 ? "negative" : ""}">${fmtS(v)}</strong></div>`).join("");

  const lpChips = [
    ["Px", lpComp.z_px],
    ["CBBC", lpComp.z_cbbc],
    ["OptFlow", lpComp.z_opt],
    ["3F<0.5", c3Fam],
  ].map(([lbl, v]) => `<div class="ws5-pillar-chip"><span>${lbl}</span><strong class="${lbl === "3F<0.5" ? (Number(v) < 0.5 ? "positive" : "negative") : (Number(v) > 0 ? "positive" : Number(v) < 0 ? "negative" : "")}">${fmtS(v)}</strong></div>`).join("");

  const vetoStatus = fP6 < -0.75
    ? '<span class="negative">PUT CRASH VETO</span>'
    : fP6 > 0.60
      ? (lc.action === "BUY_CALL" ? '<span style="color:#c084fc">CALL VETO · LC_V1 BUY CALL</span>' : '<span class="negative">CALL RALLY VETO</span>')
      : fP6 > 0.50
        ? (lc.action === "BUY_CALL" ? '<span style="color:#c084fc">MELT-UP BLK · LC_V1 BUY CALL</span>' : '<span style="color:var(--amber)">CALL MELT-UP BLOCK</span>')
        : '<span class="positive">ALL CLEAR</span>';

  const pTierTxt = put.tier ? ` · T${put.tier} (${Number(put.sizeMult ?? 0).toFixed(2)}x)` : "";
  const cTierTxt = call.tier ? ` · T${call.tier} (${Number(call.sizeMult ?? 0).toFixed(2)}x)` : "";

  el.innerHTML = `
    <div class="ws5-gauge-item">
      <div class="ws5-gauge-row"><strong>SP4 Put Fear (0.75x / 1.50x)</strong><span>${fmtS(pScore)} / +0.35 · <strong>${escape((put.action ?? "STANDBY").replaceAll("_", " "))}${pTierTxt}</strong></span></div>
      ${scoreGaugeSvg(pScore, 0.35, -2.0, 2.0, "#22c55e", "T1>+0.35", null, 1.25)}
      <div class="ws5-pillar-chips">${pillarChips}</div>
    </div>
    <div class="ws5-gauge-item">
      <div class="ws5-gauge-row"><strong>SC_D4 Call Bull (0.75x / 1.50x)</strong><span>${fmtS(cScore)} / +0.35 · <strong>${escape((call.action ?? "STANDBY").replaceAll("_", " "))}${cTierTxt}</strong></span></div>
      ${scoreGaugeSvg(cScore, 0.35, -2.0, 2.0, "#38bdf8", "T1>+0.35", c3Fam, 0.75)}
    </div>
    <div class="ws5-gauge-item">
      <div class="ws5-gauge-row"><strong>LP_N2 Buy Put Flow (0.65x)</strong><span>${fmtS(lpScore)} / +0.50 · <strong>${escape((lp.action ?? "STANDBY").replaceAll("_", " "))}</strong></span></div>
      ${scoreGaugeSvg(lpScore, 0.50, -2.0, 2.0, "#a855f7", "BUY PUT SPR > +0.50")}
      <div class="ws5-pillar-chips">${lpChips}</div>
    </div>
    <div class="ws5-gauge-item">
      <div class="ws5-gauge-row"><strong>CDRF f_p6 Directional Guard Rail</strong><span>f_p6 ${fmtS(fP6)}x · ${vetoStatus}</span></div>
      ${vetoRailSvg()}
    </div>
  `;
}

function renderStrikeTimeline(series, trades) {
  const el = $("ws5-strike-timeline");
  if (!el || !Array.isArray(series) || series.length < 2) return;
  const validSeries = series.filter(d => d.close != null && Number.isFinite(Number(d.close)));
  if (validSeries.length < 2) return;

  const dateToIdx = new Map(validSeries.map((d, i) => [d.date, i]));
  const nearestIdx = targetDate => {
    if (dateToIdx.has(targetDate)) return dateToIdx.get(targetDate);
    let best = 0;
    for (let i = 0; i < validSeries.length; i++) {
      if (validSeries[i].date <= targetDate) best = i;
      else break;
    }
    return best;
  };

  const prices = validSeries.map(d => Number(d.close));
  const tradeStrikes = (trades ?? []).map(t => Number(t.strike)).filter(Number.isFinite);
  let low = Math.min(...prices, ...tradeStrikes);
  let high = Math.max(...prices, ...tradeStrikes);
  const pad = Math.max((high - low) * 0.08, 400);
  low -= pad;
  high += pad;

  const width = Math.max(320, el.clientWidth || 1000);
  const height = 215;
  const left = 54, right = 12, top = 12, bottom = 24;
  const n = validSeries.length;
  const sx = i => left + (i / (n - 1)) * (width - left - right);
  const sy = p => top + ((high - p) / (high - low)) * (height - top - bottom);

  const yGrid = Array.from({ length: 5 }, (_, i) => {
    const v = low + ((high - low) * i) / 4;
    const yy = sy(v);
    return `<line class="chart-grid" x1="${left}" x2="${width - right}" y1="${yy.toFixed(1)}" y2="${yy.toFixed(1)}"/><text class="chart-label" x="${left - 7}" y="${(yy + 3).toFixed(1)}" text-anchor="end">${Math.round(v).toLocaleString()}</text>`;
  }).join("");

  const hsiPts = validSeries.map((d, i) => `${sx(i).toFixed(1)},${sy(Number(d.close)).toFixed(1)}`).join(" ");

  const barsSvg = (trades ?? []).map(t => {
    const i1 = nearestIdx(t.entryDate);
    const i2 = Math.max(i1 + 1, nearestIdx(t.exitDate));
    const x1 = sx(i1);
    const x2 = Math.min(width - right, sx(i2));
    const yk = sy(Number(t.strike));
    const ySpot = sy(Number(t.spotEntry));
    const win = Number(t.pnlPts) >= 0;
    const isPut = t.leg === "PUT";
    const col = win ? (isPut ? "#22c55e" : "#38bdf8") : "#ef4444";
    const fillCol = win ? (isPut ? "rgba(34,197,94,0.09)" : "rgba(56,189,248,0.09)") : "rgba(239,68,68,0.14)";
    const bandY = Math.min(yk, ySpot);
    const bandH = Math.max(2, Math.abs(yk - ySpot));
    const tip = `${t.model} ${t.contractMonth} ${Number(t.strike).toLocaleString()}${isPut ? "P" : "C"} | ${t.entryDate} -> ${t.exitDate} (${t.holdDays}d) | Cr ${Number(t.creditPts).toFixed(1)} -> ${Number(t.exitMark).toFixed(1)} | PnL ${t.pnlPts >= 0 ? "+" : ""}${Number(t.pnlPts).toFixed(1)} pts (${pct(t.retNotional)}) [${t.reason}]`;
    return `<g>
      <title>${escape(tip)}</title>
      <rect x="${x1.toFixed(1)}" y="${bandY.toFixed(1)}" width="${Math.max(3, x2 - x1).toFixed(1)}" height="${bandH.toFixed(1)}" fill="${fillCol}"/>
      <line x1="${x1.toFixed(1)}" x2="${Math.max(x1 + 3, x2).toFixed(1)}" y1="${yk.toFixed(1)}" y2="${yk.toFixed(1)}" stroke="${col}" stroke-width="2.4" stroke-linecap="round"/>
      <circle cx="${x1.toFixed(1)}" cy="${yk.toFixed(1)}" r="2.2" fill="${col}"/>
    </g>`;
  }).join("");

  const tickIdx = [0, Math.floor((n - 1) * 0.25), Math.floor((n - 1) * 0.5), Math.floor((n - 1) * 0.75), n - 1];
  const xLabels = [...new Set(tickIdx)].map(i => `<text class="chart-label" x="${sx(i).toFixed(1)}" y="${height - 6}" text-anchor="${i === 0 ? "start" : i === n - 1 ? "end" : "middle"}">${escape(validSeries[i].date.slice(2, 7))}</text>`).join("");

  el.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Historical HSI price and sold option strikes" preserveAspectRatio="none">
    ${yGrid}
    ${barsSvg}
    <polyline points="${hsiPts}" fill="none" stroke="#e2e8f0" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
    ${xLabels}
  </svg>`;
}

function renderShortOptions() {
  const section = $("short-options-section");
  if (!section) return;
  const { signal: sig, isLive } = resolveShortOptionsSignal();
  if (!sig && !ws5Data) {
    section.hidden = true;
    return;
  }
  section.hidden = false;

  const badge = $("ws5-mode-badge");
  const longBadge = $("long-mode-badge");
  const srcTag = $("ws5-source-tag");
  const meta = $("ws5-meta");
  const modeStr = sig?.overallMode ?? "STANDBY (Cash)";
  const pAct = sig?.put?.action ?? "STANDBY";
  const cAct = sig?.call?.action ?? "STANDBY";
  const isVeto = pAct === "EXIT_CRASH_VETO" || cAct === "EXIT_RALLY_VETO";
  const isSell = pAct === "SELL_PUT" || cAct === "SELL_CALL";
  const lo = sig?.longOptions ?? ws5Data?.latestSignal?.longOptions ?? null;
  const lcAct = lo?.call?.action ?? "STANDBY";
  const lpAct = lo?.put?.action ?? "STANDBY";
  const isLongBuy = lcAct === "BUY_CALL" || lpAct === "BUY_PUT_SPREAD";

  if (badge) {
    badge.textContent = modeStr;
    badge.className = `badge ${isVeto ? "short" : (isSell ? "long" : "neutral")}`;
  }
  if (longBadge) {
    longBadge.textContent = lo?.overallMode ? `LONG: ${lo.overallMode}` : "LONG STANDBY";
    longBadge.className = `badge ${isLongBuy ? "longopt" : "neutral"}`;
  }
  if (srcTag) {
    srcTag.textContent = isLive ? "LIVE SIGNAL" : `SNAPSHOT ${sig?.sessionDate ?? ""}`;
  }
  if (meta) {
    const cm = sig?.contractMonth ?? "--";
    const dte = sig?.dteTd != null ? `${sig.dteTd}d DTE` : "--";
    const lcm = lo?.contractMonth ? `Long ${lo.contractMonth} (${lo.dteTd ?? "--"}d)` : "";
    const spot = sig?.spotRef != null ? `HSI ${Number(sig.spotRef).toLocaleString("en-HK", { maximumFractionDigits: 0 })}` : "";
    const fp6 = sig?.fP6 != null ? `f_p6 ${Number(sig.fP6) >= 0 ? "+" : ""}${Number(sig.fP6).toFixed(2)}x` : "";
    const shortMult = sig?.optAllocMult ?? ws5Data?.latestAllocation?.wShortOpt ?? ws5Data?.latestAllocation?.wOpt ?? null;
    const longMult = sig?.longOptAllocMult ?? sig?.longOptions?.optAllocMult ?? ws5Data?.latestAllocation?.wLongOpt ?? shortMult;
    const allocChip = shortMult != null && (Math.abs(Number(shortMult) - 1.0) > 1e-3 || (longMult != null && Math.abs(Number(longMult) - 1.0) > 1e-3))
      ? `3-Slv RP Short ${Number(shortMult).toFixed(2)}x · Long ${Number(longMult ?? shortMult).toFixed(2)}x`
      : "";
    meta.textContent = [`Short ${cm} (${dte})`, lcm, spot, fp6, allocChip, "WS5-Tiered + Long_V2a_RP"].filter(Boolean).join(" · ");
  }

  // Render Interactive Expiry Payoff & Signal Trigger Diagrams
  if (sig) {
    renderPayoffDiagram(sig, ws5PayoffMode);
    renderSignalGauges(sig);
  }

  // Render Short (WS5-Tiered) & Long (Long_V2a_RP) Advisory Leg Cards
  const legsBox = $("ws5-legs");
  if (legsBox && sig) {
    const put = sig.put ?? {};
    const call = sig.call ?? {};
    const lc = lo?.call ?? {};
    const lp = lo?.put ?? {};
    const pCardCls = pAct === "SELL_PUT" ? "signal-active" : (pAct === "EXIT_CRASH_VETO" ? "signal-veto" : "");
    const cCardCls = cAct === "SELL_CALL" ? "signal-active" : (cAct === "EXIT_RALLY_VETO" ? "signal-veto" : "");
    const lcCardCls = lcAct === "BUY_CALL" ? "signal-buy" : "";
    const lpCardCls = lpAct === "BUY_PUT_SPREAD" ? "signal-buy" : (lpAct === "EXIT_RALLY_VETO" ? "signal-veto" : "");
    const pBadgeCls = pAct === "SELL_PUT" ? "put" : (pAct === "EXIT_CRASH_VETO" ? "short" : "neutral");
    const cBadgeCls = cAct === "SELL_CALL" ? "call" : (cAct === "EXIT_RALLY_VETO" ? "short" : "neutral");
    const lcBadgeCls = lcAct === "BUY_CALL" ? "longopt" : "neutral";
    const lpBadgeCls = lpAct === "BUY_PUT_SPREAD" ? "longopt" : (lpAct === "EXIT_RALLY_VETO" ? "short" : "neutral");
    const fmtSigned = v => v == null || !Number.isFinite(Number(v)) ? "--" : `${Number(v) >= 0 ? "+" : ""}${Number(v).toFixed(2)}`;
    const fmtStrike = (k, suf) => k != null ? `${Number(k).toLocaleString()}${suf}` : "--";
    const comp = put.components ?? {};
    const lpComp = lp.components ?? {};
    const compLine = comp.z_opt != null
      ? `Opt ${fmtSigned(comp.z_opt)} · Px ${fmtSigned(comp.z_px)} · CDRF ${fmtSigned(comp.z_cdrf)} · CBBC ${fmtSigned(comp.z_cbbc)}`
      : "4-Family Fear Score (HSIO IV/Skew + Pullback + CDRF Tail + CBBC)";
    const lpCompLine = lpComp.z_px != null
      ? `Px ${fmtSigned(lpComp.z_px)} · CBBC ${fmtSigned(lpComp.z_cbbc)} · OptFlow ${fmtSigned(lpComp.z_opt)} · Hold ≤10d or exit f_p6 > +0.60`
      : "3-Family Flow & Skew Score · Hold ≤10d or exit f_p6 > +0.60";

    const spotVal = sig.spotRef != null ? Number(sig.spotRef) : null;
    const strikeDist = k => {
      if (k == null || spotVal == null || spotVal <= 0) return "";
      const diff = Number(k) - spotVal;
      const pctD = (diff / spotVal) * 100;
      return ` (${diff >= 0 ? "+" : ""}${Math.round(diff).toLocaleString()} pts / ${pctD >= 0 ? "+" : ""}${pctD.toFixed(1)}%)`;
    };
    const pTierLabel = put.tier ? `Tier ${put.tier} (${Number(put.sizeMult ?? 0).toFixed(2)}x)` : "T1 0.75x / T2 1.50x (>+1.25)";
    const cTierLabel = call.tier ? `Tier ${call.tier} (${Number(call.sizeMult ?? 0).toFixed(2)}x)` : "T1 0.75x / T2 1.50x (>+0.75)";
    const longCm = lo?.contractMonth ?? "--";

    legsBox.innerHTML = `
      <article class="ws5-leg-card ${pCardCls}">
        <div class="ws5-leg-head">
          <strong>SHORT Put · SP4 (&minus;5%) · ${fmtStrike(put.strike, "P")}</strong>
          <span class="badge ${pBadgeCls}">${escape(pAct.replaceAll("_", " "))}</span>
        </div>
        <dl class="ws5-leg-kv">
          <div><dt>Short Strike</dt><dd>${fmtStrike(put.strike, "P")}${escape(strikeDist(put.strike))}</dd></div>
          <div><dt>4-Fam Fear / Tier</dt><dd class="${Number(put.score) > 0.35 ? "positive" : ""}">${fmtSigned(put.score)} · ${escape(pTierLabel)}</dd></div>
          <div><dt>WS6 Tail Wing</dt><dd>${fmtStrike(put.wingStrike, "P")} (&minus;13% cap · ${escape(sig.contractMonth ?? "--")})</dd></div>
          <div><dt>CDRF Crash Veto</dt><dd class="${put.crashVeto ? "negative" : "positive"}">${put.crashVeto ? "TRIGGERED (&lt; -0.75)" : "OK (f_p6 &ge; -0.75)"}</dd></div>
        </dl>
        <div class="ws5-leg-sub">${escape(compLine)}</div>
      </article>
      <article class="ws5-leg-card ${cCardCls}">
        <div class="ws5-leg-head">
          <strong>SHORT Call · SC_D4 (+4%) · ${fmtStrike(call.strike, "C")}</strong>
          <span class="badge ${cBadgeCls}">${escape(cAct.replaceAll("_", " "))}</span>
        </div>
        <dl class="ws5-leg-kv">
          <div><dt>Short Strike</dt><dd>${fmtStrike(call.strike, "C")}${escape(strikeDist(call.strike))}</dd></div>
          <div><dt>CBBC Bull / Tier</dt><dd class="${Number(call.score) > 0.35 ? "positive" : ""}">${fmtSigned(call.score)} · ${escape(cTierLabel)}</dd></div>
          <div><dt>WS6 Tail Wing</dt><dd>${fmtStrike(call.wingStrike, "C")} (+12% cap · ${escape(sig.contractMonth ?? "--")})</dd></div>
          <div><dt>CDRF Rally Guard</dt><dd class="${call.rallyVeto ? "negative" : "positive"}">${call.rallyVeto ? "VETO (&gt; +0.60)" : (call.nomeltOk === false ? "BLOCKED (&gt; +0.50)" : "OK (f_p6 &le; +0.50)")}</dd></div>
        </dl>
        <div class="ws5-leg-sub">3-Family Confirm (SC_A4): ${fmtSigned(call.score3Fam)} · Hold to expiry unless Rally Veto fires</div>
      </article>
      <article class="ws5-leg-card ${lcCardCls}">
        <div class="ws5-leg-head">
          <strong>BUY Call · LC_V1 (ATM · 0.35x) · ${fmtStrike(lc.strike, "C")}</strong>
          <span class="badge ${lcBadgeCls}">${escape(lcAct.replaceAll("_", " "))}</span>
        </div>
        <dl class="ws5-leg-kv">
          <div><dt>Target Contract</dt><dd>${escape(longCm)} ${fmtStrike(lc.strike, "C")} (${lo?.dteTd ?? "--"}d DTE)</dd></div>
          <div><dt>CDRF Breakout</dt><dd class="${Number(sig.fP6) > 0.50 ? "positive" : ""}">f_p6 ${fmtSigned(sig.fP6)}x (thr &gt; +0.50)</dd></div>
          <div><dt>Anti-Overbought</dt><dd class="${Number(lc.scoreSc) < 0.50 ? "positive" : "negative"}">3-Fam ${fmtSigned(lc.scoreSc)} (&lt; +0.50 req.)</dd></div>
          <div><dt>Bracket Rules</dt><dd>TP +80% · SL &minus;45% · ex f_p6 &lt; 0</dd></div>
        </dl>
        <div class="ws5-leg-sub">Turns Call Rally Veto into offensive ATM Call · Max hold 15d · Roll DTE ≤ 2 (prompt lag=1)</div>
      </article>
      <article class="ws5-leg-card ${lpCardCls}">
        <div class="ws5-leg-head">
          <strong>BUY Put Spread · LP_N2 (0.65x) · ${fmtStrike(lp.longStrike, "P")}/${fmtStrike(lp.shortStrike, "P")}</strong>
          <span class="badge ${lpBadgeCls}">${escape(lpAct.replaceAll("_", " "))}</span>
        </div>
        <dl class="ws5-leg-kv">
          <div><dt>Debit Spread</dt><dd>${escape(longCm)} Long ${fmtStrike(lp.longStrike, "P")} / Short ${fmtStrike(lp.shortStrike, "P")}</dd></div>
          <div><dt>3-Fam Flow Score</dt><dd class="${Number(lp.score) > 0.50 ? "positive" : ""}">${fmtSigned(lp.score)} (thr &gt; +0.50)</dd></div>
          <div><dt>CDRF Rally Guard</dt><dd class="${lp.rallyVeto ? "negative" : "positive"}">${lp.rallyVeto ? "VETO (&gt; +0.60)" : (lp.nomeltOk === false ? "BLOCKED (&gt; +0.50)" : "OK (f_p6 &le; +0.50)")}</dd></div>
          <div><dt>Hold / Width</dt><dd>&minus;4% spread · ≤10d hold · Roll DTE ≤ 2</dd></div>
        </dl>
        <div class="ws5-leg-sub">${escape(lpCompLine)}</div>
      </article>
    `;
  }

  // Render 6 KPI Cards (WS5-Tiered + Long_V2a_RP + Unified + Causal_InvVol50_A9_Vol12 Synergy)
  const kpisBox = $("ws5-kpis");
  const w5 = ws5Data?.summary?.ws5;
  const lv2 = ws5Data?.summary?.longV2a;
  const unif = ws5Data?.summary?.unifiedOpt;
  const inv50 = ws5Data?.summary?.causal3SleeveF4 ?? ws5Data?.summary?.causalInvVol50A9Vol12;
  const ovU = inv50 ?? ws5Data?.summary?.a8p6PlusUnified ?? ws5Data?.summary?.a8p6PlusWs5;
  const a9Base = ws5Data?.summary?.a9p6Standalone ?? ws5Data?.summary?.a8p6Standalone;
  const nDays = ws5Data?.coverage?.tradingDays ?? 395;
  if (kpisBox && w5) {
    kpisBox.innerHTML = [
      ["WS5-Tiered Short", `${pct(w5.combRet)} · SR ${ratio(w5.combSharpe)}`, `Tgt SR ${ratio(w5.tgtSharpe)} · MDD ${pct(w5.maxDd)} · p=0.00`, "positive"],
      ["Long_V2a_RP Buy", lv2 ? `${pct(lv2.combRet)} · SR ${ratio(lv2.combSharpe)}` : "--", lv2 ? `Tgt SR ${ratio(lv2.tgtSharpe)} · MDD ${pct(lv2.maxDd)} · lag2 ${ratio(lv2.lag2Sharpe)}` : "--", "positive"],
      ["Unified (WS5-T+0.7L)", unif ? `${pct(unif.combRet)} · SR ${ratio(unif.combSharpe)}` : "--", unif ? `Tgt SR ${ratio(unif.tgtSharpe)} · MDD ${pct(unif.maxDd)} · Clm ${ratio(unif.calmar)}` : "--", "positive"],
      ["Win Rate (S / L)", lv2 ? `${pctPlain(w5.winRate)} / ${pctPlain(lv2.winRate)}` : pctPlain(w5.winRate), lv2 ? `${w5.trades} Short · ${lv2.trades} Long (ROI ${pct(lv2.avgRoiOnDebit)})` : `${w5.putTrades} Put + ${w5.callTrades} Call`, "positive"],
      [`${nDays}d Orthogonality`, lv2 ? `c(L,S) ${lv2.corrWs5 >= 0 ? "+" : ""}${lv2.corrWs5.toFixed(2)}` : "--", unif ? `Corr(Unif, Fut): ${unif.corrA8P6 >= 0 ? "+" : ""}${unif.corrA8P6.toFixed(2)}` : `Corr Fut: ${w5.corrA8P6.toFixed(2)}`, ""],
      [inv50 ? "3-Sleeve RP (F4)" : "A8+P6 + Unified", ovU && a9Base ? `SR ${ratio(a9Base.combSharpe)} → ${ratio(ovU.combSharpe)}` : "--", ovU ? `Ret ${pct(ovU.combRet)} · MDD ${pct(ovU.maxDd)} · Clm ${ratio(ovU.calmar)}` : "--", "positive"],
    ].map(([label, val, sub, cls]) => `<div class="ws5-kpi"><span>${escape(label)}</span><strong class="${cls}">${escape(val)}</strong><small>${escape(sub)}</small></div>`).join("");
  }

  // Render Historical Strike-Band Timeline, Equity Curve & Quarterly Chips
  if (ws5Data?.dailySeries?.length) {
    renderStrikeTimeline(ws5Data.dailySeries, ws5Data.trades);
    renderShortOptionsEquityChart(ws5Data.dailySeries);
  }
  const qBox = $("ws5-quarterly");
  if (qBox && Array.isArray(ws5Data?.quarterly)) {
    qBox.innerHTML = ws5Data.quarterly.map(q => `
      <div class="ws5-q-chip">
        <strong>${escape(q.quarter)}</strong>
        <span class="${tone(q.ws5Ret)}">WS5-T ${pct(q.ws5Ret)}</span>
        ${q.longV2aRet != null ? `<span class="${tone(q.longV2aRet)}">Long ${pct(q.longV2aRet)}</span>` : ""}
        ${q.unifiedRet != null ? `<span class="${tone(q.unifiedRet)}">Unif ${pct(q.unifiedRet)}</span>` : ""}
        <span class="q-hsi">HSI ${pct(q.hsiRet)}</span>
      </div>
    `).join("");
  }

  // Render Filterable Real-Chain Trade Ledger (Short WS5-Tiered + Long Long_V2a_RP)
  const legFilter = $("ws5-leg-filter")?.value ?? "all";
  const shortList = (ws5Data?.trades ?? []).map(t => ({ ...t, side: t.side ?? "SHORT" }));
  const longList = (ws5Data?.longTrades ?? []).map(t => ({ ...t, side: t.side ?? "LONG" }));
  const combinedTrades = [...shortList, ...longList].sort((a, b) =>
    String(b.exitDate).localeCompare(String(a.exitDate)) || String(b.entryDate).localeCompare(String(a.entryDate))
  );
  const trades = combinedTrades.filter(t => {
    if (legFilter === "all") return true;
    if (legFilter === "SHORT_ALL") return t.side === "SHORT";
    if (legFilter === "LONG_ALL") return t.side === "LONG";
    return t.leg === legFilter;
  });
  if ($("ws5-trade-count")) $("ws5-trade-count").textContent = String(trades.length);
  const tbody = $("ws5-trade-rows");
  if (tbody) {
    tbody.innerHTML = trades.map(t => {
      const isLong = t.side === "LONG";
      const badgeCls = isLong ? "longopt" : (t.leg === "PUT" ? "put" : "call");
      const badgeLbl = t.leg === "LONG_CALL" ? "BUY CALL" : (t.leg === "LONG_PUT_SPREAD" ? "BUY PUT SPR" : `SHORT ${t.leg}`);
      const strikeTxt = t.leg === "LONG_PUT_SPREAD" && t.shortStrike != null
        ? `${Number(t.strike).toLocaleString()}/${Number(t.shortStrike).toLocaleString()}P`
        : `${Number(t.strike).toLocaleString()}${t.leg === "PUT" ? "P" : "C"}`;
      const sizeOtmTxt = isLong
        ? `${Number(t.weight ?? 0).toFixed(2)}x · ATM`
        : `T${t.tier ?? 1} ${Number(t.sizeMult ?? 1).toFixed(2)}x · ${t.leg === "PUT" ? "-" : "+"}${(t.otmPct * 100).toFixed(1)}%`;
      const crDb = isLong ? `-${Number(t.debitPts ?? 0).toFixed(1)}` : `+${Number(t.creditPts ?? 0).toFixed(1)}`;
      return `
      <tr>
        <td><span class="badge ${badgeCls}">${escape(badgeLbl)}</span></td>
        <td>${escape(t.entryDate)}</td>
        <td>${escape(t.exitDate)}</td>
        <td>${escape(t.contractMonth)}</td>
        <td>${Number(t.spotEntry).toLocaleString("en-HK", { maximumFractionDigits: 0 })}</td>
        <td><strong>${strikeTxt}</strong></td>
        <td>${sizeOtmTxt}</td>
        <td>${t.holdDays}d</td>
        <td>${crDb}</td>
        <td>${Number(t.exitMark).toFixed(1)}</td>
        <td class="${tone(t.pnlPts)}">${t.pnlPts >= 0 ? "+" : ""}${Number(t.pnlPts).toFixed(1)}</td>
        <td class="${tone(t.retNotional)}">${pct(t.retNotional)}</td>
        <td>${escape(t.reason)}</td>
      </tr>
    `;
    }).join("");
  }
}

function renderPosition() {
  renderShortOptionsSummarySlot();
  const position = ledger?.position;
  if (!position) return;
  const active = position.status === "ACTIVE" || (typeof position.status === "string" && position.status.startsWith("PARTIAL"));
  const exited = typeof position.status === "string" && position.status.startsWith("EXITED");
  const exposure = tier === "base" ? position.activeExposure : position.activeExposureLeveraged;
  const scheduled = tier === "base" ? position.exposure : position.exposureLeveraged;
  const dirBasis = active && Math.abs(exposure) > 1e-6 ? exposure : scheduled;
  const direction = dirBasis > 1e-6 ? "LONG" : dirBasis < -1e-6 ? "SHORT" : (position.direction ?? "FLAT");
  const isReentry = Boolean(position.reentryUsed);
  const reTag = reentryLabel(position.reentryType) ?? "TP Fade";
  const badgeText = active
    ? (isReentry ? `${direction} · ${reTag}` : direction)
    : (exited ? "EXITED" : "FLAT");
  $("position-badge").textContent = badgeText;
  $("position-badge").className = `badge ${active ? direction.toLowerCase() : "neutral"}`;
  const activeReTranches = Array.isArray(position.tranches)
    ? position.tranches.filter(t => String(t.status ?? "").startsWith("ACTIVE") && t.reentryUsed && t.entryPrice != null)
    : [];
  const effEntryPrice = activeReTranches.length
    ? activeReTranches.reduce((s, t) => s + Number(t.entryPrice), 0) / activeReTranches.length
    : position.entryPrice;
  const unrealized = active ? exposure * (position.currentPrice / effEntryPrice - 1) : null;
  metric("open-return", pct(unrealized), unrealized);
  $("entry-price").textContent = price(effEntryPrice);
  $("current-price").textContent = price(position.currentPrice);
  $("exposure").textContent = `${exposure > 0 ? "+" : ""}${exposure.toFixed(2)}x`;

  const slUnc = position.stopLossUncapped ?? position.tranches?.[1]?.stopLossPrice ?? null;
  const tpUnc = position.takeProfitUncapped ?? position.tranches?.[1]?.takeProfitPrice ?? null;
  $("stop-loss").textContent = slUnc != null && slUnc !== position.stopLoss
    ? `${price(position.stopLoss)} / ${price(slUnc)}`
    : price(position.stopLoss);
  $("take-profit").textContent = tpUnc != null && tpUnc !== position.takeProfit
    ? `${price(position.takeProfit)} / ${price(tpUnc)}`
    : price(position.takeProfit);

  const beEl = $("be-lock");
  const belock = position.belock;
  if (beEl) {
    if (!belock || !belock.enabled) {
      beEl.textContent = "--";
      beEl.className = "";
    } else if (belock.triggered && belock.lockPrice != null) {
      beEl.textContent = `LOCKED @ ${price(belock.lockPrice)}`;
      beEl.className = "positive";
    } else if (belock.armed && belock.actPct != null && belock.actPrice != null && belock.lockPrice != null) {
      beEl.textContent = `ARMED (≥+${(belock.actPct * 100).toFixed(2)}% @ ${price(belock.actPrice)} → ${price(belock.lockPrice)}, p_OFF ${(Number(belock.offProb ?? 0) * 100).toFixed(0)}%)`;
      beEl.className = "";
    } else {
      beEl.textContent = `OFF (p_OFF ${(Number(belock.offProb ?? 1) * 100).toFixed(0)}%)`;
      beEl.className = "";
    }
  }

  const sdEl = $("short-debias");
  const sd = position.shortDebias;
  if (sdEl) {
    if (!sd || !sd.enabled) {
      sdEl.textContent = "--";
      sdEl.className = "";
    } else if (Number(sd.shift ?? 0) > 1e-6) {
      sdEl.textContent = `rm60 ${Number(sd.rm60 ?? 0) >= 0 ? "+" : ""}${Number(sd.rm60 ?? 0).toFixed(3)} → -${Number(sd.shift).toFixed(3)}`;
      sdEl.className = "";
    } else {
      sdEl.textContent = `NEUTRAL (rm60 ${Number(sd.rm60 ?? 0) >= 0 ? "+" : ""}${Number(sd.rm60 ?? 0).toFixed(3)})`;
      sdEl.className = "";
    }
  }

  const optEl = $("options-overlay");
  const opt = position.optionsOverlay;
  if (optEl) {
    if (!opt || !opt.enabled) {
      optEl.textContent = "--";
      optEl.className = "";
    } else {
      const modeTag = opt.mode ?? "P6";
      const lagTag = opt.lagDays != null && Number(opt.lagDays) > 0 ? ` · t-${opt.lagDays}` : "";
      if (opt.active) {
        const mult = Number(opt.multiplier ?? 1.0);
        const vrpPart = modeTag === "P7" ? ` · VRP ${Number(opt.mVrp ?? 1).toFixed(2)}x` : "";
        optEl.textContent = `${mult.toFixed(2)}x ${modeTag} (PCR ${Number(opt.mPcr ?? 1).toFixed(2)}x · IV ${Number(opt.mIv ?? 1).toFixed(2)}x${vrpPart}${lagTag})`;
        optEl.className = mult > 1.03 ? "positive" : mult < 0.97 ? "negative" : "";
      } else {
        optEl.textContent = `1.00x ${modeTag} (${opt.status ?? "neutral"}${lagTag})`;
        optEl.className = "";
      }
    }
  }

  const optRegEl = $("options-regime");
  const optLatest = position.optionsOverlayLatest ?? position.optionsOverlay;
  if (optRegEl) {
    if (!optLatest || !optLatest.enabled || optLatest.status === "unavailable") {
      optRegEl.textContent = "--";
      optRegEl.className = "";
    } else {
      const pcrStr = optLatest.pcrVolMkt != null ? `PCR ${Number(optLatest.pcrVolMkt).toFixed(2)}` : "";
      const ivStr = optLatest.atmIv != null ? `IV ${(Number(optLatest.atmIv) * 100).toFixed(1)}%` : "";
      const dteStr = optLatest.dteTd != null ? `DTE ${Number(optLatest.dteTd)}d` : "";
      const metrics = [pcrStr, ivStr, dteStr].filter(Boolean).join(" · ");
      const lagTag = optLatest.lagDays != null && Number(optLatest.lagDays) > 0 ? ` [t-${optLatest.lagDays}]` : "";
      optRegEl.textContent = `${optLatest.regimeLabel ?? "Normal"}${metrics ? ` (${metrics})` : ""}${lagTag}`;
      optRegEl.className = "";
    }
  }

  renderShortOptionsSummarySlot();

  const invEl = $("invvol-alloc");
  const alloc = position.portfolioAllocation ?? backtest?.portfolioAllocation ?? ws5Data?.latestAllocation;
  if (invEl) {
    if (!alloc || !alloc.enabled) {
      invEl.textContent = "--";
      invEl.className = "";
    } else {
      const wf = Number(alloc.wFut ?? 1.0);
      const ws = Number(alloc.wShortOpt ?? alloc.wOpt ?? 1.0);
      const wl = Number(alloc.wLongOpt ?? ws);
      const ivR = alloc.ivRamp != null && Number(alloc.ivRamp) < 0.995 ? ` [IV ${Number(alloc.ivRamp).toFixed(2)}x]` : "";
      const vrpTag = alloc.vrpTiltMode === "rich_short_tilt"
        ? " · VRP→S"
        : (alloc.vrpTiltMode === "cheap_long_tilt" ? " · VRP→L" : "");
      invEl.textContent = `Fut ${wf.toFixed(2)}x${ivR} · Short ${ws.toFixed(2)}x · Long ${wl.toFixed(2)}x${vrpTag}`;
      invEl.className = "positive";
    }
  }

  const a9El = $("a9-risk");
  const a9r = position.a9Risk;
  if (a9El) {
    if (!a9r || !a9r.enabled) {
      a9El.textContent = "A9 Armed (VolCap25 · Sh0.8x · DB/Hyst0.20)";
      a9El.className = "";
    } else {
      const chips = [];
      if (a9r.volCapActive) chips.push(`VolCap ${Number(a9r.volCapMult ?? 1).toFixed(2)}x`);
      if (a9r.shortScaled) chips.push("Short 0.80x");
      if (a9r.hystApplied) chips.push("Hyst Hold");
      if (a9r.deadbandHit) chips.push("DB |f|<0.20");
      a9El.textContent = chips.length ? chips.join(" · ") : "PASS (VolCap25 · DB/Hyst0.20 OK)";
      a9El.className = a9r.volCapActive ? "negative" : "";
    }
  }

  const rdEl = $("recovery-dd");
  const rd = position.recoveryDd;
  if (rdEl) {
    if (!rd || !rd.enabled) {
      rdEl.textContent = "--";
      rdEl.className = "";
    } else {
      const prevStr = rd.prevSessionPnlPct != null
        ? `prev ${Number(rd.prevSessionPnlPct) >= 0 ? "+" : ""}${Number(rd.prevSessionPnlPct).toFixed(2)}%`
        : "no prev";
      if (rd.active) {
        rdEl.textContent = `ACTIVE ${Number(rd.multiplier ?? 1.4).toFixed(2)}x (${prevStr})`;
        rdEl.className = "positive";
      } else {
        rdEl.textContent = `STANDBY (${prevStr})`;
        rdEl.className = "";
      }
    }
  }

  const trBox = $("position-tranches");
  if (trBox) {
    const tranches = Array.isArray(position.tranches) ? position.tranches : [];
    if (tranches.length) {
      trBox.hidden = false;
      trBox.innerHTML = tranches.map(tr => {
        const lbl = tr.name === "safecap" ? "SafeCap (50%)" : "Uncapped (50%)";
        const fadeTag = tr.reentryUsed
          ? (tr.reentryType === "trend_sl_rev"
            ? " [Trend SL-Rev 0.5x]"
            : ` [F12 TP-Fade 1.50x${tr.fadeTrailTriggered ? " · TRAILING" : ""}]`)
          : "";
        const st = String(tr.status ?? "ACTIVE");
        if (st.startsWith("EXITED") && tr.exitPrice != null) {
          const retStr = tr.realizedReturnPct != null ? `${Number(tr.realizedReturnPct) >= 0 ? "+" : ""}${Number(tr.realizedReturnPct).toFixed(2)}%` : "--";
          return `<div class="tranche-line"><strong>${escapeHtml(lbl + fadeTag)}</strong>: ${escapeHtml(st)} @ ${price(tr.exitPrice)} (${retStr})</div>`;
        }
        const slPct = tr.stopLossPct != null ? `${(Number(tr.stopLossPct) * 100).toFixed(2)}%` : "--";
        const tpPct = tr.takeProfitPct != null ? `${(Number(tr.takeProfitPct) * 100).toFixed(2)}%` : "--";
        return `<div class="tranche-line"><strong>${escapeHtml(lbl + fadeTag)}</strong>: ${escapeHtml(st)} | SL ${slPct} (${price(tr.stopLossPrice)}) | TP ${tpPct} (${price(tr.takeProfitPrice)})</div>`;
      }).join("");
    } else {
      trBox.hidden = true;
      trBox.innerHTML = "";
    }
  }

  const reentryEl = $("position-reentry");
  if (reentryEl) {
    const label = reentryLabel(position.reentryType);
    if (active && isReentry) {
      reentryEl.textContent = label ?? "R5a Active";
    } else if (exited && !isReentry) {
      const er = String(position.exitReason ?? "").toLowerCase();
      reentryEl.textContent = er === "stop_loss" || position.status.includes("STOP_LOSS")
        ? "Armed (SL ≥2h)"
        : er === "take_profit" || position.status.includes("TAKE_PROFIT")
          ? "Armed (F12 TP ≥1h, ≥4h left)"
          : "Armed (R5a)";
    } else if (exited && isReentry) {
      reentryEl.textContent = label ? `Used (${label})` : "Used";
    } else if (active) {
      reentryEl.textContent = "Leg 1 (Standby)";
    } else {
      reentryEl.textContent = "--";
    }
  }
  $("position-time").textContent = `Updated ${datetime(position.checkedAt)} HKT`;
}

function reason(trade) {
  if (!trade.exitTime) return "Open";
  const map = { take_profit: "TP", stop_loss: "SL", rebalance: "Rebal" };
  return map[trade.exitReason] ?? String(trade.exitReason ?? "closed").replaceAll("_", " ");
}

function sourceLabel(trade) {
  return trade.source === "backtest" ? "BT" : trade.recoveredFrom ? "REC" : "LIVE";
}

function sourceFull(trade) {
  return trade.source === "backtest" ? "backtest" : trade.recoveredFrom ? "recovered" : "recorded";
}

function renderJournal(stats) {
  const query = $("search").value.trim().toLowerCase();
  const status = $("status-filter").value;
  const side = $("side-filter").value;
  visibleTrades = stats.trades.filter(trade => {
    return (status === "all" || (status === "open" ? !trade.exitTime : !!trade.exitTime))
      && (side === "all" || trade.direction === side)
      && [
        sourceFull(trade), sourceLabel(trade), trade.direction, trade.entryTime, datetimeFull(trade.entryTime),
        trade.exitTime, reason(trade), trade.exitReason ?? "", trade.reentryType ?? "",
        trade.reentryType ? "reentry r5a" : "",
        trade.optionLeg ? `ws5 option ${trade.optionLeg} ${trade.contractMonth ?? ""} ${trade.strike ?? ""}` : "",
      ].join(" ").toLowerCase().includes(query);
  });
  $("journal-count").textContent = stats.trades.length;
  $("results-count").textContent = visibleTrades.length === stats.trades.length ? "" : `${visibleTrades.length} shown`;
  $("export").disabled = visibleTrades.length === 0;
  $("trade-rows").innerHTML = visibleTrades.map(trade => {
    const value = trade.exitTime ? tradeReturn(trade, tier) : null;
    const exp = tradeExposure(trade, tier);
    const hold = holdingHours(trade);
    const srcCls = trade.source === "backtest" ? "simulated" : "neutral";
    const isOpt = Boolean(trade.optionLeg);
    const reTag = isOpt
      ? ` <span class="badge ${trade.optionLeg === "PUT" ? "put" : "call"}">WS5</span>`
      : trade.reentryType === "sl_reclaim"
        ? ' <span class="badge neutral" title="R5a SL Reclaim Re-Entry">SL-RE</span>'
        : trade.reentryType === "tp_fade"
          ? ' <span class="badge neutral" title="F12 TP Fade Re-Entry (1.50x, SL 0.85x, Trail 0.8%/0.5%)">TP-FD</span>'
          : "";
    const sideBadge = isOpt
      ? `<span class="badge ${trade.optionLeg === "PUT" ? "put" : "call"}">${trade.optionLeg === "PUT" ? "SP4 PUT" : "SC4 CALL"}</span>`
      : `<span class="badge ${trade.direction.toLowerCase()}">${escape(trade.direction)}</span>`;
    const entryDisp = isOpt && trade.strike != null
      ? `${escape(trade.contractMonth ?? "")} <strong>${Number(trade.strike).toLocaleString()}${trade.optionLeg === "PUT" ? "P" : "C"}</strong> · Cr ${Number(trade.creditPts ?? 0).toFixed(1)}`
      : price(trade.entryPrice);
    const exitDisp = isOpt && trade.exitMark != null
      ? `Mk ${Number(trade.exitMark).toFixed(1)} (${Number(trade.pnlPts ?? 0) >= 0 ? "+" : ""}${Number(trade.pnlPts ?? 0).toFixed(1)} pts)`
      : price(trade.exitPrice);
    return `<tr>
      <td>${escape(datetime(trade.entryTime))}</td>
      <td><span class="badge ${srcCls}">${sourceLabel(trade)}</span>${reTag}</td>
      <td>${sideBadge}</td>
      <td>${exp > 0 ? "+" : ""}${exp.toFixed(2)}x</td>
      <td>${entryDisp}</td>
      <td>${escape(datetime(trade.exitTime))}</td>
      <td>${exitDisp}</td>
      <td>${hoursText(hold)}</td>
      <td class="${tone(value)}">${pct(value)}</td>
      <td>${trade.exitTime ? escape(reason(trade)) : '<span class="badge open">OPEN</span>'}</td>
    </tr>`;
  }).join("");
  $("journal-empty").hidden = visibleTrades.length > 0;
}

function render() {
  if (!ledger || !backtest) return;
  const history = combineHistory(ledger, backtest, $("source").value);
  const stats = summarize(history, days, tier);
  stats.series = stats.series.map(point => ({ ...point, covered: hasCoverage(history, point.date) }));
  const simulated = stats.closed.filter(t => t.source === "backtest").length;
  const recorded = stats.closed.length - simulated;
  const uncovered = stats.series.filter(point => !point.covered).length;
  $("coverage-status").textContent = `${simulated} backtest · ${recorded} recorded${uncovered ? ` · ${uncovered} uncovered days` : ""}`;

  const hasTrades = stats.closed.length > 0;
  metric("metric-pnl", hasTrades ? pct(stats.pnl) : "--", stats.pnl);
  $("pnl-detail").textContent = hasTrades ? `Avg ${pct(stats.avgReturn)}/trade` : "No closed trades";
  metric("metric-sharpe", ratio(stats.sharpe), stats.sharpe);
  $("sharpe-detail").textContent = stats.sharpe != null
    ? `Sortino ${ratio(stats.sortino)} · Vol ${(stats.annVol * 100).toFixed(0)}%`
    : `${stats.activeDays} active ${stats.activeDays === 1 ? "day" : "days"}`;
  $("metric-win").textContent = stats.winRate == null ? "--" : pctPlain(stats.winRate);
  $("win-detail").textContent = hasTrades ? `${stats.wins}W / ${stats.lossesCount}L` : "--";
  metric("metric-pf", ratio(stats.profitFactor), stats.profitFactor != null ? stats.profitFactor - 1 : 0);
  $("pf-detail").textContent = `Payoff ${ratio(stats.payoffRatio)}`;
  $("metric-trades").textContent = stats.closed.length;
  $("trade-detail").textContent = `${stats.bySide.long.count}L / ${stats.bySide.short.count}S · ${hoursText(stats.avgHoldingHours)}`;
  metric("metric-drawdown", hasTrades ? pct(stats.drawdown) : "--", stats.drawdown);
  $("drawdown-detail").textContent = hasTrades ? `Worst ${pct(stats.worstTrade)}` : "--";

  $("date-range").textContent = `${date(`${stats.series[0].date}T12:00:00+08:00`)} – ${date(`${stats.series.at(-1).date}T12:00:00+08:00`)}`;
  $("history-start").textContent = ledger.startedAt ? `Live since ${datetimeFull(ledger.startedAt)} HKT` : "Backtest view";

  const benchStats = backtest?.benchmark?.trades?.length && $("source").value !== "recorded"
    ? summarize({ trades: backtest.benchmark.trades }, days, tier)
    : null;
  const futOnlyStats = backtest?.a8p6Only?.trades?.length && $("source").value !== "recorded"
    ? summarize({ trades: backtest.a8p6Only.trades }, days, tier)
    : null;
  const ws5OnlyStats = backtest?.ws5Only?.trades?.length && $("source").value !== "recorded"
    ? summarize({ trades: backtest.ws5Only.trades }, days, tier)
    : null;
  const longOptOnlyStats = backtest?.longV2aOnly?.trades?.length && $("source").value !== "recorded"
    ? summarize({ trades: backtest.longV2aOnly.trades }, days, tier)
    : null;

  renderRolling(history);
  renderEquity(stats, benchStats);
  renderDrawdown(stats);
  renderDaily(stats);
  renderBenchmarkComparison(stats, benchStats, futOnlyStats, ws5OnlyStats, longOptOnlyStats);
  renderShortOptions();
  renderBreakdown(stats);
  renderPosition();
  renderJournal(stats);
}

function validateLedger(data) {
  if (!data || data.version !== 1 || !Array.isArray(data.trades)) throw new Error("Malformed trade data");
  const finite = value => typeof value === "number" && Number.isFinite(value);
  const validDate = value => typeof value === "string" && Number.isFinite(Date.parse(value));
  if ((data.startedAt != null && !validDate(data.startedAt)) || (data.updatedAt != null && !validDate(data.updatedAt))) throw new Error("Invalid timestamp");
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
      || ![p.stopLoss, p.takeProfit].every(value => value == null || finite(value))) throw new Error("Invalid position");
  }
}

async function fetchDashboardDataset(baseName, { optional = false } = {}) {
  const encUrl = `./data/${baseName}.enc.json`;
  const encResp = await fetch(encUrl, { cache: "no-store", signal: AbortSignal.timeout(15000) });
  if (encResp.ok) {
    const envelope = await encResp.json();
    return decryptEnvelope(envelope, activePassword);
  }
  if (encResp.status !== 404) {
    throw new Error(`${baseName} HTTP ${encResp.status}`);
  }
  const plainResp = await fetch(`./data/${baseName}.json`, { cache: "no-store", signal: AbortSignal.timeout(15000) });
  if (!plainResp.ok) {
    if (optional && plainResp.status === 404) return null;
    throw new Error(`${baseName} HTTP ${plainResp.status}`);
  }
  return plainResp.json();
}

async function load() {
  if (!activePassword) return;
  $("refresh").disabled = true;
  $("status-bar").className = "status-bar";
  $("load-status").textContent = "Syncing & decrypting...";
  try {
    const [data, historical, ws5Resp] = await Promise.all([
      fetchDashboardDataset("trades"),
      fetchDashboardDataset("backtest"),
      fetchDashboardDataset("ws5_short_options", { optional: true }).catch(() => null),
    ]);
    validateLedger(data);
    validateLedger(historical);
    combineHistory(data, historical);
    ledger = data;
    backtest = historical;
    ws5Data = ws5Resp;
    const checkedAt = ledger.position?.checkedAt ?? ledger.updatedAt;
    const stale = checkedAt && Date.now() - Date.parse(checkedAt) > 6 * 3600000;
    if (stale) $("status-bar").className = "status-bar warn";
    $("load-status").textContent = ledger.updatedAt
      ? `${stale ? "Stale (>6h) · " : ""}Last signal ${datetimeFull(checkedAt)} HKT`
      : "Historical backtest (live journal pending)";
    render();
  } catch (error) {
    console.error("Load failed:", error);
    $("status-bar").className = "status-bar error";
    $("load-status").textContent = `Load error: ${error.message}`;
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
$("ws5-leg-filter")?.addEventListener("change", renderShortOptions);
document.querySelectorAll("[data-payoff-mode]").forEach(btn => btn.addEventListener("click", () => {
  ws5PayoffMode = btn.dataset.payoffMode || "both";
  document.querySelectorAll("[data-payoff-mode]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.payoffMode === ws5PayoffMode)));
  const { signal: sig } = resolveShortOptionsSignal();
  if (sig) renderPayoffDiagram(sig, ws5PayoffMode);
}));
$("refresh").addEventListener("click", load);

const TOKEN_KEY = "cdrf_github_token";
let workflowPollTimer = null;

function readSavedToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

function saveToken(token, remember) {
  try {
    localStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    if (!token) return;
    (remember ? localStorage : sessionStorage).setItem(TOKEN_KEY, token);
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

function setStatus(text, level = "", runUrl = "") {
  $("status-bar").className = level ? `status-bar ${level}` : "status-bar";
  const status = $("load-status");
  status.textContent = text;
  if (runUrl) {
    status.append(" ", Object.assign(document.createElement("a"), {
      href: runUrl,
      target: "_blank",
      rel: "noreferrer",
      textContent: "View run ↗",
      className: "status-link",
    }));
  }
}

function openWorkflowDialog(errorMessage = "") {
  const saved = readSavedToken();
  $("gh-token").value = saved;
  $("gh-clear-token").hidden = !saved;
  const errEl = $("workflow-dialog-error");
  errEl.textContent = errorMessage;
  errEl.hidden = !errorMessage;
  $("workflow-dialog").showModal();
  if (saved) $("workflow-submit").focus();
  else $("gh-token").focus();
}

async function pollWorkflowRun(token, startedAtMs) {
  clearTimeout(workflowPollTimer);
  const deadline = startedAtMs + 15 * 60 * 1000;
  const poll = async () => {
    if (Date.now() > deadline) {
      $("run-workflow").disabled = false;
      setStatus("Workflow still running on GitHub.", "warn", WORKFLOW_URL);
      return;
    }
    try {
      const run = await fetchLatestWorkflowRun({ token });
      if (!run || Date.parse(run.created_at) < startedAtMs - 15000) {
        setStatus("Workflow dispatched · waiting for runner...", "", WORKFLOW_URL);
      } else if (run.status !== "completed") {
        const label = run.status === "queued" ? "queued" : "running";
        setStatus(`Workflow ${label}...`, "", run.html_url);
      } else if (run.conclusion === "success") {
        $("run-workflow").disabled = false;
        setStatus("Workflow completed · refreshing dashboard...", "", run.html_url);
        await load();
        return;
      } else {
        $("run-workflow").disabled = false;
        setStatus(`Workflow finished (${run.conclusion ?? "unknown"})`, "warn", run.html_url);
        return;
      }
    } catch {
      // Keep polling briefly if transient API error occurs
    }
    workflowPollTimer = setTimeout(poll, 10000);
  };
  workflowPollTimer = setTimeout(poll, 4000);
}

async function triggerWorkflow(token) {
  $("run-workflow").disabled = true;
  setStatus("Triggering GitHub Action...");
  const startedAtMs = Date.now();
  try {
    await dispatchWorkflow({ token });
    setStatus("Workflow dispatched · waiting for runner...", "", WORKFLOW_URL);
    pollWorkflowRun(token, startedAtMs);
  } catch (error) {
    $("run-workflow").disabled = false;
    console.error("Workflow dispatch failed:", error);
    setStatus(`Workflow trigger failed: ${error.message}`, "error");
    if (error.status === 401 || error.status === 403 || error.status === 404) {
      openWorkflowDialog(`GitHub API error: ${error.message}`);
    }
  }
}

$("run-workflow").addEventListener("click", event => {
  const token = readSavedToken();
  if (!token || event.shiftKey) {
    openWorkflowDialog();
    return;
  }
  triggerWorkflow(token);
});

$("workflow-dialog-close").addEventListener("click", () => $("workflow-dialog").close());
$("workflow-dialog").addEventListener("click", event => {
  if (event.target === $("workflow-dialog")) $("workflow-dialog").close();
});
$("gh-clear-token").addEventListener("click", () => {
  saveToken("", false);
  $("gh-token").value = "";
  $("gh-clear-token").hidden = true;
  $("workflow-dialog-error").hidden = true;
  $("gh-token").focus();
});
$("workflow-form").addEventListener("submit", event => {
  event.preventDefault();
  const token = $("gh-token").value.trim();
  if (!token) {
    $("workflow-dialog-error").textContent = "Please enter a GitHub Personal Access Token, or use 'Open on GitHub'.";
    $("workflow-dialog-error").hidden = false;
    $("gh-token").focus();
    return;
  }
  saveToken(token, $("gh-remember").checked);
  $("workflow-dialog").close();
  triggerWorkflow(token);
});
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
  ...visibleTrades.map(t => [datetimeFull(t.entryTime), sourceFull(t), t.direction, Number(tradeExposure(t, tier).toFixed(4)), t.entryPrice, t.exitTime ? datetimeFull(t.exitTime) : "", t.exitPrice,
  t.exitTime && holdingHours(t) != null ? Number(holdingHours(t).toFixed(2)) : "",
  t.exitTime ? Number((tradeReturn(t, tier) * 100).toFixed(6)) : "", t.exitReason ?? "open", tier,
  t.recoveredFrom?.entryArtifactId, t.recoveredFrom?.exitArtifactId])];
  const url = URL.createObjectURL(new Blob([rows.map(row => row.map(safeCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `cdrf-${days}d-${$("source").value}-${tier}-${dayKey(new Date())}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
function readSavedPassword() {
  try { return localStorage.getItem(AUTH_STORAGE_KEY) || ""; } catch { return ""; }
}

function savePassword(password, remember) {
  try {
    if (remember && password) localStorage.setItem(AUTH_STORAGE_KEY, password);
    else localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch { /* ignore storage errors */ }
}

function unlockApp(password) {
  activePassword = password;
  document.body.classList.remove("auth-locked");
  const gate = $("auth-gate");
  if (gate) gate.hidden = true;
  const err = $("auth-error");
  if (err) err.hidden = true;
  load();
}

function lockApp() {
  activePassword = null;
  savePassword("", false);
  document.body.classList.add("auth-locked");
  const gate = $("auth-gate");
  if (gate) gate.hidden = false;
  const input = $("auth-password");
  if (input) {
    input.value = "";
    input.focus();
  }
}

$("lock-dashboard")?.addEventListener("click", lockApp);

$("auth-form")?.addEventListener("submit", async event => {
  event.preventDefault();
  const input = $("auth-password");
  const err = $("auth-error");
  const submit = $("auth-submit");
  const pw = input?.value ?? "";
  if (!pw) return;
  if (submit) {
    submit.disabled = true;
    submit.textContent = "Verifying...";
  }
  try {
    const ok = await verifyPassword(pw);
    if (ok) {
      savePassword(pw, $("auth-remember")?.checked !== false);
      unlockApp(pw);
    } else {
      if (err) {
        err.textContent = "Incorrect password.";
        err.hidden = false;
      }
      input?.select();
      input?.focus();
    }
  } catch (error) {
    if (err) {
      err.textContent = `Verification failed: ${error.message}`;
      err.hidden = false;
    }
  } finally {
    if (submit) {
      submit.disabled = false;
      submit.textContent = "Unlock Terminal";
    }
  }
});

async function initAuth() {
  const saved = readSavedPassword();
  if (saved && await verifyPassword(saved)) {
    unlockApp(saved);
    return;
  }
  if (saved) savePassword("", false);
  document.body.classList.add("auth-locked");
  const gate = $("auth-gate");
  if (gate) gate.hidden = false;
  $("auth-password")?.focus();
}

initAuth();
