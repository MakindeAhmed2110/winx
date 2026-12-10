import { useEffect, useMemo, useState } from "react";
import { fetchCmcChart, slicePoints } from "../lib/cmc";
import { fetchRhQuote } from "../lib/rh";
import type { MarketStats } from "../lib/market-stats";
import { marketStatsSnapshot, subscribeMarketStats } from "./use-market-stats";
import { MARKET_RANGES, type ListedMarket, type RangeId } from "../lib/markets-board";

export type BoardQuote = {
  stats?: MarketStats;
  closes: number[];
};

const RANGE_SECONDS: Record<RangeId, number> = {
  "1d": 86_400,
  "2d": 172_800,
  "7d": 604_800,
  "2w": 1_209_600,
  "1m": 2_592_000,
};

const CMC_RANGE: Record<RangeId, string> = {
  "1d": "1D",
  "2d": "7D",
  "7d": "7D",
  "2w": "1M",
  "1m": "1M",
};

type Series = { closes: number[]; volume: number };

async function fetchSeries(market: ListedMarket, range: RangeId): Promise<Series> {
  const points = slicePoints(await fetchCmcChart(market.cmcId, CMC_RANGE[range]), RANGE_SECONDS[range]);
  const closes = points.map((point) => point.price);
  const volume = points[points.length - 1]?.volume ?? 0;
  return { closes, volume };
}

function statsFromSeries(closes: number[], volume: number): MarketStats {
  const first = closes[0] ?? 0;
  const last = closes[closes.length - 1] ?? 0;
  return {
    lastPrice: last,
    markPrice: last,
    indexPrice: Number.NaN,
    bidPrice: last,
    askPrice: last,
    dailyChange: last - first,
    dailyChangePct: first ? ((last - first) / first) * 100 : 0,
    dailyHigh: closes.length ? Math.max(...closes) : last,
    dailyLow: closes.length ? Math.min(...closes) : last,
    dailyVolume: volume,
    openInterest: Number.NaN,
    fundingRate: Number.NaN,
    nextFundingTs: 0,
  };
}

/** Markets with neither an Extended book nor a Robinhood quote: stats come from the chart. */
const quoteOnly = (market: ListedMarket) => !market.extendedMarket && !market.rh;

/**
 * Live marks, funding, and range charts for the listed markets. Extended
 * markets use the shared stats poll (use-market-stats); stocks use Robinhood
 * quotes. Charts for every range are loaded up front (and refreshed together),
 * so switching 1D / 2D / 7D / 2W / 1M on the heatmap is instant.
 */
export function useMarketsBoard(listed: ListedMarket[] | null, range: RangeId) {
  const [stats, setStats] = useState<Record<string, MarketStats>>({});
  const [series, setSeries] = useState<Partial<Record<RangeId, Record<string, Series>>>>({});
  const key = listed?.map((market) => market.key).join("|") ?? "";

  // Extended markets: the same shared poll the Perps ticker and picker use.
  useEffect(() => {
    const extended = (listed ?? []).filter((market) => market.extendedMarket);
    if (!extended.length) return;
    const sync = () => {
      setStats((prev) => {
        const merged = { ...prev };
        for (const market of extended) {
          const data = marketStatsSnapshot(market.extendedMarket).data;
          if (data) merged[market.key] = data;
        }
        return merged;
      });
    };
    const unsubscribe = extended.map((market) => subscribeMarketStats(market.extendedMarket, 3_000, sync));
    sync();
    return () => unsubscribe.forEach((stop) => stop());
  }, [key, listed]);

  // Stocks without an Extended book: Robinhood quotes.
  useEffect(() => {
    const quoted = (listed ?? []).filter((market) => !market.extendedMarket && market.rh);
    if (!quoted.length) return;
    let cancelled = false;
    const load = async () => {
      const next: Record<string, MarketStats> = {};
      await Promise.all(
        quoted.map(async (market) => {
          try {
            const quote = await fetchRhQuote(market.rh);
            if (quote.price == null) return;
            next[market.key] = statsFromSeries([quote.price, quote.price], quote.volume ?? 0);
          } catch {
            // keep the last quote
          }
        }),
      );
      if (!cancelled) setStats((prev) => ({ ...prev, ...next }));
    };
    void load();
    const id = window.setInterval(() => void load(), 3_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [key, listed]);

  // Charts for every range; each range lands on its own as soon as it is in.
  useEffect(() => {
    if (!listed?.length) return;
    let cancelled = false;
    const loadRange = async (id: RangeId) => {
      const next: Record<string, Series> = {};
      await Promise.all(
        listed.map(async (market) => {
          if (!market.cmcId) return;
          try {
            next[market.key] = await fetchSeries(market, id);
          } catch {
            next[market.key] = { closes: [], volume: 0 };
          }
        }),
      );
      if (!cancelled) setSeries((prev) => ({ ...prev, [id]: next }));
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
    const current = series[range] ?? {};
    for (const market of listed ?? []) {
      const line = current[market.key];
      const fromChart = quoteOnly(market) && line ? statsFromSeries(line.closes, line.volume) : undefined;
      out[market.key] = { stats: fromChart ?? stats[market.key], closes: line?.closes ?? [] };
    }
    return out;
  }, [listed, stats, series, range]);
}
