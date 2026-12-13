import { useSyncExternalStore } from "react";
import { defineChain } from "viem";
import { arbitrum, bsc, mainnet } from "viem/chains";

export type Venue = "hyperliquid" | "private";

/** The build's default: VITE_VENUE=private, otherwise Hyperliquid. */
export const DEFAULT_VENUE: Venue =
  import.meta.env.VITE_VENUE === "private" ? "private" : "hyperliquid";

const VENUE_KEY = "winx.venue";

function readVenue(): Venue {
  if (typeof window === "undefined") return DEFAULT_VENUE;
  try {
    const saved = window.localStorage.getItem(VENUE_KEY);
    if (saved === "private" || saved === "hyperliquid") return saved;
  } catch {
    // Storage blocked: use the build's default.
  }
  return DEFAULT_VENUE;
}

let current: Venue = readVenue();
const listeners = new Set<() => void>();

/**
 * Which venue the desk trades on, picked with the Private / Hyperliquid
 * toggle (the build's default until the user picks).
 * - "hyperliquid": the user's own Hyperliquid account, signed by the wallet
 *   they connect. Public, USDC margin, Hyperliquid's liquidity and leverage.
 * - "private": the ZK engine on Robinhood Chain with Winx's own pool. USDG
 *   margin, capped (lib/usdg-cap).
 * Live: components read it with `useVenue()` and re-render on a switch;
 * plain functions read `getVenue()` at the moment they run.
 */
export function getVenue(): Venue {
  return current;
}

export function isHlVenue() {
  return current === "hyperliquid";
}

/** Switch venue: remembered in this browser, applied at once (no reload). */
export function setVenue(next: Venue) {
  if (next === current) return;
  current = next;
  try {
    window.localStorage.setItem(VENUE_KEY, next);
  } catch {
    // Storage blocked: the switch still holds for this visit.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The current venue; re-renders the component when the toggle switches. */
export function useVenue(): Venue {
  return useSyncExternalStore(subscribe, getVenue, () => DEFAULT_VENUE);
}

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
