import { defineChain } from "viem";
import { arbitrum, bsc, mainnet } from "viem/chains";

/**
 * Which venue the desk trades on. "hyperliquid" (default): the user's own
 * Hyperliquid account, signed by the wallet they connect. "private" is the
 * ZK engine on Robinhood Chain, which trades from a Privy embedded wallet.
 */
export const VENUE: "hyperliquid" | "private" =
  import.meta.env.VITE_VENUE === "private" ? "private" : "hyperliquid";

export const HL_VENUE = VENUE === "hyperliquid";

/**
 * Robinhood Chain mainnet, where users hold ETH and USDG.
 * The private engine uses this same chain when the app is pointed at chain 4663.
 */
export const robinhoodChain = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } },
  blockExplorers: { default: { name: "Robinhood Explorer", url: "https://robin.etherscan.io" } },
});

/** Networks a Hyperliquid deposit can start from (the wallet must be able to switch to them). */
export const FUNDING_CHAINS = [robinhoodChain, mainnet, arbitrum, bsc] as const;

/** Network for sign-in and Privy's default: one every wallet already knows. */
export const SIGN_IN_CHAIN = arbitrum;
