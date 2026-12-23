import { dayKey } from "./stats.mjs?v=02bf6cb638df55b85cc98649e5c34469b906b154";

export function combineHistory(recorded, backtest, source = "combined") {
  if (!["combined", "recorded", "backtest"].includes(source)) throw new Error("Unknown history source");
  if (backtest.version !== 1 || !Array.isArray(backtest.trades)
    || !backtest.coverage || !Number.isFinite(Date.parse(backtest.coverage.start))
    || !Number.isFinite(Date.parse(backtest.coverage.end))
    || new Date(backtest.coverage.start) > new Date(backtest.coverage.end)) {
    throw new Error("Invalid backtest history or coverage");
  }
  const ids = new Set();
  for (const trade of backtest.trades) {
    if (!trade.id || ids.has(trade.id) || !Number.isFinite(Date.parse(trade.entryTime))
      || !Number.isFinite(Date.parse(trade.exitTime)) || new Date(trade.exitTime) <= new Date(trade.entryTime)) {
      throw new Error("Backtest trades must be unique, complete, and chronological");
    }
    ids.add(trade.id);
  }
  const cutoffMs = source === "combined" && backtest.recordedCutoff && Number.isFinite(Date.parse(backtest.recordedCutoff))
    ? Date.parse(backtest.recordedCutoff)
    : null;
  const forward = recorded.trades
    .filter(t => cutoffMs == null || Date.parse(t.entryTime) >= cutoffMs)
    .map(t => ({ ...t, source: "recorded" }));
  const entries = new Set(forward.map(t => dayKey(t.entryTime)));
  if (recorded.position && (cutoffMs == null || Date.parse(recorded.position.entryTime) >= cutoffMs)) {
    entries.add(dayKey(recorded.position.entryTime));
  }
  const historical = backtest.trades.filter(t => source === "backtest" || Boolean(t.optionLeg) || (
    !entries.has(dayKey(t.entryTime)) && !forward.some(f =>
      new Date(t.entryTime) < new Date(f.exitTime ?? "9999-12-31") && new Date(t.exitTime) > new Date(f.entryTime))
  )).map(t => ({ ...t, source: "backtest" }));
  return {
    ...recorded,
    trades: source === "recorded" ? forward : source === "backtest" ? historical : [...historical, ...forward],
    backtestCoverage: source === "recorded" ? null : backtest.coverage,
    recordedObservationDates: source === "backtest" ? [] : recorded.recovery?.observedDates ?? [],
  };
}

export function hasCoverage(ledger, date) {
  const coverage = ledger.backtestCoverage;
  if (coverage && date >= dayKey(coverage.start) && date <= dayKey(coverage.end)) return true;
  if (ledger.recordedObservationDates?.includes(date)) return true;
  // Sparse snapshots prove observed entries/exits, not uninterrupted monitoring between them.
  return ledger.trades.some(t => t.source === "recorded"
    && (dayKey(t.entryTime) === date || (t.exitTime && dayKey(t.exitTime) === date)));
}
