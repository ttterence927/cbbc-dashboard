export const HKT_OFFSET = 8 * 60 * 60 * 1000;

export function dayKey(date) {
  return new Date(new Date(date).getTime() + HKT_OFFSET).toISOString().slice(0, 10);
}

export function tradeReturn(trade, tier = "base") {
  const exposure = tier === "leveraged" ? trade.exposureLeveraged : trade.exposure;
  return exposure * (trade.exitPrice / trade.entryPrice - 1);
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
  for (const trade of closed) {
    const value = tradeReturn(trade, tier);
    equity *= 1 + value;
    peak = Math.max(peak, equity);
    drawdown = Math.min(drawdown, equity / peak - 1);
    gains += Math.max(0, value);
    losses += Math.max(0, -value);
    const date = dayKey(trade.exitTime);
    daily.set(date, (daily.get(date) ?? 1) * (1 + value));
  }
  let running = 1;
  const series = Array.from({ length: days }, (_, i) => {
    const date = dayKey(new Date(start.getTime() + i * 86400000));
    const value = (daily.get(date) ?? 1) - 1;
    running *= 1 + value;
    return { date, value, cumulative: running - 1, count: closed.filter(t => dayKey(t.exitTime) === date).length };
  });
  const trades = ledger.trades.filter(t => {
    const time = new Date(t.exitTime ?? t.entryTime);
    return (!t.exitTime || time >= start) && time <= now;
  }).sort((a, b) => new Date(b.exitTime ?? b.entryTime) - new Date(a.exitTime ?? a.entryTime));
  return {
    closed, trades, series, pnl: equity - 1, drawdown,
    wins: closed.filter(t => tradeReturn(t, tier) > 0).length,
    winRate: closed.length ? closed.filter(t => tradeReturn(t, tier) > 0).length / closed.length : null,
    profitFactor: losses ? gains / losses : null,
    gains, losses,
  };
}
