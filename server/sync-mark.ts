import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { withFaucetSenderLock } from "./faucet.server.ts";
import { loadFaucetPrivateKey } from "./faucet-key.ts";

const RPC =
  process.env.VITE_RPC_URL ||
  process.env.RPC_URL ||
  "https://rpc.mainnet.chain.robinhood.com";
const MAINNET_RPC =
  process.env.MAINNET_RPC_URL || "https://rpc.mainnet.chain.robinhood.com";
const EXTENDED_API =
  process.env.EXTENDED_API_URL || "https://api.starknet.extended.exchange/api/v1";
const CHAINLINK_MAX_AGE_S = 120n;
const FRESH_S = 30n;

type Pair = {
  marketId: number;
  testnet: `0x${string}`;
  extended?: string;
  rh?: string;
  mainnet?: `0x${string}`;
};

const ENGINE = (process.env.VITE_ENGINE ||
  "0xd68542f7adA32875Da19699707f35E546f44A579") as `0x${string}`;

const marketFeedAbi = [
  {
    type: "function",
    name: "marketFeed",
    stateMutability: "view",
    inputs: [{ name: "marketId", type: "uint32" }],
    outputs: [{ type: "bytes32" }],
  },
] as const;

/** Price sources. The write target is the engine's current feed, which this server can update. */
const PAIRS: Pair[] = [
  {
    marketId: 1,
    extended: "BTC-USD",
    mainnet: "0xa2c5184bF03d373Dc9dE4876eb4Bce595B460251",
    testnet: "0xa2c5184bF03d373Dc9dE4876eb4Bce595B460251",
  },
  {
    marketId: 2,
    extended: "ETH-USD",
    mainnet: "0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9",
    testnet: "0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9",
  },
];

const feedAbi = [
  {
    type: "function",
    name: "setAnswer",
    stateMutability: "nonpayable",
    inputs: [{ name: "answer", type: "int256" }],
    outputs: [],
  },
  {
    type: "function",
    name: "latestRoundData",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
  },
] as const;

function chainOf(rpc: string) {
  return defineChain({
    id: Number(process.env.VITE_CHAIN_ID || process.env.CHAIN_ID || 46630),
    name: "Robinhood Chain Testnet",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpc] } },
  });
}

function clientFor(rpc: string): PublicClient {
  return createPublicClient({
    chain: chainOf(rpc),
    transport: http(rpc, { batch: false, timeout: 8_000 }),
  });
}

async function mainnetAnswerIfFresh(feed: `0x${string}`): Promise<bigint | null> {
  try {
    const client = createPublicClient({ transport: http(MAINNET_RPC, { timeout: 8_000 }) });
    const round = await client.readContract({
      address: feed,
      abi: feedAbi,
      functionName: "latestRoundData",
    });
    const answer = BigInt(round[1]);
    const updatedAt = BigInt(round[3]);
    if (answer <= 0n) return null;
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (now - updatedAt > CHAINLINK_MAX_AGE_S) return null;
    return answer;
  } catch {
    return null;
  }
}

async function extendedAnswer(market: string): Promise<bigint> {
  const url = `${EXTENDED_API}/info/markets?market=${encodeURIComponent(market)}&_=${Date.now()}`;
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`Extended HTTP ${res.status}`);
  const body = (await res.json()) as {
    data?: {
      marketStats?: { markPrice?: string | number; bidPrice?: string | number; askPrice?: string | number };
    }[];
  };
  const stats = body.data?.[0]?.marketStats;
  const bid = Number(stats?.bidPrice);
  const ask = Number(stats?.askPrice);
  const mid = bid > 0 && ask >= bid ? (bid + ask) / 2 : Number(stats?.markPrice ?? 0);
  if (!Number.isFinite(mid) || mid <= 0) throw new Error(`No live mark for ${market}`);
  return BigInt(Math.round(mid * 1e8));
}

async function robinhoodAnswer(symbol: string): Promise<bigint> {
  const res = await fetch(`https://api.robinhood.com/rhj/prices/${encodeURIComponent(symbol)}`);
  if (!res.ok) throw new Error(`Robinhood HTTP ${res.status}`);
  const body = (await res.json()) as {
    quotes?: { tokenBid?: string; tokenAsk?: string }[];
  };
  const quote = body.quotes?.[0];
  const bid = Number(quote?.tokenBid);
  const ask = Number(quote?.tokenAsk);
  const mid = (bid + ask) / 2;
  if (!Number.isFinite(mid) || mid <= 0) throw new Error(`No Robinhood mark for ${symbol}`);
  return BigInt(Math.round(mid * 1e8));
}

/**
 * RETIRED (2026-12-15): the old testnet feeds. On mainnet settlementFeed reads
 * the feed from the engine; this is only its leftover fallback.
 */
export function testnetFeed(marketId: number): `0x${string}` | null {
  return PAIRS.find((row) => row.marketId === marketId)?.testnet ?? null;
}

/** Feed the engine currently settles, so a mark push lands on the market. */
export async function settlementFeed(marketId: number): Promise<`0x${string}` | null> {
  try {
    const id = await clientFor(RPC).readContract({
      address: ENGINE,
      abi: marketFeedAbi,
      functionName: "marketFeed",
      args: [marketId],
    });
    const addr = `0x${id.slice(-40)}` as `0x${string}`;
    if (addr !== "0x0000000000000000000000000000000000000000") return addr;
  } catch {
    // Fall back to the configured pair below.
  }
  return testnetFeed(marketId);
}

export async function liveMark1e8(marketId: number): Promise<bigint | null> {
  const pair = PAIRS.find((row) => row.marketId === marketId);
  if (!pair) return null;
  try {
    return await liveAnswer(pair);
  } catch {
    return null;
  }
}

async function liveAnswer(pair: Pair): Promise<bigint> {
  if (pair.rh) return robinhoodAnswer(pair.rh);
  if (pair.extended) {
    try {
      return await extendedAnswer(pair.extended);
    } catch {
      // Chainlink below, when the book is unreachable.
    }
  }
  if (pair.mainnet) {
    const fromCl = await mainnetAnswerIfFresh(pair.mainnet);
    if (fromCl != null) return fromCl;
  }
  throw new Error("No live price source");
}

/**
 * Publish one market's live mark with the feed owner key.
 * The trading wallet cannot call setAnswer, so opens were reverting on new markets.
 */
export async function refreshOwnedMark(marketId: number, opts?: { force?: boolean }) {
  const chainId = Number(process.env.VITE_CHAIN_ID || process.env.CHAIN_ID || 4663);
  const pair = PAIRS.find((row) => row.marketId === marketId);
  const feed = await settlementFeed(marketId);
  if (!pair || !feed) throw new Error("Unknown market");
  const key = loadFaucetPrivateKey();
  if (!key) throw new Error("Mark relayer is not configured");
  const account = privateKeyToAccount(key);
  const publicClient = clientFor(RPC);
  const chain = chainOf(RPC);

  const round = await publicClient.readContract({
    address: feed,
    abi: feedAbi,
    functionName: "latestRoundData",
  });
  const current = BigInt(round[1]);
  const updatedAt = BigInt(round[3]);
  const block = await publicClient.getBlock();
  if (!opts?.force && current > 0n && block.timestamp - updatedAt < FRESH_S) {
    return { ok: true as const, skipped: true, answer: current.toString(), updatedAt: updatedAt.toString() };
  }

  const next = await liveAnswer(pair);
  const base = block.baseFeePerGas ?? 0n;
  // Mainnet gas is a fraction of a gwei. A 1 gwei tip would drain the relayer.
  const maxPriorityFeePerGas = chainId === 4663 ? 50_000_000n : 1_000_000_000n;
  const maxFeePerGas = base + maxPriorityFeePerGas * 2n;

  const hash = await withFaucetSenderLock(async () => {
    const wallet = createWalletClient({
      account,
      chain,
      transport: http(RPC, { batch: false, timeout: 8_000 }),
    });
    const [pending, latest] = await Promise.all([
      publicClient.getTransactionCount({ address: account.address, blockTag: "pending" }),
      publicClient.getTransactionCount({ address: account.address, blockTag: "latest" }),
    ]);
    let nonce = BigInt(pending > latest ? pending : latest);
    const tx = {
      account,
      address: feed,
      abi: feedAbi,
      functionName: "setAnswer" as const,
      args: [next] as const,
      gas: 400_000n,
      maxPriorityFeePerGas,
      maxFeePerGas,
    };
    try {
      return await wallet.writeContract({ ...tx, nonce });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/nonce too low/i.test(message)) throw error;
      const stated = message.match(/state:\s*(\d+)/);
      const bumped = stated ? BigInt(stated[1]) : nonce + 1n;
      const again = BigInt(
        await publicClient.getTransactionCount({
          address: account.address,
          blockTag: "pending",
        }),
      );
      nonce = bumped > again ? bumped : again > nonce ? again : nonce + 1n;
      return wallet.writeContract({ ...tx, nonce });
    }
  });

  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 20_000 });
  if (receipt.status !== "success") throw new Error("Mark update reverted");
  return { ok: true as const, skipped: false, answer: next.toString(), hash };
}
