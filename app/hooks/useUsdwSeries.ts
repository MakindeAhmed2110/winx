import { useEffect, useMemo, useState } from "react";
import {
  buildEquityCurve,
  candleSpec,
  curveWindow,
  marketCandleTargets,
  type Candle,
  type CurvePosition,
} from "../lib/portfolio-curve";
import { demoActive, useDemoState } from "../lib/demo-account";
import { historyDays, loadPrincipalSteps, WIDEST_HISTORY, type PrincipalSteps } from "../lib/usdw-series";

const FALLBACKS = ["PT5M", "PT15M", "PT30M", "PT1H", "PT4H", "P1D"];

async function fetchCandles(market: string, interval: string, limit: number): Promise<Candle[]> {
  const order = [interval, ...FALLBACKS.filter((item) => item !== interval)];
  for (const item of order) {
    try {
      const res = await fetch(
        `/extended/api/v1/info/candles/${encodeURIComponent(market)}/trades?interval=${item}&limit=${limit}`,
        { headers: { Accept: "application/json" } },
      );
      if (!res.ok) continue;
      const body = (await res.json()) as { status?: string; data?: { c?: string; T?: number }[] };
      if (body.status !== "OK" || !Array.isArray(body.data) || body.data.length < 2) continue;
      const rows = body.data
        .map((row) => {
          const raw = Number(row.T ?? 0);
          return { t: raw > 1e12 ? raw : raw * 1000, c: Number(row.c) };
        })
        .filter((row) => row.t > 0 && Number.isFinite(row.c) && row.c > 0)
        .sort((a, b) => a.t - b.t);
      if (rows.length >= 2) return rows;
    } catch {
      // try the next interval
    }
  }
  return [];
}

/** The Portfolio balance tabs: everything, the shielded notes, or the wallet. */
export type BalanceView = "all" | "shielded" | "unshielded";

const NO_STEPS: PrincipalSteps = { total: [], wallet: [], shielded: [] };

/** The Portfolio chart's ranges (PortfolioPage's range buttons). */
const RANGES = ["1D", "2D", "7D", "2W", "1M", "All"];

const DAY = 86_400_000;

/**
 * The Portfolio chart's series for the selected balance tab. "all" is cash plus
 * open positions; "shielded" is the shielded notes plus the private positions
 * and "unshielded" the wallet, each with its own transfer history, so the
 * chart and its % follow the tab.
 */
export function useUsdwSeries(
  address: `0x${string}` | undefined,
  balances: { total: number; shielded: number; wallet: number },
  positions: CurvePosition[],
  range: string,
  view: BalanceView = "all",
) {
  // Candles and transfer history for every range are loaded up front, so
  // switching range draws the right line at once and the chart can morph
  // straight to it, with no second jump when data for the new window lands.
  const [candles, setCandles] = useState<Record<string, Record<number, Candle[]>>>({});
  const [history, setHistory] = useState<PrincipalSteps>(NO_STEPS);
  const principal = balances.total;
  const demo = useDemoState();
  const demoOn = demoActive();
  // Cash in or out (a faucet claim, deposit or withdrawal) changes the
  // principal, so the transfer history is reloaded to put that step on the chart.
  const cashKey = Math.round(principal * 100);
  const opened = positions.map((position) => position.createdAt).filter((time) => time > 0);
  const earliest = opened.length > 0 ? Math.min(...opened) : 0;

  useEffect(() => {
    let cancel = false;
    const now = Date.now();
    // Ranges that need the same candles share one fetch.
    const specs = new Map<string, { interval: string; limit: number; ranges: string[] }>();
    for (const item of RANGES) {
      const window = curveWindow(item, positions, [], now);
      const historyStart = earliest > 0 ? Math.min(earliest, window.start) : window.start;
      const spec = candleSpec(historyStart, now);
      const id = `${spec.interval}:${spec.limit}`;
      const entry = specs.get(id) ?? { ...spec, ranges: [] };
      entry.ranges.push(item);
      specs.set(id, entry);
    }
    for (const spec of specs.values()) {
      void Promise.all(
        marketCandleTargets().map(async (target) => {
          const rows = await fetchCandles(target.extendedMarket, spec.interval, spec.limit);
          return [target.marketId, rows] as const;
        }),
      ).then((rows) => {
        if (cancel) return;
        const next: Record<number, Candle[]> = {};
        for (const [marketId, series] of rows) next[marketId] = series;
        setCandles((prev) => {
          const merged = { ...prev };
          for (const item of spec.ranges) merged[item] = next;
          return merged;
        });
      });
    }
    return () => {
      cancel = true;
    };
    // positions are read for the window only; mark ticks must not refetch candles
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [earliest]);

  useEffect(() => {
    if (demoOn) {
      // The demo records faucet, deposit and withdraw, which all move the
      // wallet; it doesn't record shielding, so its shielded view stays flat.
      setHistory({ total: demo.steps, wallet: demo.steps, shielded: [] });
      return;
    }
    if (!address) {
      setHistory(NO_STEPS);
      return;
    }
    let cancel = false;
    // Wallet and shielded balances refresh separately, so wait for both to settle.
    // The widest range's history covers every narrower range, so it's loaded once.
    const timer = window.setTimeout(() => {
      void loadPrincipalSteps(address, WIDEST_HISTORY)
        .then((next) => {
          if (!cancel) setHistory(next);
        })
        .catch(() => {
          // Keep the last history rather than flattening the chart on a failed reload.
        });
    }, 1_200);
    return () => {
      cancel = true;
      window.clearTimeout(timer);
    };
  }, [address, cashKey, demoOn, demo.steps]);

  // Each range reads only its own days of history, as when it loaded its own.
  const steps = useMemo(() => {
    if (demoOn) return history;
    const since = Date.now() - historyDays(range) * DAY;
    const keep = (list: PrincipalSteps["total"]) => list.filter((step) => step.t >= since);
    return { total: keep(history.total), wallet: keep(history.wallet), shielded: keep(history.shielded) };
  }, [history, range, demoOn]);

  // Until this range's candles are in, use any range's so the curve isn't flat.
  const rangeCandles = candles[range] ?? Object.values(candles)[0] ?? {};

  return useMemo(() => {
    // All three are built so the chart tooltip can show the split at any time.
    const total = buildEquityCurve({ principal, positions, candles: rangeCandles, steps: steps.total, range });
    // Shielded holds the private positions (balances.shielded includes their margin).
    const shielded = buildEquityCurve({ principal: balances.shielded, positions, candles: rangeCandles, steps: steps.shielded, range });
    const unshielded = buildEquityCurve({ principal: balances.wallet, positions: [], candles: rangeCandles, steps: steps.wallet, range });
    const shown = view === "shielded" ? shielded : view === "unshielded" ? unshielded : total;
    /** Total, shielded and unshielded USDW at time t (the chart tooltip). */
    const breakdown = (t: number) => ({
      total: total.sample(t, 0),
      shielded: shielded.sample(t, 0),
      unshielded: unshielded.sample(t, 0),
    });
    return { ...shown, breakdown };
  }, [view, principal, balances.shielded, balances.wallet, positions, rangeCandles, steps, range]);
}
