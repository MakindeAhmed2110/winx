import {
  createPublicClient,
  decodeFunctionData,
  http,
  toFunctionSelector,
  type Hex,
  type Log,
} from "viem";
import { engineAbi, erc20Abi } from "../app/lib/abis.ts";
import type { DeskPool, DeskVerdict } from "../app/lib/desk-types.ts";
import { insertTrades, type StoredTrade } from "./desk-store.ts";

export const ENGINE = (process.env.VITE_ENGINE || "0xd68542f7adA32875Da19699707f35E546f44A579") as `0x${string}`;
const VAULT = (process.env.VITE_VAULT || "0xBb15002623e2986b4B8A3483E6C9ceb3f10680CF") as `0x${string}`;
const USDG = (process.env.VITE_USDW || "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168") as `0x${string}`;
const RPC = process.env.VITE_RPC_URL || process.env.RPC_URL || "https://rpc.mainnet.chain.robinhood.com";
const FROM_BLOCK = BigInt(process.env.VITE_VAULT_FROM_BLOCK || "135588881");
const PRIMARY_COLLATERAL = 1;

const OPEN_SELECTOR = toFunctionSelector(engineAbi.find((item) => item.type === "function" && item.name === "open")!);
const CLOSE_SELECTOR = toFunctionSelector(engineAbi.find((item) => item.type === "function" && item.name === "close")!);

const poolAbi = [
  { type: "function", name: "houseBalance", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "feesAccrued", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "seizedAccrued", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "balance", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;
const enginePoolAbi = [
  { type: "function", name: "pnlPool", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
] as const;
const vaultPoolAbi = [
  {
    type: "function",
    name: "poolBalance",
    stateMutability: "view",
    inputs: [{ type: "uint32" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

const client = createPublicClient({
  transport: http(RPC, { batch: false, timeout: 8_000 }),
});
export const deskClient = client;

const MARKET_NAMES: [string, number][] = [
  ["BTC", 1],
  ["ETH", 2],
  ["BNB", 3],
  ["XRP", 4],
  ["SOL", 5],
  ["TRX", 6],
  ["HYPE", 7],
  ["ZEC", 8],
  ["XMR", 9],
  ["DOGE", 10],
  ["NVDA", 11],
  ["SPCX", 12],
  ["META", 13],
  ["COIN", 14],
  ["TTEQ", 15],
  ["TSLA", 16],
  ["GOOGL", 17],
  ["AAPL", 18],
  ["ANT", 19],
];

function marketId(name: string, fallback: number) {
  const n = Number(process.env[`VITE_MARKET_${name}`]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function marketLabels() {
  const labels = new Map<number, string>();
  for (const [name, fallback] of MARKET_NAMES) labels.set(marketId(name, fallback), `${name}-PERP`);
  return labels;
}

const usd = (raw: bigint) => Number(raw) / 1e6;

function field(row: unknown, name: string, index: number): unknown {
  if (row && typeof row === "object" && name in row) return (row as Record<string, unknown>)[name];
  return Array.isArray(row) ? row[index] : undefined;
}

const CAP = "Private orders stay capped at $20 margin and 2x until that cap is changed in the app.";

function money(n: number) {
  const digits = n !== 0 && Math.abs(n) < 1 ? 6 : 2;
  return `${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: digits })} USDG`;
}

/** Left is tokens that can pay winners. The book is the one-sided open interest the house is against. */
function verdict(left: number, book: number, gross: number): DeskVerdict {
  if (gross > 0 && left <= 0) {
    return { tone: "short", title: "Increase the pool", detail: "Nothing is left to pay winning trades." };
  }
  if (book > 0 && left < book) {
    return {
      tone: "short",
      title: "Increase the pool",
      detail: `${money(left)} is left. The one-sided book is ${money(book)}, so the house does not cover it.`,
    };
  }
  if (book > 0 && left < book * 2) {
    return {
      tone: "thin",
      title: "The pool is thin",
      detail: `${money(left)} is left, less than twice the ${money(book)} one-sided book.`,
    };
  }
  if (left < 1) {
    return {
      tone: "short",
      title: "Increase the pool",
      detail: `${money(left)} is left to pay winners.`,
    };
  }
  if (left < 1_000) {
    return {
      tone: "thin",
      title: "The pool is small",
      detail: `${money(left)} is left${book > 0 ? ` against a ${money(book)} one-sided book` : ""}. Add USDG before the book grows.`,
    };
  }
  return {
    tone: "ok",
    title: "The pool covers the book",
    detail:
      book > 0
        ? `${money(left)} is left against a ${money(book)} one-sided book.`
        : `${money(left)} is left, and no market is one-sided.`,
  };
}

export async function readPool(): Promise<DeskPool | { ok: false; error: string }> {
  try {
    const pool = await client.readContract({ address: ENGINE, abi: enginePoolAbi, functionName: "pnlPool" });
    const read = (name: "houseBalance" | "feesAccrued" | "seizedAccrued" | "balance") =>
      client.readContract({ address: pool, abi: poolAbi, functionName: name });
    const labels = marketLabels();
    const ids = [...labels.keys()];
    const [house, fees, seized, poolHeld, vaultReserve, vaultHeld, rows] = await Promise.all([
      read("houseBalance"),
      read("feesAccrued"),
      read("seizedAccrued"),
      read("balance"),
      client.readContract({
        address: VAULT,
        abi: vaultPoolAbi,
        functionName: "poolBalance",
        args: [PRIMARY_COLLATERAL],
      }),
      client.readContract({ address: USDG, abi: erc20Abi, functionName: "balanceOf", args: [VAULT] }),
      Promise.all(
        ids.map((id) =>
          client.readContract({ address: ENGINE, abi: engineAbi, functionName: "markets", args: [id] }).catch(() => null),
        ),
      ),
    ]);
    const markets = ids.flatMap((id, i) => {
      const row = rows[i];
      if (!row || !field(row, "listed", 3)) return [];
      return [
        {
          id,
          label: labels.get(id) || `Market ${id}`,
          longOi: usd(BigInt(field(row, "longOi", 9) as bigint)),
          shortOi: usd(BigInt(field(row, "shortOi", 10) as bigint)),
        },
      ];
    });
    const longs = markets.reduce((sum, market) => sum + market.longOi, 0);
    const shorts = markets.reduce((sum, market) => sum + market.shortOi, 0);
    const left = usd(poolHeld) + usd(vaultReserve);
    const book = Math.abs(longs - shorts);
    return {
      ok: true,
      left,
      house: usd(house),
      fees: usd(fees),
      seized: usd(seized),
      poolHeld: usd(poolHeld),
      vaultReserve: usd(vaultReserve),
      traders: Math.max(0, usd(vaultHeld) - usd(vaultReserve)),
      longs,
      shorts,
      book,
      cover: book > 0 ? left / book : null,
      verdict: verdict(left, book, longs + shorts),
      cap: CAP,
      markets,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message.split("\n")[0] : "Couldn't read the pool" };
  }
}

type RpcRow = { id: number; result?: unknown; error?: { message?: string } };

async function rpcOne(call: { method: string; params: unknown[] }) {
  const res = await fetch(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: call.method, params: call.params }),
    signal: AbortSignal.timeout(8_000),
  });
  const json = (await res.json()) as RpcRow;
  if (json.error) throw new Error(json.error.message || "RPC failed");
  return json.result;
}

async function rpcBatch(calls: { method: string; params: unknown[] }[]) {
  if (!calls.length) return [];
  try {
    const res = await fetch(RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(
        calls.map((call, id) => ({ jsonrpc: "2.0", id, method: call.method, params: call.params })),
      ),
      signal: AbortSignal.timeout(12_000),
    });
    const json = (await res.json()) as RpcRow[] | RpcRow;
    if (!Array.isArray(json)) throw new Error(json.error?.message || "RPC batch failed");
    json.sort((a, b) => a.id - b.id);
    return json.map((row) => {
      if (row.error) throw new Error(row.error.message || "RPC batch failed");
      return row.result;
    });
  } catch {
    const out: unknown[] = [];
    for (let i = 0; i < calls.length; i += 8) {
      out.push(...(await Promise.all(calls.slice(i, i + 8).map(rpcOne))));
    }
    return out;
  }
}

export async function logsBetween(from: bigint, to: bigint): Promise<Log[]> {
  try {
    return await client.getLogs({ address: ENGINE, fromBlock: from, toBlock: to });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (to - from < 50_000n || !/span|range|limit|exceed|too many|query/i.test(message)) throw err;
    const mid = from + (to - from) / 2n;
    const [left, right] = await Promise.all([logsBetween(from, mid), logsBetween(mid + 1n, to)]);
    return [...left, ...right];
  }
}

function tradeOf(input: Hex, labels: Map<number, string>, at: number, hash: string): StoredTrade | null {
  const selector = input.slice(0, 10).toLowerCase();
  if (selector !== OPEN_SELECTOR.toLowerCase() && selector !== CLOSE_SELECTOR.toLowerCase()) return null;
  let market = "";
  let kind: "open" | "close" = selector === OPEN_SELECTOR ? "open" : "close";
  try {
    const decoded = decodeFunctionData({ abi: engineAbi, data: input });
    if (decoded.functionName !== "open" && decoded.functionName !== "close") return null;
    kind = decoded.functionName;
    const inputs = decoded.args[1] as { marketId?: bigint | number } | readonly unknown[];
    const marketId =
      inputs && typeof inputs === "object" && "marketId" in inputs
        ? Number(inputs.marketId)
        : Number((inputs as readonly unknown[])[kind === "open" ? 6 : 5]);
    market = labels.get(marketId) || (Number.isFinite(marketId) ? `Market ${marketId}` : "");
  } catch {
    // The selector already says open or close. The market can stay blank.
  }
  return { id: hash.toLowerCase(), venue: "private", kind, market, at };
}

let scannedTo = FROM_BLOCK - 1n;
let indexed = false;
let scanning: Promise<void> | null = null;
let scanError: string | null = null;

async function scanPrivateTrades() {
  const latest = await client.getBlockNumber();
  const from = scannedTo >= FROM_BLOCK ? scannedTo - 20n : FROM_BLOCK;
  if (from > latest) {
    scannedTo = latest;
    indexed = true;
    scanError = null;
    return;
  }
  const logs = await logsBetween(from < FROM_BLOCK ? FROM_BLOCK : from, latest);
  const hashes = [...new Set(logs.map((log) => log.transactionHash).filter((hash): hash is Hex => Boolean(hash)))];
  const labels = marketLabels();
  const rows: StoredTrade[] = [];
  for (let i = 0; i < hashes.length; i += 40) {
    const slice = hashes.slice(i, i + 40);
    const txs = (await rpcBatch(slice.map((hash) => ({ method: "eth_getTransactionByHash", params: [hash] })))) as {
      input?: Hex;
      blockNumber?: Hex;
    }[];
    const blocks = [
      ...new Set(txs.map((tx) => tx?.blockNumber).filter((block): block is Hex => Boolean(block))),
    ];
    const headers = (await rpcBatch(
      blocks.map((block) => ({ method: "eth_getBlockByNumber", params: [block, false] })),
    )) as { timestamp?: Hex }[];
    const timeByBlock = new Map(blocks.map((block, index) => [block, Number(headers[index]?.timestamp || 0) * 1000]));
    slice.forEach((hash, index) => {
      const tx = txs[index];
      if (!tx?.input || !tx.blockNumber) return;
      const at = timeByBlock.get(tx.blockNumber) || 0;
      if (!at) return;
      const row = tradeOf(tx.input, labels, at, hash);
      if (row) rows.push(row);
    });
  }
  await insertTrades(rows);
  scannedTo = latest;
  indexed = true;
  scanError = null;
}

/** Reads engine opens and closes since the vault was deployed. Safe to call on every poll. */
export function syncPrivateTrades() {
  if (!scanning) {
    scanning = scanPrivateTrades()
      .catch((err) => {
        scanError = err instanceof Error ? err.message.split("\n")[0] : "Couldn't read trades";
      })
      .finally(() => {
        scanning = null;
      });
  }
  return scanning;
}

export function privateTradeError() {
  return scanError;
}

export function privateTradesIndexing() {
  return !indexed;
}
