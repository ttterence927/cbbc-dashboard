import { dayKey, holdingHours, rollingMetrics, summarize, tradeExposure, tradeReturn } from "./stats.mjs?v=8c0084f1172300c3730b43ead6449966aeb73caa";
import { combineHistory, hasCoverage } from "./history.mjs?v=8c0084f1172300c3730b43ead6449966aeb73caa";
import { WORKFLOW_URL, dispatchWorkflow, fetchLatestWorkflowRun } from "./workflow.mjs?v=8c0084f1172300c3730b43ead6449966aeb73caa";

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
let days = 180;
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

function renderBenchmarkComparison(stats, benchStats) {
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
      <td><span class="badge long">CURRENT</span> A8+P6 (A3-0.55 + HSIO-P6 + B5b + TP-Fade 1.00x + Leg2-BE + TrendSLRev)</td>
      <td>${stats.closed.length}</td>
      <td class="${tone(stats.pnl)}">${pct(stats.pnl)}</td>
      <td class="${tone(stats.sharpe)}">${ratio(stats.sharpe)}</td>
      <td class="${tone(stats.sortino)}">${ratio(stats.sortino)}</td>
      <td>${stats.winRate == null ? "--" : pctPlain(stats.winRate)}</td>
      <td>${ratio(stats.profitFactor)}</td>
      <td class="${tone(stats.drawdown)}">${pct(stats.drawdown)}</td>
    </tr>`,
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
      <td><span class="badge neutral">DIFF</span> Current &minus; Old Prod Pool</td>
      <td>${stats.closed.length - benchStats.closed.length >= 0 ? "+" : ""}${stats.closed.length - benchStats.closed.length}</td>
      <td class="${tone(dRet)}">${pct(dRet)}</td>
      <td class="${tone(dSh)}">${signedRatio(dSh)}</td>
      <td class="${tone(dSo)}">${signedRatio(dSo)}</td>
      <td class="${tone(dWr)}">${dWr == null ? "--" : pct(dWr)}</td>
      <td>--</td>
      <td class="${tone(dDd)}">${pct(dDd)}</td>
    </tr>`,
  ];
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
  if (reentryType === "trend_sl_rev") return "Trend SL-Rev 0.5x";
  if (reentryType === "tp_fade") return "TP Fade 1.00x";
  return reentryType ? String(reentryType).replaceAll("_", " ") : null;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function renderPosition() {
  const position = ledger.position;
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

  const ws5El = $("short-options");
  const ws5 = position.shortOptions;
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
      const pStr = pAct === "SELL_PUT" ? `SELL ${pK}` : (pAct === "EXIT_CRASH_VETO" ? "PUT VETO" : "Put Standby");
      const cStr = cAct === "SELL_CALL" ? `SELL ${cK}` : (cAct === "EXIT_RALLY_VETO" ? "CALL VETO" : (cAct === "BLOCKED_MELTUP" ? "Call Blocked" : "Call Standby"));
      ws5El.textContent = `${cm ? `${cm} · ` : ""}${pStr} / ${cStr}`;
      const isVeto = pAct === "EXIT_CRASH_VETO" || cAct === "EXIT_RALLY_VETO";
      const isSell = pAct === "SELL_PUT" || cAct === "SELL_CALL";
      ws5El.className = isVeto ? "negative" : (isSell ? "positive" : "");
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
          ? (tr.reentryType === "trend_sl_rev" ? " [Trend SL-Rev 0.5x]" : " [TP-Fade 1.00x]")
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
          ? "Armed (TP ≥1h)"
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
      && [sourceFull(trade), sourceLabel(trade), trade.direction, trade.entryTime, datetimeFull(trade.entryTime), trade.exitTime, reason(trade), trade.exitReason ?? "", trade.reentryType ?? "", trade.reentryType ? "reentry r5a" : ""].join(" ").toLowerCase().includes(query);
  });
  $("journal-count").textContent = stats.trades.length;
  $("results-count").textContent = visibleTrades.length === stats.trades.length ? "" : `${visibleTrades.length} shown`;
  $("export").disabled = visibleTrades.length === 0;
  $("trade-rows").innerHTML = visibleTrades.map(trade => {
    const value = trade.exitTime ? tradeReturn(trade, tier) : null;
    const exp = tradeExposure(trade, tier);
    const hold = holdingHours(trade);
    const srcCls = trade.source === "backtest" ? "simulated" : "neutral";
    const reTag = trade.reentryType === "sl_reclaim"
      ? ' <span class="badge neutral" title="R5a SL Reclaim Re-Entry">SL-RE</span>'
      : trade.reentryType === "tp_fade"
        ? ' <span class="badge neutral" title="R5a TP Fade Re-Entry">TP-FD</span>'
        : "";
    return `<tr>
      <td>${escape(datetime(trade.entryTime))}</td>
      <td><span class="badge ${srcCls}">${sourceLabel(trade)}</span>${reTag}</td>
      <td><span class="badge ${trade.direction.toLowerCase()}">${escape(trade.direction)}</span></td>
      <td>${exp > 0 ? "+" : ""}${exp.toFixed(2)}x</td>
      <td>${price(trade.entryPrice)}</td>
      <td>${escape(datetime(trade.exitTime))}</td>
      <td>${price(trade.exitPrice)}</td>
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

  renderRolling(history);
  renderEquity(stats, benchStats);
  renderDrawdown(stats);
  renderDaily(stats);
  renderBenchmarkComparison(stats, benchStats);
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

async function load() {
  $("refresh").disabled = true;
  $("status-bar").className = "status-bar";
  $("load-status").textContent = "Syncing...";
  try {
    const [data, historical] = await Promise.all(["trades", "backtest"].map(async name => {
      const response = await fetch(`./data/${name}.json`, { cache: "no-store", signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`${name} HTTP ${response.status}`);
      return response.json();
    }));
    validateLedger(data);
    validateLedger(historical);
    combineHistory(data, historical);
    ledger = data;
    backtest = historical;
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
load();
