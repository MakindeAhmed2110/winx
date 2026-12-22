import { type Address, type PublicClient } from "viem";
import { USDG } from "./config";
import { robinhoodChain } from "./venue";

const noncesAbi = [
  {
    type: "function",
    name: "nonces",
    stateMutability: "view",
    inputs: [{ name: "owner", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

export type WinksFee = {
  /** USDG units (6 decimals) the user approves. */
  raw: bigint;
  usd: number;
  eth: number;
  /** Winx can pay it now, to be paid back at unshield (lib/fee-tab.ts). */
  covered: boolean;
};

type WinksAnswer = { relayer?: string | null; fee?: { raw?: string; usd?: number } | null; covers?: boolean };

/** Dollar cost of a relayed private open, priced by the server. */
export async function quoteWinksFee(): Promise<WinksFee> {
  const res = await fetch("/api/timed-tx");
  if (!res.ok) throw new Error("Couldn't price the Winx fee.");
  return feeOf((await res.json()) as WinksAnswer);
}

/**
 * Who sends a private open and what it costs, from one request. A null relayer
 * means Winx can't send it, and the wallet does it itself.
 */
export async function loadWinksOffer(): Promise<{ relayer: Address; fee: () => WinksFee } | null> {
  try {
    const res = await fetch("/api/timed-tx");
    if (!res.ok) return null;
    const json = (await res.json()) as WinksAnswer;
    return json.relayer?.startsWith("0x") ? { relayer: json.relayer as Address, fee: () => feeOf(json) } : null;
  } catch {
    return null;
  }
}

function feeOf(json: WinksAnswer): WinksFee {
  if (!json.fee?.raw) throw new Error("Couldn't price the Winx fee.");
  return { raw: BigInt(json.fee.raw), usd: Number(json.fee.usd) || Number(json.fee.raw) / 1e6, eth: 0, covered: json.covers === true };
}

export async function winksNonce(publicClient: PublicClient, owner: Address) {
  return publicClient.readContract({
    address: USDG,
    abi: noncesAbi,
    functionName: "nonces",
    args: [owner],
  });
}

export const WINKS_PERMIT_DOMAIN = {
  name: "Global Dollar",
  version: "1",
  chainId: robinhoodChain.id,
  verifyingContract: USDG,
} as const;

export const WINKS_PERMIT_TYPES = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "spender", type: "address" },
    { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
} as const;
