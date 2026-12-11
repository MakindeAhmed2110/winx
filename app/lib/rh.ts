export type RhQuote = { price: number | null; volume: number | null };

/**
 * Many components show the same stock (ticker, order form, picker rows,
 * settlement marks, Markets), each polling on its own. One request per symbol
 * now serves them all for a while, so Robinhood stops refusing (503).
 */
const QUOTE_TTL_MS = 15_000;
const PAUSE_MS = 30_000;
const cache = new Map<string, { at: number; quote: RhQuote }>();
const inflight = new Map<string, Promise<RhQuote>>();
let pausedUntil = 0;

export function fetchRhQuote(symbol: string): Promise<RhQuote> {
  if (!symbol) return Promise.resolve({ price: null, volume: null });
  const hit = cache.get(symbol);
  if (hit && Date.now() - hit.at < QUOTE_TTL_MS) return Promise.resolve(hit.quote);
  // Refused lately: no new asks until the pause ends; the last quote stands.
  if (Date.now() < pausedUntil) {
    return hit ? Promise.resolve(hit.quote) : Promise.reject(new Error("Robinhood paused"));
  }
  const pending = inflight.get(symbol);
  if (pending) return pending;
  const run = loadRhQuote(symbol)
    .then((quote) => {
      cache.set(symbol, { at: Date.now(), quote });
      return quote;
    })
    .catch((error: unknown) => {
      if (error instanceof Error && /HTTP (429|503)/.test(error.message)) pausedUntil = Date.now() + PAUSE_MS;
      if (hit) return hit.quote;
      throw error;
    })
    .finally(() => inflight.delete(symbol));
  inflight.set(symbol, run);
  return run;
}

async function loadRhQuote(symbol: string): Promise<RhQuote> {
  const res = await fetch(`/rhj/prices/${encodeURIComponent(symbol)}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Robinhood HTTP ${res.status}`);
  const body = (await res.json()) as {
    quotes?: { tokenBid?: string; tokenAsk?: string; dailyTradingVolume?: string }[];
  };
  const quote = body.quotes?.[0];
  const bid = Number(quote?.tokenBid);
  const ask = Number(quote?.tokenAsk);
  const mid = (bid + ask) / 2;
  const volume = Number(quote?.dailyTradingVolume);
  return {
    price: Number.isFinite(mid) && mid > 0 ? mid : null,
    volume: Number.isFinite(volume) && volume > 0 ? volume : null,
  };
}
