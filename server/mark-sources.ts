/**
 * Every market Private can list, and where its live price comes from. Shared by
 * the price relayer (sync-mark.ts) and the listing script
 * (scripts/list-private-markets.mjs), so a market is always listed with the
 * same source that later settles it. Ids match `markets` in app/lib/config.ts.
 */
export type MarkSource = {
  marketId: number;
  symbol: string;
  /** Extended's public book. */
  extended?: string;
  /** Robinhood's tokenized-stock quote. */
  rh?: string;
};

export const MARK_SOURCES: MarkSource[] = [
  { marketId: 1, symbol: "BTC", extended: "BTC-USD" },
  { marketId: 2, symbol: "ETH", extended: "ETH-USD" },
  { marketId: 3, symbol: "BNB", extended: "BNB-USD" },
  { marketId: 4, symbol: "XRP", extended: "XRP-USD" },
  { marketId: 5, symbol: "SOL", extended: "SOL-USD" },
  { marketId: 6, symbol: "TRX", extended: "TRX-USD" },
  { marketId: 7, symbol: "HYPE", extended: "HYPE-USD" },
  { marketId: 8, symbol: "ZEC", extended: "ZEC-USD" },
  { marketId: 9, symbol: "XMR", extended: "XMR-USD" },
  { marketId: 10, symbol: "DOGE", extended: "DOGE-USD" },
  { marketId: 11, symbol: "NVDA", rh: "NVDA" },
  { marketId: 12, symbol: "SPCX", rh: "SPCX" },
  { marketId: 13, symbol: "META", rh: "META" },
  { marketId: 14, symbol: "COIN", rh: "COIN" },
  { marketId: 15, symbol: "TTEQ", rh: "TTEQ" },
  { marketId: 16, symbol: "TSLA", rh: "TSLA" },
  { marketId: 17, symbol: "GOOGL", rh: "GOOGL" },
  { marketId: 18, symbol: "AAPL", rh: "AAPL" },
  { marketId: 19, symbol: "ANT", rh: "ANT" },
];

/**
 * Widest bid/ask gap a price may settle on. Trades settle at the middle, so
 * with a wide gap that middle is a guess the pool would pay for.
 */
export const MAX_SPREAD = 0.02;

const EXTENDED_API =
  process.env.EXTENDED_API_URL || "https://api.starknet.extended.exchange/api/v1";

function midpoint(symbol: string, bid: number, ask: number) {
  if (!(bid > 0) || !(ask >= bid)) throw new Error(`No live price for ${symbol}`);
  const mid = (bid + ask) / 2;
  const spread = (ask - bid) / mid;
  if (spread > MAX_SPREAD) {
    throw new Error(`${symbol}'s buy and sell prices are ${(spread * 100).toFixed(1)}% apart, too wide to settle on. Try again later.`);
  }
  return BigInt(Math.round(mid * 1e8));
}

/** The market's live price in the feeds' 8-decimal units. Throws rather than guess. */
export async function sourceAnswer(source: MarkSource): Promise<bigint> {
  if (source.rh) {
    const res = await fetch(`https://api.robinhood.com/rhj/prices/${encodeURIComponent(source.rh)}`, {
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(`Robinhood HTTP ${res.status}`);
    const body = (await res.json()) as { quotes?: { tokenBid?: string; tokenAsk?: string }[] };
    const quote = body.quotes?.[0];
    return midpoint(source.symbol, Number(quote?.tokenBid), Number(quote?.tokenAsk));
  }
  const res = await fetch(
    `${EXTENDED_API}/info/markets?market=${encodeURIComponent(source.extended ?? "")}&_=${Date.now()}`,
    { cache: "no-store", signal: AbortSignal.timeout(8_000) },
  );
  if (!res.ok) throw new Error(`Extended HTTP ${res.status}`);
  const body = (await res.json()) as {
    data?: { marketStats?: { bidPrice?: string | number; askPrice?: string | number } }[];
  };
  const stats = body.data?.[0]?.marketStats;
  return midpoint(source.symbol, Number(stats?.bidPrice), Number(stats?.askPrice));
}
