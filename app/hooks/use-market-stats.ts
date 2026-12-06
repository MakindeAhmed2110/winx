import { useEffect, useState } from "react";
import { readLiveCache, writeLiveCache } from "../lib/live-cache";
import { extendedMarketStatsUrl, liveMarketFetch, parseMarketStats, type MarketStats } from "../lib/market-stats";

/** A request that hangs past this is dropped so the poll can carry on. */
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * One poll per market, shared by every caller (ticker, market picker, positions,
 * Markets board). Each caller used to poll on its own and abort its last request
 * whenever the next tick came round; through the dev proxy those overlapping
 * requests took every connection the browser allows per host, so images and
 * scripts queued behind them. Now there is at most one request per market in
 * flight, the next one waits for it, and new callers start from the cache.
 */
interface Entry {
  data?: MarketStats;
  error: boolean;
  /** Each listener and the interval it asked for; the fastest one sets the pace. */
  listeners: Map<() => void, number>;
  inflight: boolean;
  timer?: number;
}

const entries = new Map<string, Entry>();

function entryFor(market: string): Entry {
  let entry = entries.get(market);
  if (!entry) {
    // Start from the last visit's stats (if recent) while the first poll runs.
    const cached = readLiveCache<MarketStats>(`stats:${market}`) ?? undefined;
    entry = { data: cached, error: false, listeners: new Map(), inflight: false };
    entries.set(market, entry);
  }
  return entry;
}

async function fetchMarketStats(market: string): Promise<MarketStats> {
  const res = await fetch(extendedMarketStatsUrl(market), {
    ...liveMarketFetch,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(String(res.status));
  const body = (await res.json()) as {
    status: string;
    data?: { marketStats: Record<string, string | number> }[];
  };
  if (body.status !== "OK" || !body.data?.[0]?.marketStats) {
    throw new Error("bad payload");
  }
  return parseMarketStats(body.data[0].marketStats);
}

function poll(market: string, entry: Entry) {
  entry.timer = undefined;
  entry.inflight = true;
  fetchMarketStats(market)
    .then(
      (data) => {
        entry.data = data;
        writeLiveCache(`stats:${market}`, () => data);
        entry.error = false;
      },
      () => {
        entry.error = true;
      },
    )
    .finally(() => {
      entry.inflight = false;
      entry.listeners.forEach((_, listener) => listener());
      if (entry.listeners.size === 0) return;
      const every = Math.min(...entry.listeners.values());
      entry.timer = window.setTimeout(() => poll(market, entry), every);
    });
}

/** Latest cached stats for `market` (undefined until its first answer). */
export function marketStatsSnapshot(market: string): { data?: MarketStats; error: boolean } {
  const entry = entries.get(market);
  return { data: entry?.data, error: entry?.error ?? false };
}

/**
 * Join the shared poll for `market`; `listener` runs after every answer.
 * Returns the unsubscribe. The poll stops when nobody is listening and the
 * last answer stays cached for whoever comes next.
 */
export function subscribeMarketStats(market: string, intervalMs: number, listener: () => void): () => void {
  const entry = entryFor(market);
  entry.listeners.set(listener, intervalMs);
  if (!entry.inflight && entry.timer == null) poll(market, entry);
  return () => {
    entry.listeners.delete(listener);
    if (entry.listeners.size > 0) return;
    window.clearTimeout(entry.timer);
    entry.timer = undefined;
  };
}

/** Live Extended market stats via the Vite `/extended` proxy (SPA has no SSR loaders). */
export function useMarketStats(market: string, intervalMs = 3000) {
  const [snap, setSnap] = useState(() => marketStatsSnapshot(market));

  useEffect(() => {
    if (!market) return;
    const pull = () => setSnap(marketStatsSnapshot(market));
    const unsubscribe = subscribeMarketStats(market, intervalMs, pull);
    pull();
    return unsubscribe;
  }, [market, intervalMs]);

  return { data: snap.data, error: snap.error, loading: !snap.data && !snap.error };
}
