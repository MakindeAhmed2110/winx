import { useEffect, useState } from "react";
import { readLiveCache, writeLiveCache } from "../lib/live-cache";
import { liveMarketFetch, parseMarketStats, type MarketStats } from "../lib/market-stats";

/** A request that hangs past this is dropped so the poll can carry on. */
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * One Extended markets read for every market, shared by every caller (ticker,
 * market picker, positions, Markets board, settlement marks). Per-market polls
 * used to tie up the browser's connections and abort the slower ones; now there
 * is at most one request in flight, and the fastest caller sets the pace.
 */
interface Entry {
  data?: MarketStats;
  error: boolean;
}

const entries = new Map<string, Entry>();
/** Each listener with the market it follows and the interval it asked for. */
const listeners = new Map<() => void, { market: string; every: number }>();
let inflight = false;
let timer: number | undefined;

function entryFor(market: string): Entry {
  let entry = entries.get(market);
  if (!entry) {
    // Start from the last visit's stats (if recent) while the first poll runs.
    const cached = readLiveCache<MarketStats>(`stats:${market}`) ?? undefined;
    entry = { data: cached, error: false };
    entries.set(market, entry);
  }
  return entry;
}

async function fetchAllStats(): Promise<Map<string, MarketStats>> {
  const res = await fetch(`/extended/api/v1/info/markets?_=${Date.now()}`, {
    ...liveMarketFetch,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(String(res.status));
  const body = (await res.json()) as {
    status: string;
    data?: { name?: string; marketStats?: Record<string, string | number> }[];
  };
  if (body.status !== "OK" || !body.data) throw new Error("bad payload");
  const out = new Map<string, MarketStats>();
  for (const row of body.data) {
    if (row.name && row.marketStats) out.set(row.name, parseMarketStats(row.marketStats));
  }
  return out;
}

function poll() {
  timer = undefined;
  inflight = true;
  const followed = new Set([...listeners.values()].map((l) => l.market));
  fetchAllStats()
    .then(
      (all) => {
        for (const market of followed) {
          const entry = entryFor(market);
          const data = all.get(market);
          if (data) {
            entry.data = data;
            entry.error = false;
            writeLiveCache(`stats:${market}`, () => data);
          } else if (!entry.data) {
            entry.error = true;
          }
        }
      },
      () => {
        for (const market of followed) entryFor(market).error = true;
      },
    )
    .finally(() => {
      inflight = false;
      listeners.forEach((_, listener) => listener());
      if (listeners.size === 0) return;
      const every = Math.min(...[...listeners.values()].map((l) => l.every));
      timer = window.setTimeout(poll, every);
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
  entryFor(market);
  listeners.set(listener, { market, every: intervalMs });
  if (!inflight && timer == null) poll();
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.clearTimeout(timer);
    timer = undefined;
  };
}

/** Live Extended market stats via the Vite `/extended` proxy (SPA has no SSR loaders). */
export function useMarketStats(market: string, intervalMs = 3000) {
  const [snap, setSnap] = useState(() => marketStatsSnapshot(market));

  useEffect(() => {
    if (!market) {
      setSnap({ data: undefined, error: false });
      return;
    }
    const pull = () => setSnap(marketStatsSnapshot(market));
    const unsubscribe = subscribeMarketStats(market, intervalMs, pull);
    pull();
    return unsubscribe;
  }, [market, intervalMs]);

  return { data: snap.data, error: snap.error, loading: !snap.data && !snap.error };
}
