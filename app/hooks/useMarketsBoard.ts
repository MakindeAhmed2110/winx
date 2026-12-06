import { useEffect, useMemo, useState } from "react";
import type { MarketStats } from "../lib/market-stats";
import { marketStatsSnapshot, subscribeMarketStats } from "./use-market-stats";
import { MARKET_RANGES, rangeSpec, type ListedMarket, type RangeId } from "../lib/markets-board";

export type BoardQuote = {
  stats?: MarketStats;
  closes: number[];
};

async function fetchCloses(extendedMarket: string, range: RangeId): Promise<number[]> {
  const spec = rangeSpec(range);
  const res = await fetch(
    `/extended/api/v1/info/candles/${encodeURIComponent(extendedMarket)}/trades?interval=${spec.interval}&limit=${spec.limit}`,
    { headers: { Accept: "application/json" } },
  );
  if (!res.ok) return [];
  const body = (await res.json()) as {
    status: string;
    data?: { c: string; T: number }[];
  };
  if (body.status !== "OK" || !body.data) return [];
  return [...body.data]
    .sort((a, b) => a.T - b.T)
    .map((candle) => Number(candle.c))
    .filter((close) => Number.isFinite(close));
}

/**
 * Live Extended marks, funding, and range candles for the listed markets.
 * Candles for every range are loaded up front (and refreshed together), so
 * switching 1D / 2D / 7D / 2W / 1M on the heatmap is instant.
 */
export function useMarketsBoard(listed: ListedMarket[] | null, range: RangeId) {
  const [stats, setStats] = useState<Record<string, MarketStats>>({});
  const [closes, setCloses] = useState<Partial<Record<RangeId, Record<string, number[]>>>>({});
  const key = listed?.map((market) => market.extendedMarket).join("|") ?? "";

  useEffect(() => {
    if (!listed?.length) return;
    // Stats come from the shared per-market poll (use-market-stats), the same
    // one the Perps ticker and picker use, so this page adds no requests of its own.
    const sync = () => {
      setStats((prev) => {
        const merged = { ...prev };
        for (const market of listed) {
          const data = marketStatsSnapshot(market.extendedMarket).data;
          if (data) merged[market.key] = data;
        }
        return merged;
      });
    };
    const unsubscribe = listed.map((market) => subscribeMarketStats(market.extendedMarket, 3_000, sync));
    sync();
    return () => unsubscribe.forEach((stop) => stop());
  }, [key, listed]);

  useEffect(() => {
    if (!listed?.length) return;
    let cancelled = false;

    // Each range lands on its own as soon as its candles are in.
    const loadRange = async (id: RangeId) => {
      const next: Record<string, number[]> = {};
      await Promise.all(
        listed.map(async (market) => {
          try {
            next[market.key] = await fetchCloses(market.extendedMarket, id);
          } catch {
            next[market.key] = [];
          }
        }),
      );
      if (cancelled) return;
      setCloses((prev) => ({ ...prev, [id]: next }));
    };
    const loadAll = () => {
      for (const item of MARKET_RANGES) void loadRange(item.id);
    };

    loadAll();
    const id = window.setInterval(loadAll, 20_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [key, listed]);

  return useMemo(() => {
    const out: Record<string, BoardQuote> = {};
    const current = closes[range] ?? {};
    for (const market of listed ?? []) {
      out[market.key] = { stats: stats[market.key], closes: current[market.key] ?? [] };
    }
    return out;
  }, [listed, stats, closes, range]);
}
