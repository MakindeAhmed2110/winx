import { useEffect, useMemo, useState } from "react";
import { fetchCmcChart, slicePoints } from "../lib/cmc";
import { fetchRhQuote } from "../lib/rh";
import type { MarketStats } from "../lib/market-stats";
import { marketStatsSnapshot, subscribeMarketStats } from "./use-market-stats";
import { MARKET_RANGES, type ListedMarket, type RangeId } from "../lib/markets-board";

export type BoardQuote = {
  stats?: MarketStats;
  closes: number[];
  /** The venue's own 24h move (Extended, or Hyperliquid for stocks), for when CoinMarketCap's is missing. */
  dayMove?: { change: number; changePct: number };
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

/** How often the range charts are asked for again (lib/cmc reuses a chart for 5 min). */
const CHART_REFRESH_MS = 5 * 60_000;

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

/**
 * Stocks have no Extended book, so their oracle price, funding and open
 * interest come from Hyperliquid's stock perps (the "xyz" exchange, mainnet
 * market data whatever network Winx trades on): one request covers them all.
 */
const HL_INFO = "https://api.hyperliquid.xyz/info";
const HL_STOCK_DEX = "xyz";
const HL_STOCK_POLL_MS = 10_000;
type StockRef = {
  oracle: number;
  mark: number;
  fundingPct: number;
  openInterestUsd: number;
  prevDay: number;
};

async function fetchStockRefs(): Promise<Map<string, StockRef>> {
  const res = await fetch(HL_INFO, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "metaAndAssetCtxs", dex: HL_STOCK_DEX }),
  });
  if (!res.ok) throw new Error(`Hyperliquid ${res.status}`);
  const [meta, ctxs] = (await res.json()) as [
    { universe: { name: string; isDelisted?: boolean }[] },
    { oraclePx?: string; markPx?: string; funding?: string; openInterest?: string; prevDayPx?: string }[],
  ];
  const out = new Map<string, StockRef>();
  meta.universe.forEach((asset, i) => {
    const ctx = ctxs[i];
    if (!ctx || asset.isDelisted) return;
    const oracle = Number(ctx.oraclePx);
    const funding = Number(ctx.funding);
    const oi = Number(ctx.openInterest);
    if (!(oracle > 0) || !Number.isFinite(funding) || !Number.isFinite(oi)) return;
    // "xyz:NVDA" -> "NVDA". Funding is hourly; open interest is in shares.
    out.set(asset.name.split(":").pop() ?? asset.name, {
      oracle,
      mark: Number(ctx.markPx) || oracle,
      fundingPct: funding * 100,
      openInterestUsd: oi * oracle,
      prevDay: Number(ctx.prevDayPx) || 0,
    });
  });
  return out;
}

/** Hyperliquid pays funding on the hour. */
const nextHourMs = () => Math.ceil((Date.now() + 1) / 3_600_000) * 3_600_000;

/** Markets with neither an Extended book nor a Robinhood quote: stats come from the chart. */
const quoteOnly = (market: ListedMarket) => !market.extendedMarket && !market.rh;

/**
 * Live marks, funding, and range charts for the listed markets. Extended
 * markets use the shared stats poll (use-market-stats); stocks use Robinhood
 * quotes. Charts for every range are loaded up front, one range after another
 * (CoinMarketCap refuses a burst), so switching 1D / 2D / 7D / 2W / 1M on the
 * heatmap is instant; they refresh every CHART_REFRESH_MS, and a chart that
 * fails to load keeps the last one shown.
 */
export function useMarketsBoard(listed: ListedMarket[] | null, range: RangeId) {
  const [stats, setStats] = useState<Record<string, MarketStats>>({});
  const [series, setSeries] = useState<Partial<Record<RangeId, Record<string, Series>>>>({});
  const [stockRefs, setStockRefs] = useState<Map<string, StockRef>>(new Map());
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

  // Stocks: oracle, funding and open interest from Hyperliquid's stock perps.
  useEffect(() => {
    if (!(listed ?? []).some((market) => !market.extendedMarket)) return;
    let cancelled = false;
    const load = async () => {
      try {
        const refs = await fetchStockRefs();
        if (!cancelled) setStockRefs(refs);
      } catch {
        // keep the last ones
      }
    };
    void load();
    const id = window.setInterval(() => void load(), HL_STOCK_POLL_MS);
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
            // not in this time: the chart already shown stays
          }
        }),
      );
      if (!cancelled) setSeries((prev) => ({ ...prev, [id]: { ...prev[id], ...next } }));
    };
    const loadAll = async () => {
      for (const item of MARKET_RANGES) {
        if (cancelled) return;
        await loadRange(item.id);
      }
    };
    void loadAll();
    const id = window.setInterval(() => void loadAll(), CHART_REFRESH_MS);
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
      let marketStats = fromChart ?? stats[market.key];
      const ref = market.extendedMarket ? undefined : stockRefs.get(market.symbol);
      if (ref) {
        marketStats = {
          ...(marketStats ?? statsFromSeries([ref.mark, ref.mark], 0)),
          indexPrice: ref.oracle,
          fundingRate: ref.fundingPct,
          nextFundingTs: nextHourMs(),
          openInterest: ref.openInterestUsd,
        };
      }
      let dayMove: BoardQuote["dayMove"];
      if (ref && ref.prevDay > 0) {
        dayMove = { change: ref.mark - ref.prevDay, changePct: ((ref.mark - ref.prevDay) / ref.prevDay) * 100 };
      } else if (market.extendedMarket && marketStats && Number.isFinite(marketStats.dailyChangePct)) {
        dayMove = { change: marketStats.dailyChange, changePct: marketStats.dailyChangePct };
      }
      out[market.key] = { stats: marketStats, closes: line?.closes ?? [], dayMove };
    }
    return out;
  }, [listed, stats, series, range, stockRefs]);
}
