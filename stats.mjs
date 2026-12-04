export const HKT_OFFSET = 8 * 60 * 60 * 1000;
const TRADING_DAYS_PER_YEAR = 252;

export function dayKey(date) {
  return new Date(new Date(date).getTime() + HKT_OFFSET).toISOString().slice(0, 10);
}

export function tradeReturn(trade, tier = "base") {
  const exposure = tier === "leveraged" ? trade.exposureLeveraged : trade.exposure;
  return exposure * (trade.exitPrice / trade.entryPrice - 1);
}

export function tradeExposure(trade, tier = "base") {
  return tier === "leveraged" ? trade.exposureLeveraged : trade.exposure;
}

export function holdingHours(trade) {
  if (!trade.exitTime) return null;
  const diff = (new Date(trade.exitTime) - new Date(trade.entryTime)) / 3600000;
  return Number.isFinite(diff) && diff >= 0 ? diff : null;
}

function summarizeGroup(trades, tier) {
  const returns = trades.map(t => tradeReturn(t, tier));
  const wins = returns.filter(v => v > 0);
  const losses = returns.filter(v => v < 0);
  const breakeven = returns.length - wins.length - losses.length;
  const gains = wins.reduce((sum, v) => sum + v, 0);
  const lossMag = losses.reduce((sum, v) => sum - v, 0);
  const equity = returns.reduce((eq, v) => eq * (1 + v), 1);
  const avgReturn = returns.length ? returns.reduce((sum, v) => sum + v, 0) / returns.length : null;
  const avgWin = wins.length ? gains / wins.length : null;
  const avgLoss = losses.length ? -lossMag / losses.length : null;
  const payoffRatio = avgWin != null && avgLoss != null && avgLoss < 0 ? avgWin / Math.abs(avgLoss) : null;
  const hours = trades.map(holdingHours).filter(v => v != null);
  const avgHoldingHours = hours.length ? hours.reduce((sum, v) => sum + v, 0) / hours.length : null;
  let stopLossExits = 0;
  let takeProfitExits = 0;
  let rebalanceExits = 0;
  for (const trade of trades) {
    if (trade.exitReason === "stop_loss") stopLossExits += 1;
    else if (trade.exitReason === "take_profit") takeProfitExits += 1;
    else if (trade.exitReason === "rebalance") rebalanceExits += 1;
  }
  return {
    count: trades.length,
    wins: wins.length,
    losses: losses.length,
    breakeven,
    winRate: trades.length ? wins.length / trades.length : null,
    pnl: equity - 1,
    profitFactor: lossMag > 0 ? gains / lossMag : null,
    payoffRatio,
    avgReturn,
    avgWin,
    avgLoss,
    bestTrade: returns.length ? Math.max(...returns) : null,
    worstTrade: returns.length ? Math.min(...returns) : null,
    avgHoldingHours,
    stopLossExits,
    takeProfitExits,
    rebalanceExits,
  };
}

export function computeSharpe(dailyReturns, periodsPerYear = TRADING_DAYS_PER_YEAR) {
  if (!Array.isArray(dailyReturns) || dailyReturns.length < 2) return null;
  const n = dailyReturns.length;
  const mean = dailyReturns.reduce((sum, v) => sum + v, 0) / n;
  const variance = dailyReturns.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (n - 1);
  const std = Math.sqrt(variance);
  if (!Number.isFinite(std) || std <= 1e-12) return null;
  return (mean / std) * Math.sqrt(periodsPerYear);
}

export function computeSortino(dailyReturns, periodsPerYear = TRADING_DAYS_PER_YEAR) {
  if (!Array.isArray(dailyReturns) || dailyReturns.length < 2) return null;
  const n = dailyReturns.length;
  const mean = dailyReturns.reduce((sum, v) => sum + v, 0) / n;
  const downsideSq = dailyReturns.reduce((sum, v) => sum + (v < 0 ? v * v : 0), 0) / n;
  const downsideDev = Math.sqrt(downsideSq);
  if (!Number.isFinite(downsideDev) || downsideDev <= 1e-12) return null;
  return (mean / downsideDev) * Math.sqrt(periodsPerYear);
}

export function computeAnnVol(dailyReturns, periodsPerYear = TRADING_DAYS_PER_YEAR) {
  if (!Array.isArray(dailyReturns) || dailyReturns.length < 2) return null;
  const n = dailyReturns.length;
  const mean = dailyReturns.reduce((sum, v) => sum + v, 0) / n;
  const variance = dailyReturns.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (n - 1);
  const std = Math.sqrt(variance);
  return Number.isFinite(std) ? std * Math.sqrt(periodsPerYear) : null;
}

export function summarize(ledger, days = 30, tier = "base", now = new Date()) {
  const today = dayKey(now);
  const end = new Date(`${today}T00:00:00+08:00`);
  const start = new Date(end.getTime() - (days - 1) * 86400000);
  const closed = ledger.trades
    .filter(t => t.exitTime && new Date(t.exitTime) >= start && new Date(t.exitTime) <= now)
    .sort((a, b) => new Date(a.exitTime) - new Date(b.exitTime));
  const daily = new Map();
  let equity = 1;
  let peak = 1;
  let drawdown = 0;
  let gains = 0;
  let losses = 0;
  let winStreak = 0;
  let lossStreak = 0;
  let maxWinStreak = 0;
  let maxLossStreak = 0;
  let exposureSum = 0;
  let peakExposure = 0;
  const exits = {
    take_profit: { count: 0, wins: 0, pnlSum: 0 },
    stop_loss: { count: 0, wins: 0, pnlSum: 0 },
    rebalance: { count: 0, wins: 0, pnlSum: 0 },
    other: { count: 0, wins: 0, pnlSum: 0 },
  };
  for (const trade of closed) {
    const value = tradeReturn(trade, tier);
    const absExp = Math.abs(tradeExposure(trade, tier));
    exposureSum += absExp;
    peakExposure = Math.max(peakExposure, absExp);
    equity *= 1 + value;
    peak = Math.max(peak, equity);
    drawdown = Math.min(drawdown, equity / peak - 1);
    gains += Math.max(0, value);
    losses += Math.max(0, -value);
    if (value > 0) {
      winStreak += 1;
      lossStreak = 0;
      maxWinStreak = Math.max(maxWinStreak, winStreak);
    } else if (value < 0) {
      lossStreak += 1;
      winStreak = 0;
      maxLossStreak = Math.max(maxLossStreak, lossStreak);
    } else {
      winStreak = 0;
      lossStreak = 0;
    }
    const reasonKey = Object.prototype.hasOwnProperty.call(exits, trade.exitReason) ? trade.exitReason : "other";
    exits[reasonKey].count += 1;
    if (value > 0) exits[reasonKey].wins += 1;
    exits[reasonKey].pnlSum += value;
    const date = dayKey(trade.exitTime);
    daily.set(date, (daily.get(date) ?? 1) * (1 + value));
  }
  let running = 1;
  let runningPeak = 1;
  const series = Array.from({ length: days }, (_, i) => {
    const date = dayKey(new Date(start.getTime() + i * 86400000));
    const value = (daily.get(date) ?? 1) - 1;
    running *= 1 + value;
    runningPeak = Math.max(runningPeak, running);
    return {
      date,
      value,
      cumulative: running - 1,
      drawdown: running / runningPeak - 1,
      count: closed.filter(t => dayKey(t.exitTime) === date).length,
    };
  });
  const activeDailyReturns = series.filter(p => p.count > 0).map(p => p.value);
  const sharpe = computeSharpe(activeDailyReturns);
  const sortino = computeSortino(activeDailyReturns);
  const annVol = computeAnnVol(activeDailyReturns);
  const allGroup = summarizeGroup(closed, tier);
  const longGroup = summarizeGroup(closed.filter(t => t.direction === "LONG"), tier);
  const shortGroup = summarizeGroup(closed.filter(t => t.direction === "SHORT"), tier);
  const trades = ledger.trades.filter(t => {
    const time = new Date(t.exitTime ?? t.entryTime);
    return (!t.exitTime || time >= start) && time <= now;
  }).sort((a, b) => new Date(b.exitTime ?? b.entryTime) - new Date(a.exitTime ?? a.entryTime));
  const pnl = equity - 1;
  return {
    closed,
    trades,
    series,
    pnl,
    drawdown,
    wins: allGroup.wins,
    lossesCount: allGroup.losses,
    breakevenCount: allGroup.breakeven,
    winRate: allGroup.winRate,
    profitFactor: losses ? gains / losses : null,
    payoffRatio: allGroup.payoffRatio,
    recoveryFactor: drawdown < 0 ? pnl / Math.abs(drawdown) : null,
    gains,
    losses,
    sharpe,
    sortino,
    annVol,
    activeDays: activeDailyReturns.length,
    avgReturn: allGroup.avgReturn,
    avgWin: allGroup.avgWin,
    avgLoss: allGroup.avgLoss,
    bestTrade: allGroup.bestTrade,
    worstTrade: allGroup.worstTrade,
    avgHoldingHours: allGroup.avgHoldingHours,
    maxWinStreak,
    maxLossStreak,
    avgExposure: closed.length ? exposureSum / closed.length : null,
    peakExposure: closed.length ? peakExposure : null,
    bySide: { all: allGroup, long: longGroup, short: shortGroup },
    exits,
  };
}

export function rollingMetrics(ledger, tier = "base", now = new Date()) {
  const result = {};
  for (const windowDays of [7, 14, 30, 90, 180]) {
    const s = summarize(ledger, windowDays, tier, now);
    result[`d${windowDays}`] = {
      days: windowDays,
      pnl: s.pnl,
      winRate: s.winRate,
      wins: s.wins,
      closedCount: s.closed.length,
      sharpe: s.sharpe,
      drawdown: s.drawdown,
      profitFactor: s.profitFactor,
      activeDays: s.activeDays,
    };
  }
  return result;
}
