import { useEffect, useState } from "react";
import { readLiveCache, writeLiveCache } from "../lib/live-cache";

const EXTENDED_STREAM = "wss://api.starknet.extended.exchange/stream.extended.exchange/v1";
/** Coalesce the 100ms Extended pushes into fewer React renders. */
const FLUSH_MS = 200;
/**
 * A stream stays open this long after its last viewer leaves (switching the
 * Order book / Trades tabs, collapsing the book), so coming back shows the
 * live data at once instead of reconnecting from empty.
 */
const LINGER_MS = 120_000;
/**
 * Price levels per side saved for the next refresh: the ones nearest the touch.
 * Enough for the widest grouping (6 rows of the largest tick); the full book
 * runs to thousands of levels.
 */
const CACHED_LEVELS = 600;
/** Trades kept per market, more than any view shows. */
const TRADE_CACHE = 50;

export interface BookLevel {
  price: number;
  size: number;
  /** Cumulative size from the touch outward. */
  total: number;
}

export interface OrderBookState {
  asks: BookLevel[];
  bids: BookLevel[];
  bestBid: number | null;
  bestAsk: number | null;
  connected: boolean;
  /** Something to show: live levels, or the cached ones from the last visit until the feed connects. */
  ready: boolean;
}

export interface PublicTrade {
  id: number;
  side: "buy" | "sell";
  price: number;
  size: number;
  ts: number;
  /** Arrived after the initial backlog, so the UI can highlight it. */
  fresh: boolean;
}

interface WireLevel {
  p: string;
  q: string;
  c?: string;
}

const EMPTY: OrderBookState = {
  asks: [],
  bids: [],
  bestBid: null,
  bestAsk: null,
  connected: false,
  ready: false,
};

function aggregate(levels: Map<number, number>, side: "ask" | "bid", tick: number, depth: number): BookLevel[] {
  const prices = [...levels.keys()].sort((a, b) => (side === "ask" ? a - b : b - a));
  const out: BookLevel[] = [];
  let total = 0;
  for (const price of prices) {
    const bucket = side === "ask" ? Math.ceil(price / tick - 1e-9) * tick : Math.floor(price / tick + 1e-9) * tick;
    const size = levels.get(price)!;
    total += size;
    const last = out[out.length - 1];
    if (last && Math.abs(last.price - bucket) < tick / 2) {
      last.size += size;
      last.total = total;
    } else {
      if (out.length === depth) break;
      out.push({ price: bucket, size, total });
    }
  }
  return out;
}

/** One shared socket per market and feed, kept while anyone watches it (and LINGER_MS after). */
interface Stream {
  listeners: Set<() => void>;
  stop: () => void;
  linger?: number;
}

function retain<S extends Stream>(
  streams: Map<string, S>,
  market: string,
  open: (market: string) => S,
  listener: () => void,
): () => void {
  let stream = streams.get(market);
  if (!stream) {
    stream = open(market);
    streams.set(market, stream);
  }
  const s = stream;
  window.clearTimeout(s.linger);
  s.linger = undefined;
  s.listeners.add(listener);
  return () => {
    s.listeners.delete(listener);
    if (s.listeners.size > 0) return;
    s.linger = window.setTimeout(() => {
      s.stop();
      streams.delete(market);
    }, LINGER_MS);
  };
}

/** Raw levels at full precision, so each view can bucket them by its own tick. */
interface BookStream extends Stream {
  bids: Map<number, number>;
  asks: Map<number, number>;
  connected: boolean;
  /** Showing the cached book from the last visit; cleared by the first live snapshot. */
  fromCache: boolean;
}

const bookStreams = new Map<string, BookStream>();

/** Extended L2 stream: snapshot, then absolute-size deltas; reconnects on a sequence gap. */
function openBookStream(market: string): BookStream {
  const cached = readLiveCache<{ bids: [number, number][]; asks: [number, number][] }>(`book:${market}`);
  const stream: BookStream = {
    bids: new Map(cached?.bids ?? []),
    asks: new Map(cached?.asks ?? []),
    connected: false,
    fromCache: !!cached && (cached.bids.length > 0 || cached.asks.length > 0),
    listeners: new Set(),
    stop: () => {},
  };
  let ws: WebSocket | undefined;
  let seq = 0;
  let dirty = false;
  let closed = false;
  let retry: number | undefined;

  const apply = (book: Map<number, number>, levels: WireLevel[] | undefined, snapshot: boolean) => {
    for (const l of levels ?? []) {
      const size = Number(snapshot ? l.q : (l.c ?? l.q));
      const price = Number(l.p);
      if (size > 0) book.set(price, size);
      else book.delete(price);
    }
  };

  // Levels are only cleared by a snapshot, so the cached book stays on screen
  // until the live one replaces it.
  const connect = () => {
    seq = 0;
    ws = new WebSocket(`${EXTENDED_STREAM}/orderbooks/${market}`);
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data as string) as {
        type: string;
        seq: number;
        data: { b?: WireLevel[]; a?: WireLevel[] };
      };
      const snapshot = msg.type === "SNAPSHOT";
      if (!snapshot && msg.seq !== seq + 1) {
        ws?.close();
        return;
      }
      seq = msg.seq;
      if (snapshot) {
        stream.bids.clear();
        stream.asks.clear();
      }
      apply(stream.bids, msg.data.b, snapshot);
      apply(stream.asks, msg.data.a, snapshot);
      stream.connected = true;
      if (snapshot) stream.fromCache = false;
      dirty = true;
    };
    ws.onclose = () => {
      stream.connected = false;
      dirty = true;
      if (!closed) retry = window.setTimeout(connect, 1000);
    };
  };
  connect();

  const flush = window.setInterval(() => {
    if (!dirty) return;
    dirty = false;
    stream.listeners.forEach((listener) => listener());
    if (stream.connected && !stream.fromCache) {
      writeLiveCache(`book:${market}`, () => ({
        bids: nearest(stream.bids, "bid"),
        asks: nearest(stream.asks, "ask"),
      }));
    }
  }, FLUSH_MS);

  stream.stop = () => {
    closed = true;
    window.clearTimeout(retry);
    window.clearInterval(flush);
    if (ws) {
      ws.onclose = null;
      ws.close();
    }
  };
  return stream;
}

/** The CACHED_LEVELS levels closest to the touch, as [price, size] pairs. */
function nearest(levels: Map<number, number>, side: "ask" | "bid"): [number, number][] {
  return [...levels]
    .sort((a, b) => (side === "ask" ? a[0] - b[0] : b[0] - a[0]))
    .slice(0, CACHED_LEVELS);
}

function bookState(market: string, tick: number, depth: number): OrderBookState {
  const stream = market ? bookStreams.get(market) : undefined;
  if (!stream) return EMPTY;
  return {
    asks: aggregate(stream.asks, "ask", tick, depth),
    bids: aggregate(stream.bids, "bid", tick, depth),
    bestAsk: stream.asks.size ? Math.min(...stream.asks.keys()) : null,
    bestBid: stream.bids.size ? Math.max(...stream.bids.keys()) : null,
    connected: stream.connected,
    ready: stream.connected || stream.fromCache,
  };
}

/**
 * Live L2 book for `market`, bucketed by `tick`. Starts from the shared cache,
 * so remounting (switching tabs) or changing the tick never reconnects.
 */
export function useOrderBook(market: string, tick: number, depth: number): OrderBookState {
  const [state, setState] = useState<OrderBookState>(() => bookState(market, tick, depth));

  useEffect(() => {
    // A market with no Extended book (some stocks): show it empty.
    if (!market) {
      setState(bookState(market, tick, depth));
      return;
    }
    const pull = () => setState(bookState(market, tick, depth));
    const release = retain(bookStreams, market, openBookStream, pull);
    pull();
    return release;
  }, [market, tick, depth]);

  return state;
}

let tradeId = 0;
const STALE_STREAM_MS = 30_000;

interface TradeStream extends Stream {
  /** Newest first. */
  trades: PublicTrade[];
  /** The first message (the backlog snapshot) has arrived, even if it held no trades. */
  loaded: boolean;
}

const tradeStreams = new Map<string, TradeStream>();

function openTradeStream(market: string): TradeStream {
  // Last visit's trades (fresh ids, no new-trade flash) until the live backlog arrives.
  const cached = readLiveCache<PublicTrade[]>(`trades:${market}`);
  const stream: TradeStream = {
    trades: (cached ?? []).map((t) => ({ ...t, id: ++tradeId, fresh: false })),
    loaded: cached != null,
    listeners: new Set(),
    stop: () => {},
  };
  let ws: WebSocket | undefined;
  let closed = false;
  let retry: number | undefined;
  let lastMessage = Date.now();

  const connect = () => {
    lastMessage = Date.now();
    ws = new WebSocket(`${EXTENDED_STREAM}/publicTrades/${market}`);
    ws.onmessage = (e) => {
      lastMessage = Date.now();
      const msg = JSON.parse(e.data as string) as {
        seq: number;
        data?: { S: string; p: string; q: string; T: number }[];
      };
      const isSnapshot = msg.seq === 1;
      const batch = (msg.data ?? [])
        .map(
          (t): PublicTrade => ({
            id: ++tradeId,
            side: t.S === "BUY" ? "buy" : "sell",
            price: +t.p,
            size: +t.q,
            ts: t.T,
            fresh: !isSnapshot,
          }),
        )
        .sort((a, b) => b.ts - a.ts);
      const firstLoad = !stream.loaded;
      stream.loaded = true;
      if (!batch.length) {
        if (firstLoad) stream.listeners.forEach((listener) => listener());
        return;
      }
      stream.trades = (isSnapshot ? batch : [...batch, ...stream.trades]).slice(0, TRADE_CACHE);
      stream.listeners.forEach((listener) => listener());
      writeLiveCache(`trades:${market}`, () => stream.trades);
    };
    ws.onclose = () => {
      if (!closed) retry = window.setTimeout(connect, 1000);
    };
  };
  connect();

  const watchdog = window.setInterval(() => {
    if (Date.now() - lastMessage > STALE_STREAM_MS && ws?.readyState === WebSocket.OPEN) ws.close();
  }, 5000);

  stream.stop = () => {
    closed = true;
    window.clearInterval(watchdog);
    window.clearTimeout(retry);
    if (ws) {
      ws.onclose = null;
      ws.close();
    }
  };
  return stream;
}

/**
 * The cached trades for `market`. Trades that arrived before `seenUpTo` show
 * without the new-trade flash, so coming back to the tab doesn't replay it.
 */
function tradeView(market: string, limit: number, seenUpTo: number): PublicTrade[] {
  const trades = tradeStreams.get(market)?.trades ?? [];
  return trades
    .slice(0, limit)
    .map((t) => (t.fresh && t.id <= seenUpTo ? { ...t, fresh: false } : t));
}

/** Most recent public trades (newest first) from the Extended stream, shared and cached per market. */
/**
 * Opens the shared trades feed for `market` without showing it, and says once
 * its backlog has arrived. The order book calls this so Trades loads alongside
 * the book and is already filled in the first time you open that tab.
 */
export function usePublicTradesLoaded(market: string, enabled: boolean): boolean {
  const [loaded, setLoaded] = useState(() => !!tradeStreams.get(market)?.loaded);

  useEffect(() => {
    if (!enabled || !market) {
      setLoaded(false);
      return;
    }
    const pull = () => setLoaded(!!tradeStreams.get(market)?.loaded);
    const release = retain(tradeStreams, market, openTradeStream, pull);
    pull();
    return release;
  }, [market, enabled]);

  return loaded;
}

export function usePublicTrades(market: string, limit: number, enabled: boolean): PublicTrade[] {
  const [trades, setTrades] = useState<PublicTrade[]>(() =>
    enabled && market ? tradeView(market, limit, tradeId) : [],
  );

  useEffect(() => {
    if (!enabled || !market) {
      setTrades([]);
      return;
    }
    const seenUpTo = tradeId;
    const pull = () => setTrades(tradeView(market, limit, seenUpTo));
    const release = retain(tradeStreams, market, openTradeStream, pull);
    pull();
    return release;
  }, [market, limit, enabled]);

  return trades;
}
