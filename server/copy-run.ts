/**
 * Dry run of copying Private trades to Hyperliquid. It reads real prices and
 * real trades and writes down what it would do. It holds no Hyperliquid key and
 * has no code that can place an order.
 */
import { createHasher, toHex32 } from "../app/lib/privacy/commitments.ts";
import { engineAbi } from "../app/lib/abis.ts";
import type { CopyReport } from "../app/lib/copy-types.ts";
import { parseAbiItem, toEventSelector, type Hex } from "viem";
import {
  ageWaiting,
  COPY_MARKETS,
  DAILY_LIMIT,
  mid,
  newState,
  prune,
  rebalance,
  spentToday,
  takeClose,
  takeOpen,
  totals,
  type Book,
  type Books,
} from "./copy-book.ts";
import { changeCopyState, copyStore, readCopyState, startCopyState } from "./copy-store.ts";
import { deskClient as client, ENGINE, logsBetween } from "./desk-chain.ts";

const OPENED = toEventSelector(parseAbiItem("event PositionOpened(bytes32 indexed, bytes32 indexed, uint32 indexed)"));
const CLOSED = toEventSelector(parseAbiItem("event PositionClosed(bytes32 indexed, bytes32 indexed, bytes32)"));
const LIQUIDATED = toEventSelector(parseAbiItem("event PositionLiquidated(bytes32 indexed, bytes32 indexed, bytes32)"));

const clock = () => Math.floor(Date.now() / 1000);

async function askBook(coin: string): Promise<Book | undefined> {
  try {
    const res = await fetch("https://api.hyperliquid.xyz/info", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "l2Book", coin }),
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) return undefined;
    const json = (await res.json()) as { time?: number; levels?: { px: string; sz: string }[][] } | null;
    if (!json?.levels || json.levels.length !== 2 || Math.abs(Date.now() - Number(json.time)) > 60_000) return undefined;
    const [bids, asks] = json.levels.map((side) => side.map((l) => ({ px: Number(l.px), sz: Number(l.sz) })));
    return { bids: bids!, asks: asks! };
  } catch {
    return undefined;
  }
}

/** Hyperliquid sometimes answers null, so ask up to three times. */
async function readBook(coin: string) {
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, 300));
    const book = await askBook(coin);
    if (book) return book;
  }
  return undefined;
}

async function readBooks(): Promise<Books> {
  const ids = Object.keys(COPY_MARKETS).map(Number);
  const books = await Promise.all(ids.map((id) => readBook(COPY_MARKETS[id]!.coin)));
  return Object.fromEntries(ids.map((id, i) => [id, books[i]]));
}

const isOpen = (commitment: Hex, blockNumber?: bigint) =>
  client.readContract({
    address: ENGINE,
    abi: engineAbi,
    functionName: "positions",
    args: [commitment],
    ...(blockNumber ? { blockNumber } : {}),
  });

/**
 * close() and liquidate() both put the position 9th and the exit price 12th,
 * after the 8 words of the proof.
 */
export function exitPriceOf(input: Hex, commitment: string) {
  const word = (i: number) => input.slice(10 + i * 64, 10 + (i + 1) * 64).toLowerCase();
  if (word(8) !== commitment.slice(2).toLowerCase() || word(11).length !== 64) return null;
  return Number(BigInt(`0x${word(11)}`)) / 1e8;
}

export type ReportedOpen = {
  commitment: Hex;
  marketId: number;
  isLong: boolean;
  leverage: number;
  size: bigint;
  entryPrice: bigint;
  owner: bigint;
  posBlinding: bigint;
  fundingIndexEntry: bigint;
  openedAt: bigint;
};

let hasher: ReturnType<typeof createHasher> | null = null;

async function matchesSeal(open: ReportedOpen) {
  const h = await (hasher ??= createHasher());
  const commitment = h.positionCommit(
    open.size,
    open.isLong ? 1n : 0n,
    open.entryPrice,
    BigInt(open.leverage),
    open.owner,
    open.posBlinding,
    BigInt(open.marketId),
    open.fundingIndexEntry,
    open.openedAt,
  );
  return toHex32(commitment) === open.commitment.toLowerCase();
}

async function ensureStarted() {
  const state = await readCopyState();
  if (state) return state;
  await startCopyState(newState(clock(), await client.getBlockNumber({ cacheTime: 0 })));
  return (await readCopyState())!;
}

export async function reportOpen(open: ReportedOpen): Promise<"recorded" | "ignored" | "mismatch"> {
  if (!(await matchesSeal(open))) return "mismatch";
  const state = await ensureStarted();
  // Trades from before the dry run were never offered to it.
  if (Number(open.openedAt) < state.startedAt - 120) return "ignored";
  const id = open.commitment.toLowerCase();
  if (state.trades.some((t) => t.id === id)) return "recorded";
  if (!(await isOpen(open.commitment))) {
    // The RPC node asked may be a block behind the one that confirmed the open.
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    if (!(await isOpen(open.commitment))) return "ignored";
  }
  const meta = COPY_MARKETS[open.marketId];
  const book = meta ? await readBook(meta.coin) : undefined;
  const size = Number(open.size) / 1e6;
  const entry = Number(open.entryPrice) / 1e8;
  await changeCopyState((draft) =>
    takeOpen(
      draft,
      {
        id,
        market: open.marketId,
        qty: ((open.isLong ? 1 : -1) * size) / entry,
        entry,
        margin: size / open.leverage,
        at: clock(),
      },
      open.leverage,
      book,
      clock(),
    ),
  );
  return "recorded";
}

async function sync() {
  const state = await ensureStarted();
  const latest = await client.getBlockNumber({ cacheTime: 0 });
  const from = BigInt(state.block) + 1n;
  const [logs, books] = await Promise.all([from <= latest ? logsBetween(from, latest) : [], readBooks()]);
  const live = state.trades.filter((t) => t.status === "open");

  const exits = new Map<string, number | null>();
  for (const log of logs) {
    const id = log.topics[1]?.toLowerCase();
    if (!id || (log.topics[0] !== CLOSED && log.topics[0] !== LIQUIDATED) || !log.transactionHash) continue;
    if (!live.some((t) => t.id === id)) continue;
    const tx = await client.getTransaction({ hash: log.transactionHash });
    exits.set(id, exitPriceOf(tx.input, id));
  }
  // Backstop: an open trade the chain no longer has, whose close wasn't in the logs.
  await Promise.all(
    live.map(async (t) => {
      if (!exits.has(t.id) && !(await isOpen(t.id as Hex, latest))) exits.set(t.id, null);
    }),
  );
  const opened = logs.flatMap((log) => (log.topics[0] === OPENED && log.topics[1] ? [log.topics[1].toLowerCase()] : []));

  await changeCopyState((draft) => {
    const now = clock();
    const fresh = BigInt(draft.block) < latest;
    for (const [id, exit] of exits) {
      const trade = draft.trades.find((t) => t.id === id);
      if (!trade) continue;
      const price = exit ?? mid(books[trade.market]);
      // Without any price, leave it open and settle it on the next pass.
      if (price) takeClose(draft, id, price, books[trade.market], now);
    }
    if (fresh) {
      for (const id of opened) {
        const known =
          draft.trades.some((t) => t.id === id) || draft.waiting.some((w) => w.id === id) || draft.unseen.includes(id);
        if (!known) draft.waiting.push({ id, at: now });
      }
      draft.block = latest.toString();
    }
    ageWaiting(draft, now);
    for (const market of Object.keys(COPY_MARKETS).map(Number)) rebalance(draft, market, books[market], now);
    prune(draft, now);
  });
  return books;
}

let running: Promise<Books> | null = null;
let lastSync = 0;
let lastError: string | null = null;

/** Follows the chain. Calls share one run. */
export function syncCopies() {
  running ??= sync()
    .then((books) => {
      lastError = null;
      return books;
    })
    .catch((err) => {
      lastError = err instanceof Error ? err.message.split("\n")[0]! : "Couldn't follow the chain";
      console.error("[copy]", lastError);
      return {};
    })
    .finally(() => {
      lastSync = Date.now();
      running = null;
    });
  return running;
}

/** For the site's regular heartbeat: at most once a minute per server. Never throws. */
export async function syncCopiesIfDue() {
  if (Date.now() - lastSync < 60_000) return;
  await syncCopies();
}

export async function copyReport(): Promise<CopyReport> {
  const books = await syncCopies();
  const state = await ensureStarted();
  const { traders, copy } = totals(state, books);
  const now = clock();
  return {
    at: Date.now(),
    startedAt: state.startedAt * 1000,
    store: copyStore(),
    error: lastError,
    copied: state.copied,
    open: state.trades.filter((t) => t.status === "open").length,
    closed: state.closed,
    refused: Object.entries(state.refused).map(([reason, count]) => ({ reason, count })),
    unseen: state.unseen.length,
    spentToday: spentToday(state, now),
    dailyLimit: DAILY_LIMIT,
    traders,
    copy,
    fees: state.fees,
    gas: state.gas,
    markets: Object.entries(COPY_MARKETS).map(([id, meta]) => {
      const price = mid(books[Number(id)]);
      const net = state.trades.reduce((sum, t) => (t.status === "open" && t.market === Number(id) ? sum + t.qty : sum), 0);
      return { label: meta.label, traders: net * (price ?? 0), copy: (state.held[Number(id)] ?? 0) * (price ?? 0), price };
    }),
    orders: state.orders.slice(0, 12).map((o) => ({
      at: o.at * 1000,
      label: COPY_MARKETS[o.market]?.label ?? `Market ${o.market}`,
      usd: o.qty * o.price,
      price: o.price,
      fee: o.fee,
    })),
  };
}
