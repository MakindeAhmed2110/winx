import { HttpTransport, InfoClient, SubscriptionClient, WebSocketTransport } from "@nktkas/hyperliquid";

/**
 * Candles for the price chart, from Hyperliquid mainnet: real market prices,
 * free and read-only. History comes over HTTP, the running candle over a
 * WebSocket. Nothing here needs an account.
 */
export type Bar = { t: number; o: number; h: number; l: number; c: number };

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const INTERVAL_MS = {
  "1m": MIN,
  "5m": 5 * MIN,
  "15m": 15 * MIN,
  "1h": HOUR,
  "4h": 4 * HOUR,
  "12h": 12 * HOUR,
  "1d": DAY,
  "3d": 3 * DAY,
  "1w": 7 * DAY,
} as const;
export type Interval = keyof typeof INTERVAL_MS;
const INTERVALS = Object.keys(INTERVAL_MS) as Interval[];

/** Minutes are lower-case "m", so 10m (minutes) never reads as 1M (a month). */
export type RangeId =
  | "5m"
  | "10m"
  | "1H"
  | "4H"
  | "6H"
  | "12H"
  | "1D"
  | "5D"
  | "1M"
  | "3M"
  | "6M"
  | "YTD"
  | "1Y"
  | "5Y"
  | "All";
/** On the toolbar, shortest first. */
export const RANGE_IDS: readonly RangeId[] = ["5m", "1H", "4H", "1D", "5D", "1M", "6M", "1Y"];
/** Rarely used: in the dropdown on the last range before All. */
export const MORE_RANGE_IDS: readonly RangeId[] = ["10m", "6H", "12H", "3M", "YTD", "5Y"];

/** What the chart shows: a preset, or two dates picked in the calendar. */
export type ChartRange = { id: RangeId } | { id: "custom"; from: number; to: number };

/** The candle size that fills `span` with at most 200 candles. */
export function intervalFor(span: number): Interval {
  return INTERVALS.find((i) => span / INTERVAL_MS[i] <= 200) ?? "1w";
}

/** `from` is null for All: it starts at the first candle there is. */
export function resolveRange(range: ChartRange, now: number): { interval: Interval; from: number | null; to: number } {
  if (range.id === "custom") {
    return { interval: intervalFor(range.to - range.from), from: range.from, to: range.to };
  }
  const back = (days: number, interval: Interval) => ({ interval, from: now - days * DAY, to: now });
  const backMs = (ms: number, interval: Interval) => ({ interval, from: now - ms, to: now });
  switch (range.id) {
    // One-minute candles are the smallest there are; the chart shows at least eight.
    case "5m":
      return backMs(5 * MIN, "1m");
    case "10m":
      return backMs(10 * MIN, "1m");
    case "1H":
      return backMs(HOUR, "1m");
    case "4H":
      return backMs(4 * HOUR, "5m");
    case "6H":
      return backMs(6 * HOUR, "5m");
    case "12H":
      return backMs(12 * HOUR, "5m");
    case "1D":
      return back(1, "15m");
    case "5D":
      return back(5, "1h");
    case "1M":
      return back(30, "4h");
    case "3M":
      return back(91, "12h");
    case "6M":
      return back(182, "1d");
    case "YTD": {
      const from = new Date(new Date(now).getFullYear(), 0, 1).getTime();
      return { interval: intervalFor(now - from), from, to: now };
    }
    case "1Y":
      return back(365, "3d");
    case "5Y":
      return back(5 * 365, "1w");
    case "All":
      return { interval: "1w", from: null, to: now };
  }
}

/** Candles asked for beyond the visible ones, and per page when scrolling back. */
export const PAGE = 300;

let info: InfoClient | null = null;
let live: SubscriptionClient | null = null;

type RawBar = { t: number; o: string; h: string; l: string; c: string };
const toBar = (r: RawBar): Bar => ({ t: r.t, o: Number(r.o), h: Number(r.h), l: Number(r.l), c: Number(r.c) });

export async function fetchBars(coin: string, interval: Interval, from: number, to: number): Promise<Bar[]> {
  info ??= new InfoClient({ transport: new HttpTransport({ timeout: 15_000 }) });
  const rows = await info.candleSnapshot({
    coin,
    interval,
    startTime: Math.max(0, Math.floor(from)),
    endTime: Math.floor(to),
  });
  return rows.map(toBar).sort((a, b) => a.t - b.t);
}

/** Follows the running candle. Returns a stop function. */
export function watchBar(coin: string, interval: Interval, onBar: (bar: Bar) => void): () => void {
  live ??= new SubscriptionClient({ transport: new WebSocketTransport() });
  let stopped = false;
  let stop: (() => void) | null = null;
  live
    .candle({ coin, interval }, (event) => {
      if (!stopped && event.s === coin && event.i === interval) onBar(toBar(event));
    })
    .then((sub) => {
      stop = () => void sub.unsubscribe().catch(() => {});
      if (stopped) stop();
    })
    // The chart also refetches every so often, so a dead socket only slows it.
    .catch(() => {});
  return () => {
    stopped = true;
    stop?.();
  };
}

/** Adds `next` to `bars` (both sorted), newer data winning on the same time. */
export function mergeBars(bars: readonly Bar[], next: readonly Bar[]): Bar[] {
  if (!bars.length) return [...next];
  if (!next.length) return [...bars];
  const map = new Map(bars.map((b) => [b.t, b]));
  for (const b of next) map.set(b.t, b);
  return [...map.values()].sort((a, b) => a.t - b.t);
}
