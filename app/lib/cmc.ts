export type CmcPoint = {
  t: number;
  price: number;
  volume: number;
};

export type CmcQuote = {
  price: number | null;
  change: number | null;
  changePct: number | null;
  volume: number | null;
  /** Market cap in USD (the quotes endpoint only; charts don't carry it). */
  marketCap?: number | null;
};

const EMPTY: CmcQuote = { price: null, change: null, changePct: null, volume: null };
const cache = new Map<string, { at: number; points: CmcPoint[] }>();
const inflight = new Map<string, Promise<CmcPoint[]>>();
const quoteCache = new Map<string, { at: number; quotes: Map<number, CmcQuote> }>();
const quoteInflight = new Map<string, Promise<Map<number, CmcQuote>>>();
const TTL_MS = 20_000;

export function quoteFromPoints(points: CmcPoint[]): CmcQuote {
  if (points.length === 0) return EMPTY;
  const first = points[0]!.price;
  const last = points[points.length - 1]!;
  if (!Number.isFinite(first) || !Number.isFinite(last.price) || first === 0) {
    return { price: last.price, change: null, changePct: null, volume: last.volume };
  }
  const change = last.price - first;
  return {
    price: last.price,
    change,
    changePct: (change / first) * 100,
    volume: last.volume,
  };
}

/** Dollar move implied by CoinMarketCap's 24h percent change. */
export function changeFromPct(price: number, changePct: number): number | null {
  if (!Number.isFinite(price) || !Number.isFinite(changePct)) return null;
  const base = 1 + changePct / 100;
  if (base === 0) return null;
  return price - price / base;
}

type CmcUsdQuote = {
  symbol?: string;
  price?: number | null;
  volume_24h?: number | null;
  percent_change_24h?: number | null;
  market_cap?: number | null;
};

let quotesPausedUntil = 0;
let quotesPauseMs = 60_000;

/** Latest CoinMarketCap quotes, including the official 24h percent change. */
export function fetchCmcQuotes(ids: number[]): Promise<Map<number, CmcQuote>> {
  const unique = [...new Set(ids.filter((id) => id > 0))].sort((a, b) => a - b);
  if (unique.length === 0) return Promise.resolve(new Map());
  const key = unique.join(",");
  const hit = quoteCache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return Promise.resolve(hit.quotes);
  // Refused lately (429): no new asks until the pause ends; the last quotes stand.
  if (Date.now() < quotesPausedUntil) {
    return hit ? Promise.resolve(hit.quotes) : Promise.reject(new Error("CoinMarketCap 429"));
  }
  const pending = quoteInflight.get(key);
  if (pending) return pending;
  const run = loadQuotes(unique)
    .then((quotes) => {
      quoteCache.set(key, { at: Date.now(), quotes });
      quotesPauseMs = 60_000;
      return quotes;
    })
    .catch((error: unknown) => {
      if (error instanceof Error && error.message === "CoinMarketCap 429" && Date.now() >= quotesPausedUntil) {
        quotesPausedUntil = Date.now() + quotesPauseMs;
        quotesPauseMs = Math.min(quotesPauseMs * 2, 10 * 60_000);
      }
      if (hit) return hit.quotes;
      throw error;
    })
    .finally(() => {
      quoteInflight.delete(key);
    });
  quoteInflight.set(key, run);
  return run;
}

async function loadQuotes(ids: number[]): Promise<Map<number, CmcQuote>> {
  const res = await fetch(
    `/cmc-pro/public-api/v3/cryptocurrency/quotes/latest?id=${ids.join(",")}&convert=USD`,
    { headers: { Accept: "application/json" } },
  );
  if (!res.ok) throw new Error(`CoinMarketCap ${res.status}`);
  const body = (await res.json()) as {
    data?: { id?: number; quote?: CmcUsdQuote[] }[];
  };
  const out = new Map<number, CmcQuote>();
  for (const row of body.data ?? []) {
    if (!row.id) continue;
    const usd = row.quote?.find((quote) => quote.symbol === "USD") ?? row.quote?.[0];
    if (!usd) continue;
    const price = finiteOrNull(usd.price);
    const changePct = finiteOrNull(usd.percent_change_24h);
    const volume = finiteOrNull(usd.volume_24h);
    out.set(row.id, {
      price,
      changePct,
      change: price != null && changePct != null ? changeFromPct(price, changePct) : null,
      volume,
      marketCap: finiteOrNull(usd.market_cap),
    });
  }
  return out;
}

function finiteOrNull(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) ? value : null;
}

/** Public CoinMarketCap chart. Same payload the site uses, through our proxy. */
/*
 * Charts are asked for gently: CoinMarketCap answers a burst (every market
 * times every range at once) with 429 and then refuses the whole address for
 * a while. So a chart is reused for CHART_TTL_MS, kept in localStorage so a
 * reload paints at once without asking again, at most CHART_AT_ONCE are in
 * flight, and a 429 pauses every chart request, longer each time. While
 * refused or failing, the last good chart is served (up to CHART_KEEP_MS old)
 * rather than none.
 */
const CHART_TTL_MS = 5 * 60_000;
const CHART_KEEP_MS = 6 * 60 * 60_000;
const CHART_AT_ONCE = 3;
const CHART_STORE = "winx:cmc-chart:";
const PAUSE_FIRST_MS = 60_000;
const PAUSE_MOST_MS = 10 * 60_000;
let pausedUntil = 0;
let pauseMs = PAUSE_FIRST_MS;

class CmcRefused extends Error {
  constructor(readonly status: number) {
    super(`CoinMarketCap ${status}`);
  }
}

function storedChart(key: string): { at: number; points: CmcPoint[] } | null {
  try {
    const raw = window.localStorage.getItem(CHART_STORE + key);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { at: number; points: CmcPoint[] };
    if (!Number.isFinite(saved.at) || Date.now() - saved.at > CHART_KEEP_MS) return null;
    return Array.isArray(saved.points) ? saved : null;
  } catch {
    return null;
  }
}

function storeChart(key: string, entry: { at: number; points: CmcPoint[] }) {
  try {
    // A sparkline needs nowhere near CoinMarketCap's full resolution.
    const points = downsample(entry.points, 200);
    window.localStorage.setItem(CHART_STORE + key, JSON.stringify({ at: entry.at, points }));
  } catch {
    // storage full or blocked: memory still has it
  }
}

let live = 0;
const waiting: (() => void)[] = [];
async function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  if (live >= CHART_AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  live += 1;
  try {
    return await task();
  } finally {
    live -= 1;
    waiting.shift()?.();
  }
}

export function fetchCmcChart(id: number, range: string): Promise<CmcPoint[]> {
  const key = `${id}:${range}`;
  let hit = cache.get(key);
  if (!hit && typeof window !== "undefined") {
    const saved = storedChart(key);
    if (saved) {
      hit = saved;
      cache.set(key, saved);
    }
  }
  if (hit && Date.now() - hit.at < CHART_TTL_MS) return Promise.resolve(hit.points);
  if (Date.now() < pausedUntil) {
    return hit ? Promise.resolve(hit.points) : Promise.reject(new CmcRefused(429));
  }
  const pending = inflight.get(key);
  if (pending) return pending;
  const last = hit;
  const run = oneAtATime(() => (Date.now() < pausedUntil ? Promise.reject(new CmcRefused(429)) : load(id, range)))
    .then((points) => {
      const entry = { at: Date.now(), points };
      cache.set(key, entry);
      storeChart(key, entry);
      pauseMs = PAUSE_FIRST_MS;
      return points;
    })
    .catch((error: unknown) => {
      if (error instanceof CmcRefused && error.status === 429 && Date.now() >= pausedUntil) {
        pausedUntil = Date.now() + pauseMs;
        pauseMs = Math.min(pauseMs * 2, PAUSE_MOST_MS);
      }
      if (last) return last.points;
      throw error;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, run);
  return run;
}

async function load(id: number, range: string): Promise<CmcPoint[]> {
  const res = await fetch(
    `/cmc/data-api/v3/cryptocurrency/detail/chart?id=${id}&range=${encodeURIComponent(range)}`,
    { headers: { Accept: "application/json" } },
  );
  if (!res.ok) throw new CmcRefused(res.status);
  const body = (await res.json()) as {
    data?: { points?: Record<string, { v?: number[] }> };
  };
  const raw = body.data?.points;
  if (!raw) return [];
  return Object.entries(raw)
    .map(([stamp, row]) => ({
      t: Number(stamp),
      price: Number(row.v?.[0]),
      volume: Number(row.v?.[1]),
    }))
    .filter((point) => Number.isFinite(point.t) && Number.isFinite(point.price) && point.price > 0)
    .sort((a, b) => a.t - b.t);
}

export function slicePoints(points: CmcPoint[], seconds: number): CmcPoint[] {
  if (points.length === 0) return points;
  const last = points[points.length - 1]!.t;
  const cut = last - seconds;
  const sliced = points.filter((point) => point.t >= cut);
  return sliced.length >= 2 ? sliced : points;
}

export function downsample(points: CmcPoint[], max: number): CmcPoint[] {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  const out: CmcPoint[] = [];
  for (let i = 0; i < max; i += 1) {
    out.push(points[Math.round(i * step)]!);
  }
  return out;
}
