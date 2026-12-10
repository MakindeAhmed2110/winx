import { createPublicClient, erc20Abi, http, type Address, type Chain } from "viem";
import { arbitrum, base, bsc, mainnet, optimism, polygon } from "viem/chains";
import { robinhoodChain } from "../venue";

/**
 * Deposits into the user's Hyperliquid trading account from any supported
 * network and token, through LI.FI (no API key needed). LI.FI picks the
 * route: USDC on Arbitrum goes through Hyperliquid's own bridge (free, about
 * 5 minutes); everything else is bridged and swapped by Relay in seconds for
 * roughly 0.5%. The funds land as perp USDC, ready to trade.
 */

const LIFI = "https://li.quest/v1";
/** LI.FI's id for Hyperliquid's trading layer (HyperCore). */
const HYPERCORE = 1337;
/** Perp USDC on HyperCore, as LI.FI names it. */
const HL_PERP_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const NATIVE: Address = "0x0000000000000000000000000000000000000000";

/** Hyperliquid loses deposits under 5 USDC; keep a margin for fees. */
export const MIN_DEPOSIT_USD = 6;
/** Hyperliquid's flat withdrawal fee (USDC), taken from the amount. */
export const WITHDRAW_FEE_USD = 1;

export type FundingSource = {
  id: string;
  chain: Chain;
  chainName: string;
  symbol: string;
  token: Address;
  decimals: number;
  /** Stablecoins count 1:1; native coins are priced from LI.FI. */
  stable: boolean;
  icon: string;
};

const chainIcon = (key: string) =>
  `https://raw.githubusercontent.com/lifinance/types/main/src/assets/icons/chains/${key}.svg`;

const src = (
  chain: Chain,
  chainName: string,
  iconKey: string,
  symbol: string,
  token: Address,
  decimals: number,
  stable: boolean,
): FundingSource => ({
  id: `${chain.id}:${token.toLowerCase()}`,
  chain,
  chainName,
  symbol,
  token,
  decimals,
  stable,
  icon: chainIcon(iconKey),
});

/** Addresses checked against LI.FI's token list. */
export const FUNDING_SOURCES: FundingSource[] = [
  // Robinhood Chain first: most users come from there. Its stablecoin is
  // USDG (Global Dollar); the "Paxos USDG" token there has no route yet.
  src(robinhoodChain, "Robinhood", "robinhood", "USDG", "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", 6, true),
  src(robinhoodChain, "Robinhood", "robinhood", "ETH", NATIVE, 18, false),
  src(arbitrum, "Arbitrum", "arbitrum", "USDC", "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", 6, true),
  src(arbitrum, "Arbitrum", "arbitrum", "ETH", NATIVE, 18, false),
  src(base, "Base", "base", "USDC", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", 6, true),
  src(base, "Base", "base", "ETH", NATIVE, 18, false),
  src(mainnet, "Ethereum", "ethereum", "USDC", "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", 6, true),
  src(mainnet, "Ethereum", "ethereum", "USDT", "0xdAC17F958D2ee523a2206206994597C13D831ec7", 6, true),
  src(mainnet, "Ethereum", "ethereum", "ETH", NATIVE, 18, false),
  src(optimism, "Optimism", "optimism", "USDC", "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", 6, true),
  src(optimism, "Optimism", "optimism", "ETH", NATIVE, 18, false),
  src(polygon, "Polygon", "polygon", "USDC", "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", 6, true),
  src(polygon, "Polygon", "polygon", "USDT", "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", 6, true),
  src(polygon, "Polygon", "polygon", "POL", NATIVE, 18, false),
  src(bsc, "BNB Chain", "bsc", "USDC", "0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", 18, true),
  src(bsc, "BNB Chain", "bsc", "USDT", "0x55d398326f99059fF775485246999027B3197955", 18, true),
  src(bsc, "BNB Chain", "bsc", "BNB", NATIVE, 18, false),
];

export const isNative = (source: FundingSource) => source.token === NATIVE;

const clients = new Map<number, ReturnType<typeof createPublicClient>>();
export function chainClient(chain: Chain) {
  let client = clients.get(chain.id);
  if (!client) {
    client = createPublicClient({ chain, transport: http(undefined, { timeout: 10_000 }) });
    clients.set(chain.id, client);
  }
  return client;
}

export type SourceBalance = FundingSource & {
  /** Raw units; null when the network didn't answer. */
  raw: bigint | null;
  amount: number;
  usd: number;
};

async function nativePrices(): Promise<Record<number, number>> {
  const ids = [...new Set(FUNDING_SOURCES.filter(isNative).map((s) => s.chain.id))];
  const out: Record<number, number> = {};
  await Promise.all(
    ids.map(async (id) => {
      try {
        const res = await fetch(`${LIFI}/token?chain=${id}&token=${NATIVE}`);
        const body = (await res.json()) as { priceUSD?: string };
        out[id] = Number(body.priceUSD) || 0;
      } catch {
        out[id] = 0;
      }
    }),
  );
  return out;
}

/** The user's balance of every supported token, read straight from each network. */
export async function loadSourceBalances(user: Address): Promise<SourceBalance[]> {
  const prices = nativePrices();
  const byChain = new Map<number, FundingSource[]>();
  for (const s of FUNDING_SOURCES) byChain.set(s.chain.id, [...(byChain.get(s.chain.id) ?? []), s]);

  const raws = new Map<string, bigint | null>();
  await Promise.all(
    [...byChain.values()].map(async (list) => {
      const client = chainClient(list[0].chain);
      const tokens = list.filter((s) => !isNative(s));
      const [native, ...erc20] = await Promise.all([
        client.getBalance({ address: user }).catch(() => null),
        ...tokens.map((s) =>
          client
            .readContract({ address: s.token, abi: erc20Abi, functionName: "balanceOf", args: [user] })
            .catch(() => null),
        ),
      ]);
      for (const s of list) {
        raws.set(s.id, isNative(s) ? native : (erc20[tokens.indexOf(s)] ?? null));
      }
    }),
  );

  const price = await prices;
  return FUNDING_SOURCES.map((s) => {
    const raw = raws.get(s.id) ?? null;
    const amount = raw == null ? 0 : Number(raw) / 10 ** s.decimals;
    return { ...s, raw, amount, usd: amount * (s.stable ? 1 : (price[s.chain.id] ?? 0)) };
  });
}

export type DepositQuote = {
  /** USDC that lands in the Hyperliquid account. */
  receive: number;
  feesUsd: number;
  gasUsd: number;
  /** Native coin the transaction itself needs (gas + value), raw units. */
  nativeNeeded: bigint;
  seconds: number;
  route: string;
  approvalAddress: Address | null;
  tx: { to: Address; data: `0x${string}`; value: bigint; gas?: bigint };
};

type LifiQuote = {
  tool: string;
  toolDetails?: { name?: string };
  estimate: {
    toAmount: string;
    executionDuration: number;
    approvalAddress?: string;
    feeCosts?: { amountUSD?: string; included?: boolean }[];
    gasCosts?: { amount?: string; amountUSD?: string }[];
  };
  transactionRequest: { to: string; data: string; value?: string; gasLimit?: string };
};

/** Asks LI.FI for the route from `source` into `user`'s Hyperliquid account. */
export async function quoteDeposit(source: FundingSource, raw: bigint, user: Address, signal?: AbortSignal) {
  const params = new URLSearchParams({
    fromChain: String(source.chain.id),
    toChain: String(HYPERCORE),
    fromToken: source.token,
    toToken: HL_PERP_USDC,
    fromAmount: raw.toString(),
    fromAddress: user,
    toAddress: user,
    integrator: "winx",
    order: "FASTEST",
    slippage: "0.005",
  });
  const res = await fetch(`${LIFI}/quote?${params}`, { signal });
  const body = (await res.json()) as LifiQuote & { message?: string };
  if (!res.ok || !body.transactionRequest) {
    throw new Error(
      /no available quotes|no routes/i.test(body.message ?? "")
        ? "No route for this amount. Try a larger amount or another token."
        : (body.message ?? "Couldn't get a quote. Try again."),
    );
  }
  const e = body.estimate;
  const value = BigInt(body.transactionRequest.value ?? "0");
  const gasRaw = (e.gasCosts ?? []).reduce((sum, g) => sum + BigInt(g.amount ?? "0"), 0n);
  return {
    receive: Number(e.toAmount) / 1e6,
    feesUsd: (e.feeCosts ?? []).reduce((sum, f) => sum + (Number(f.amountUSD) || 0), 0),
    gasUsd: (e.gasCosts ?? []).reduce((sum, g) => sum + (Number(g.amountUSD) || 0), 0),
    nativeNeeded: value + gasRaw,
    seconds: e.executionDuration,
    route: body.tool === "hyperliquidNative" ? "Hyperliquid bridge" : (body.toolDetails?.name ?? body.tool),
    approvalAddress: !isNative(source) && e.approvalAddress ? (e.approvalAddress as Address) : null,
    tx: {
      to: body.transactionRequest.to as Address,
      data: body.transactionRequest.data as `0x${string}`,
      value,
      gas: body.transactionRequest.gasLimit ? BigInt(body.transactionRequest.gasLimit) : undefined,
    },
  } satisfies DepositQuote;
}

export type TransferStatus = "PENDING" | "DONE" | "FAILED" | "NOT_FOUND" | "INVALID";

/** Where a sent deposit is: LI.FI tracks it until it lands on Hyperliquid. */
export async function depositStatus(source: FundingSource, txHash: string) {
  const params = new URLSearchParams({ txHash, fromChain: String(source.chain.id), toChain: String(HYPERCORE) });
  const res = await fetch(`${LIFI}/status?${params}`);
  const body = (await res.json()) as { status?: TransferStatus; substatusMessage?: string };
  return { status: body.status ?? "NOT_FOUND", message: body.substatusMessage ?? "" };
}

/** Parses "12.5" into raw units, flooring extra decimals. */
export function toRaw(text: string, decimals: number): bigint | null {
  if (!/^\d*\.?\d*$/.test(text) || text === "" || text === ".") return null;
  const [whole, frac = ""] = text.split(".");
  return BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
}

export function fromRaw(raw: bigint, decimals: number, places = 6): string {
  const text = (Number(raw) / 10 ** decimals).toFixed(places);
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}
