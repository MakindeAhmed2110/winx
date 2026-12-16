import { erc20Abi, type Address } from "viem";
import { USDG } from "./config";
import { chainClient } from "./hyperliquid/funding";
import { robinhoodChain } from "./venue";

/**
 * Swaps between the three Winx currencies, routed by LI.FI (no API key):
 * - ETH on Robinhood Chain (gas, and a way in),
 * - USDG on Robinhood Chain (Private trading),
 * - USDC in the user's Hyperliquid account (Hyperliquid trading).
 *
 * From ETH or USDG it is one Robinhood Chain transaction (plus an approval
 * for USDG). From Hyperliquid USDC there is no transaction: the wallet signs
 * LI.FI's messages (a Relay nonce and a Hyperliquid "send asset") and LI.FI
 * relays them, so no gas is needed.
 */

const LIFI = "https://li.quest/v1";
const HYPERCORE = 1337;
const NATIVE: Address = "0x0000000000000000000000000000000000000000";

export type Coin = "ETH" | "USDG" | "USDC";

export const COINS: Record<
  Coin,
  { chainId: number; token: string; decimals: number; icon: string; where: string }
> = {
  ETH: { chainId: robinhoodChain.id, token: NATIVE, decimals: 18, icon: "/assets/eth.svg", where: "Robinhood Chain" },
  USDG: { chainId: robinhoodChain.id, token: USDG, decimals: 6, icon: "/assets/usdg.png", where: "Robinhood Chain" },
  // Perp USDC on HyperCore, as LI.FI names it (unified accounts: perps and spot are one balance).
  USDC: { chainId: HYPERCORE, token: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", decimals: 6, icon: "/assets/usdc.svg", where: "Hyperliquid" },
};

export const COIN_LIST: Coin[] = ["USDG", "USDC", "ETH"];

/** Hyperliquid loses deposits under 5 USDC; keep a margin for fees. */
export const MIN_INTO_HL_USD = 6;

type TypedDataEntry = {
  domain: Record<string, unknown> & { chainId?: number | string };
  types: Record<string, { name: string; type: string }[]>;
  primaryType: string;
  message: Record<string, unknown>;
  signature?: `0x${string}`;
};

type LifiStep = {
  tool: string;
  toolDetails?: { name?: string };
  executionType?: "transaction" | "message";
  estimate: {
    toAmount: string;
    toAmountMin?: string;
    executionDuration: number;
    approvalAddress?: string;
    feeCosts?: { amountUSD?: string; included?: boolean }[];
    gasCosts?: { amount?: string; amountUSD?: string }[];
  };
  transactionRequest?: { to: string; data: string; value?: string; gasLimit?: string };
  typedData?: TypedDataEntry[];
  [key: string]: unknown;
};

export type SwapQuote = {
  from: Coin;
  to: Coin;
  receive: number;
  feesUsd: number;
  gasUsd: number;
  seconds: number;
  route: string;
  /** "tx": one Robinhood Chain transaction. "message": signed messages, relayed by LI.FI. */
  kind: "tx" | "message";
  /** Robinhood ETH the transaction needs (value + gas), raw. Zero for messages. */
  nativeNeeded: bigint;
  approvalAddress: Address | null;
  tx: { to: Address; data: `0x${string}`; value: bigint; gas?: bigint } | null;
  step: LifiStep;
};

function lifiError(message: string | undefined) {
  return /no available quotes|no routes/i.test(message ?? "")
    ? "No route for this amount. Try a larger amount."
    : (message ?? "Couldn't get a quote. Try again.");
}

/** Asks LI.FI how to turn `raw` of `from` into `to`, for `user`'s own wallet and Hyperliquid account. */
export async function quoteSwap(from: Coin, to: Coin, raw: bigint, user: Address, signal?: AbortSignal): Promise<SwapQuote> {
  const a = COINS[from];
  const b = COINS[to];
  const params = new URLSearchParams({
    fromChain: String(a.chainId),
    toChain: String(b.chainId),
    fromToken: from === "USDC" ? "USDC" : a.token,
    toToken: b.token,
    fromAmount: raw.toString(),
    fromAddress: user,
    toAddress: user,
    integrator: "winx",
    order: "FASTEST",
    slippage: "0.005",
  });
  // Leaving Hyperliquid has no transaction, only messages to sign.
  if (from === "USDC") params.set("executionType", "message");
  const res = await fetch(`${LIFI}/quote?${params}`, { signal });
  const step = (await res.json()) as LifiStep & { message?: string };
  const isMessage = from === "USDC";
  if (!res.ok || (isMessage ? !step.typedData?.length : !step.transactionRequest)) {
    throw new Error(lifiError(step.message));
  }
  const e = step.estimate;
  const value = BigInt(step.transactionRequest?.value ?? "0");
  const gasRaw = (e.gasCosts ?? []).reduce((sum, g) => sum + BigInt(g.amount ?? "0"), 0n);
  const tx = step.transactionRequest
    ? {
        to: step.transactionRequest.to as Address,
        data: step.transactionRequest.data as `0x${string}`,
        value,
        gas: step.transactionRequest.gasLimit ? BigInt(step.transactionRequest.gasLimit) : undefined,
      }
    : null;
  return {
    from,
    to,
    receive: Number(e.toAmount) / 10 ** b.decimals,
    feesUsd: (e.feeCosts ?? []).reduce((sum, f) => sum + (Number(f.amountUSD) || 0), 0),
    gasUsd: (e.gasCosts ?? []).reduce((sum, g) => sum + (Number(g.amountUSD) || 0), 0),
    seconds: e.executionDuration,
    route: step.toolDetails?.name ?? step.tool,
    kind: isMessage ? "message" : "tx",
    nativeNeeded: isMessage ? 0n : value + gasRaw,
    approvalAddress: from === "USDG" && e.approvalAddress ? (e.approvalAddress as Address) : null,
    tx,
    step,
  };
}

/**
 * The entries LI.FI wants signed, in order, each ready for eth_signTypedData_v4
 * and with the network it must be signed on. Only the fields the type declares
 * are kept: LI.FI's Hyperliquid message also carries "type" and
 * "signatureChainId", which some wallets (OKX) reject as invalid parameters.
 * EIP-712 hashes declared fields only, so the signature is the same.
 */
export function messagesToSign(quote: SwapQuote) {
  return (quote.step.typedData ?? []).map((entry) => {
    const fields = entry.types[entry.primaryType] ?? [];
    const message = Object.fromEntries(fields.map((f) => [f.name, entry.message[f.name]]));
    const types = Object.fromEntries(Object.entries(entry.types).filter(([name]) => name !== "EIP712Domain"));
    return {
      entry,
      typed: { domain: entry.domain, types, primaryType: entry.primaryType, message },
      chainId: Number(entry.domain.chainId ?? 0) || null,
    };
  });
}

/**
 * Hands the signed messages to LI.FI, which relays them (Hyperliquid send,
 * then the bridge). The step goes back exactly as quoted; only the
 * signatures are added. Returns LI.FI's task id for status.
 */
export async function relaySigned(quote: SwapQuote, signatures: `0x${string}`[]): Promise<string> {
  const entries = quote.step.typedData ?? [];
  if (signatures.length !== entries.length) throw new Error("Every message must be signed.");
  const { message: _ignored, ...step } = quote.step as LifiStep & { message?: string };
  const body = { ...step, typedData: entries.map((entry, i) => ({ ...entry, signature: signatures[i] })) };
  const res = await fetch(`${LIFI}/advanced/relay`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).catch(() => {
    // The request may have arrived even though the answer didn't.
    throw new Error("Lost the connection while sending. Check both balances before you try again.");
  });
  const json = (await res.json().catch(() => ({}))) as {
    status?: string;
    data?: { taskId?: string; message?: string };
    message?: string;
  };
  const taskId = json.data?.taskId;
  if (!res.ok || json.status !== "ok" || !taskId) {
    throw new Error(json.data?.message ?? json.message ?? "LI.FI didn't accept the signed transfer. Nothing was sent.");
  }
  return taskId;
}

export type SwapStatus = "PENDING" | "DONE" | "FAILED" | "NOT_FOUND" | "INVALID";

/** Where a sent swap is. Pass the Robinhood tx hash, or LI.FI's task id for signed messages. */
export async function swapStatus(
  swap: { from: Coin; to: Coin; tool: string },
  ref: { txHash?: string; taskId?: string },
) {
  const params = new URLSearchParams({
    fromChain: String(COINS[swap.from].chainId),
    toChain: String(COINS[swap.to].chainId),
    bridge: swap.tool,
  });
  if (ref.taskId) params.set("taskId", ref.taskId);
  if (ref.txHash) params.set("txHash", ref.txHash);
  const res = await fetch(`${LIFI}/status?${params}`);
  const body = (await res.json().catch(() => ({}))) as {
    status?: SwapStatus;
    substatus?: string;
    substatusMessage?: string;
  };
  return { status: body.status ?? "NOT_FOUND", message: body.substatusMessage ?? "" };
}

/** ETH and USDG in the wallet on Robinhood Chain mainnet. */
export async function robinhoodBalances(user: Address) {
  const client = chainClient(robinhoodChain);
  const [eth, usdg] = await Promise.all([
    client.getBalance({ address: user }).catch(() => null),
    client
      .readContract({ address: USDG, abi: erc20Abi, functionName: "balanceOf", args: [user] })
      .catch(() => null),
  ]);
  return {
    ETH: eth == null ? null : Number(eth) / 1e18,
    USDG: usdg == null ? null : Number(usdg) / 1e6,
  };
}
