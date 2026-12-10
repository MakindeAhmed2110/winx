import { arbitrum, base, bsc, mainnet, optimism, polygon } from "viem/chains";

/**
 * Which venue the desk trades on. "hyperliquid" (default): the user's own
 * Hyperliquid account, signed by the wallet they connect. "private" is the
 * ZK engine on Robinhood Chain, which trades from a Privy embedded wallet.
 */
export const VENUE: "hyperliquid" | "private" =
  import.meta.env.VITE_VENUE === "private" ? "private" : "hyperliquid";

export const HL_VENUE = VENUE === "hyperliquid";

/** Networks a Hyperliquid deposit can start from (the wallet must be able to switch to them). */
export const FUNDING_CHAINS = [arbitrum, base, mainnet, optimism, polygon, bsc] as const;
