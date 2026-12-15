/**
 * The arithmetic of copying Private trades to Hyperliquid: limits, one net
 * position per market, and what it would cost. Pure: no network, no clock.
 * docs/private-copy-plan.md explains the limits.
 */
export const MAX_OPEN = 10;
export const MAX_MARGIN = 20;
export const MAX_LEVERAGE = 2;
export const MAX_DRIFT = 0.002;
export const MIN_ORDER = 10;
export const DAILY_LIMIT = 1;
/** Hyperliquid's base taker fee. */
export const FEE = 0.00045;
/** Estimated Robinhood Chain gas for one trade's open, close and prices. */
export const GAS = 0.045;
const KEEP_S = 30 * 86_400;

export const COPY_MARKETS: Record<number, { coin: string; label: string; decimals: number }> = {
  1: { coin: "BTC", label: "BTC-PERP", decimals: 5 },
  2: { coin: "ETH", label: "ETH-PERP", decimals: 4 },
};

export type Level = { px: number; sz: number };
export type Book = { bids: Level[]; asks: Level[] };
export type Books = Partial<Record<number, Book>>;

export type CopyTrade = {
  id: string;
  market: number;
  /** Coins, positive for a long. */
  qty: number;
  entry: number;
  margin: number;
  at: number;
  status: "open" | "closed" | "refused";
  reason?: string;
  closedAt?: number;
  pnl?: number;
};

export type CopyState = {
  startedAt: number;
  /** Last engine block read. */
  block: string;
  trades: CopyTrade[];
  orders: { at: number; market: number; qty: number; price: number; fee: number }[];
  held: Record<number, number>;
  cash: number;
  fees: number;
  gas: number;
  copied: number;
  closed: number;
  closedPnl: number;
  refused: Record<string, number>;
  day: string;
  spent: number;
  /** On-chain opens that haven't been reported yet. */
  waiting: { id: string; at: number }[];
  unseen: string[];
};

export function newState(now: number, block: bigint): CopyState {
  return {
    startedAt: now,
    block: block.toString(),
    trades: [],
    orders: [],
    held: {},
    cash: 0,
    fees: 0,
    gas: 0,
    copied: 0,
    closed: 0,
    closedPnl: 0,
    refused: {},
    day: "",
    spent: 0,
    waiting: [],
    unseen: [],
  };
}

export const mid = (book: Book | undefined) =>
  book?.bids[0] && book.asks[0] ? (book.bids[0].px + book.asks[0].px) / 2 : null;

/** Average price of a market order for `qty` coins, or null when the book is too thin. */
export function fillPrice(book: Book, qty: number) {
  let left = Math.abs(qty);
  let paid = 0;
  for (const level of qty > 0 ? book.asks : book.bids) {
    const take = Math.min(left, level.sz);
    paid += take * level.px;
    left -= take;
    if (left <= 1e-12) return paid / Math.abs(qty);
  }
  return null;
}

/** A trader can lose at most their margin. */
export function tradePnl(trade: CopyTrade, price: number) {
  return Math.max(-trade.margin, trade.qty * (price - trade.entry));
}

function rollDay(state: CopyState, now: number) {
  const day = new Date(now * 1000).toISOString().slice(0, 10);
  if (state.day === day) return;
  state.day = day;
  state.spent = 0;
}

export function spentToday(state: CopyState, now: number) {
  return state.day === new Date(now * 1000).toISOString().slice(0, 10) ? state.spent : 0;
}

function refusal(state: CopyState, trade: CopyTrade, leverage: number, book: Book | undefined) {
  if (!COPY_MARKETS[trade.market]) return "Only BTC and ETH are copied";
  if (leverage > MAX_LEVERAGE) return `Over ${MAX_LEVERAGE}x leverage`;
  if (trade.margin > MAX_MARGIN + 0.01) return `Over $${MAX_MARGIN} margin`;
  if (state.trades.filter((t) => t.status === "open").length >= MAX_OPEN) return `${MAX_OPEN} trades already open`;
  const price = mid(book);
  if (!book || !price || !fillPrice(book, trade.qty)) return "No Hyperliquid price";
  if (Math.abs(price / trade.entry - 1) > MAX_DRIFT) return "Price moved over 0.2%";
  if (state.spent + GAS + Math.abs(trade.qty) * price * FEE * 2 > DAILY_LIMIT) return "Daily $1 limit reached";
  return null;
}

/** Moves the copy to the net of all open trades, unless the change is under Hyperliquid's minimum. */
export function rebalance(state: CopyState, market: number, book: Book | undefined, now: number) {
  const meta = COPY_MARKETS[market];
  const price = mid(book);
  if (!meta || !book || !price) return;
  const held = state.held[market] ?? 0;
  const net = state.trades.reduce((sum, t) => (t.status === "open" && t.market === market ? sum + t.qty : sum), 0);
  const target = Number(net.toFixed(meta.decimals));
  const change = Number((target - held).toFixed(meta.decimals));
  if (change === 0) return;
  // Hyperliquid lets a position be closed in full whatever its size.
  if (target !== 0 && Math.abs(change) * price < MIN_ORDER) return;
  const at = fillPrice(book, change);
  if (!at) return;
  const fee = Math.abs(change) * at * FEE;
  rollDay(state, now);
  state.held[market] = target;
  state.cash -= change * at;
  state.fees += fee;
  state.spent += fee;
  state.orders.unshift({ at: now, market, qty: change, price: at, fee });
}

/** Records a reported open and copies it if the limits allow. Reporting twice changes nothing. */
export function takeOpen(
  state: CopyState,
  input: Omit<CopyTrade, "status" | "reason" | "closedAt" | "pnl">,
  leverage: number,
  book: Book | undefined,
  now: number,
) {
  const known = state.trades.find((t) => t.id === input.id);
  if (known) return known;
  rollDay(state, now);
  const trade: CopyTrade = { ...input, status: "open" };
  state.waiting = state.waiting.filter((row) => row.id !== trade.id);
  state.unseen = state.unseen.filter((id) => id !== trade.id);
  const reason = refusal(state, trade, leverage, book);
  if (reason) {
    trade.status = "refused";
    trade.reason = reason;
    state.refused[reason] = (state.refused[reason] ?? 0) + 1;
    state.trades.unshift(trade);
    return trade;
  }
  state.copied += 1;
  state.gas += GAS;
  state.spent += GAS;
  state.trades.unshift(trade);
  rebalance(state, trade.market, book, now);
  return trade;
}

/** `price` is what the engine closed at. */
export function takeClose(state: CopyState, id: string, price: number, book: Book | undefined, now: number) {
  const trade = state.trades.find((t) => t.id === id && t.status === "open");
  if (!trade) return;
  trade.status = "closed";
  trade.closedAt = now;
  trade.pnl = tradePnl(trade, price);
  state.closed += 1;
  state.closedPnl += trade.pnl;
  rebalance(state, trade.market, book, now);
}

/** Two minutes is plenty for an app to report an open it just made. */
export function ageWaiting(state: CopyState, now: number) {
  for (const row of state.waiting) if (now - row.at > 120) state.unseen.push(row.id);
  state.waiting = state.waiting.filter((row) => now - row.at <= 120);
}

/** Trade details are dropped 30 days after they're done with. The totals stay. */
export function prune(state: CopyState, now: number) {
  state.trades = state.trades.filter((t) => t.status === "open" || now - (t.closedAt ?? t.at) < KEEP_S);
  state.orders = state.orders.filter((o) => now - o.at < KEEP_S);
}

export function totals(state: CopyState, books: Books) {
  let traders: number = state.closedPnl;
  let copy: number | null = state.cash;
  for (const trade of state.trades) {
    if (trade.status !== "open") continue;
    const price = mid(books[trade.market]);
    if (price) traders += tradePnl(trade, price);
  }
  for (const [market, qty] of Object.entries(state.held)) {
    if (!qty) continue;
    const price = mid(books[Number(market)]);
    copy = price && copy != null ? copy + qty * price : null;
  }
  return { traders, copy };
}
