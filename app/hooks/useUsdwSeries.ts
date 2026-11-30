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
import { loadPrincipalSteps, type PrincipalSteps } from "../lib/usdw-series";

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

/**
 * The Portfolio chart's series for the selected balance tab. "all" is cash plus
 * open positions; "shielded" and "unshielded" are just that balance, each with
 * its own transfer history, so the chart and its % follow the tab.
 */
export function useUsdwSeries(
  address: `0x${string}` | undefined,
  balances: { total: number; shielded: number; wallet: number },
  positions: CurvePosition[],
  range: string,
  view: BalanceView = "all",
) {
  const [candles, setCandles] = useState<Record<number, Candle[]>>({});
  const [history, setHistory] = useState<PrincipalSteps>(NO_STEPS);
  const principal = balances.total;
  const demo = useDemoState();
  const demoOn = demoActive();
  // Cash in or out (a faucet claim, deposit or withdrawal) changes the
  // principal, so the transfer history is reloaded to put that step on the chart.
  const cashKey = Math.round(principal * 100);
  const opened = positions.map((position) => position.createdAt).filter((time) => time > 0);
  const earliest = opened.length > 0 ? Math.min(...opened) : 0;
  const windowKey = `${range}:${earliest}`;

  useEffect(() => {
    let cancel = false;
    const now = Date.now();
    const window = curveWindow(range, positions, [], now);
    const historyStart = earliest > 0 ? Math.min(earliest, window.start) : window.start;
    const spec = candleSpec(historyStart, now);
    void Promise.all(
      marketCandleTargets().map(async (target) => {
        const rows = await fetchCandles(target.extendedMarket, spec.interval, spec.limit);
        return [target.marketId, rows] as const;
      }),
    ).then((rows) => {
      if (cancel) return;
      const next: Record<number, Candle[]> = {};
      for (const [marketId, series] of rows) next[marketId] = series;
      setCandles(next);
    });
    return () => {
      cancel = true;
    };
    // positions are read for the window only; mark ticks must not refetch candles
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowKey]);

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
    const timer = window.setTimeout(() => {
      void loadPrincipalSteps(address, range)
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
  }, [address, range, cashKey, demoOn, demo.steps]);

  return useMemo(() => {
    if (view === "shielded") {
      return buildEquityCurve({ principal: balances.shielded, positions: [], candles, steps: history.shielded, range });
    }
    if (view === "unshielded") {
      return buildEquityCurve({ principal: balances.wallet, positions: [], candles, steps: history.wallet, range });
    }
    return buildEquityCurve({ principal, positions, candles, steps: history.total, range });
  }, [view, principal, balances.shielded, balances.wallet, positions, candles, history, range]);
}
