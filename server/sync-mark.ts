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
import { RECEIPT_POLL } from "./chain-timing.ts";
import { MARK_SOURCES, sourceAnswer, type MarkSource } from "./mark-sources.ts";

const RPC =
  process.env.VITE_RPC_URL ||
  process.env.RPC_URL ||
  "https://rpc.mainnet.chain.robinhood.com";
const MAINNET_RPC =
  process.env.MAINNET_RPC_URL || "https://rpc.mainnet.chain.robinhood.com";
const CHAINLINK_MAX_AGE_S = 120n;
const FRESH_S = 30n;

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

/** Chainlink on Robinhood Chain, used only if the live source is down. */
const CHAINLINK: Record<number, `0x${string}`> = {
  1: "0xa2c5184bF03d373Dc9dE4876eb4Bce595B460251",
  2: "0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9",
};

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
    id: Number(process.env.VITE_CHAIN_ID || process.env.CHAIN_ID || 4663),
    name: "Robinhood Chain",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [rpc] } },
  });
}

function clientFor(rpc: string): PublicClient {
  return createPublicClient({
    chain: chainOf(rpc),
    ...RECEIPT_POLL,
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

/** The feed the engine settles this market on, or null when Private doesn't list it. */
export async function settlementFeed(marketId: number): Promise<`0x${string}` | null> {
  const id = await clientFor(RPC).readContract({
    address: ENGINE,
    abi: marketFeedAbi,
    functionName: "marketFeed",
    args: [marketId],
  });
  return BigInt(id) === 0n ? null : (`0x${id.slice(-40)}` as `0x${string}`);
}

export async function liveMark1e8(marketId: number): Promise<bigint | null> {
  const source = MARK_SOURCES.find((row) => row.marketId === marketId);
  if (!source) return null;
  try {
    return await liveAnswer(source);
  } catch {
    return null;
  }
}

async function liveAnswer(source: MarkSource): Promise<bigint> {
  try {
    return await sourceAnswer(source);
  } catch (error) {
    const chainlink = CHAINLINK[source.marketId];
    const fromCl = chainlink ? await mainnetAnswerIfFresh(chainlink) : null;
    if (fromCl != null) return fromCl;
    throw error;
  }
}

/**
 * Publish one market's live mark with the feed owner key.
 * The trading wallet cannot call setAnswer, so opens were reverting on new markets.
 */
export async function refreshOwnedMark(marketId: number, opts?: { force?: boolean }) {
  const chainId = Number(process.env.VITE_CHAIN_ID || process.env.CHAIN_ID || 4663);
  const source = MARK_SOURCES.find((row) => row.marketId === marketId);
  if (!source) throw new Error("Unknown market");
  const feed = await settlementFeed(marketId);
  if (!feed) throw new Error(`${source.symbol}-PERP isn't open in Private yet.`);
  const key = loadFaucetPrivateKey();
  if (!key) throw new Error("Mark relayer is not configured");
  const account = privateKeyToAccount(key);
  const publicClient = clientFor(RPC);
  const chain = chainOf(RPC);

  // A forced update always needs the live price, so ask for it alongside.
  const live = opts?.force ? liveAnswer(source) : null;
  live?.catch(() => undefined);
  const [round, block] = await Promise.all([
    publicClient.readContract({
      address: feed,
      abi: feedAbi,
      functionName: "latestRoundData",
    }),
    publicClient.getBlock(),
  ]);
  const current = BigInt(round[1]);
  const updatedAt = BigInt(round[3]);
  if (!opts?.force && current > 0n && block.timestamp - updatedAt < FRESH_S) {
    return { ok: true as const, skipped: true, answer: current.toString(), updatedAt: updatedAt.toString() };
  }

  const next = await (live ?? liveAnswer(source));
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
