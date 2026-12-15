import { createPublicClient, http, parseEther } from "viem";
import { addresses, robinhoodTestnet } from "./config";

/**
 * RETIRED (2026-12-15): testnet only, no longer used. Swaps go through
 * lib/coin-swap on mainnet. Kept for reference.
 *
 * Winx pool on Robinhood Chain testnet: send ETH, receive USDW.
 * `quote` is the amount the payable `swap()` will mint for that ETH.
 */
export const usdwSwapAbi = [
  {
    type: "function",
    name: "quote",
    stateMutability: "view",
    inputs: [{ name: "ethIn", type: "uint256" }],
    outputs: [{ name: "usdwOut", type: "uint256" }],
  },
  {
    type: "function",
    name: "swap",
    stateMutability: "payable",
    inputs: [],
    outputs: [{ name: "usdwOut", type: "uint256" }],
  },
] as const;

export const USDW_SWAP = addresses.swap;
export const USDW_ICON = "/assets/usdg.png";
/** Leave this much ETH in the wallet so the swap can pay for gas. */
export const USDW_SWAP_GAS_ETH = 0.0002;

const reader = createPublicClient({
  chain: robinhoodTestnet,
  transport: http(robinhoodTestnet.rpcUrls.default.http[0], { timeout: 10_000 }),
});

export function parseEthInput(text: string): bigint | null {
  const clean = text.endsWith(".") ? text.slice(0, -1) : text;
  if (!clean || !/^\d+(\.\d{1,18})?$/.test(clean)) return null;
  try {
    return parseEther(clean);
  } catch {
    return null;
  }
}

/** USDW (6 decimals) the pool pays for `ethWei`. */
export function quoteEthToUsdw(ethWei: bigint): Promise<bigint> {
  if (ethWei <= 0n) return Promise.resolve(0n);
  return reader.readContract({
    address: USDW_SWAP,
    abi: usdwSwapAbi,
    functionName: "quote",
    args: [ethWei],
  });
}
