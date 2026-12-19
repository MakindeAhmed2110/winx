import { useEffect, useState } from "react";
import { HttpTransport, InfoClient } from "@nktkas/hyperliquid";
import { HL_EXTRA_DEXES, HL_TRADE_TESTNET } from "../lib/hyperliquid/client";

/**
 * Read-only Hyperliquid prices (mid of each perp's book). Nothing here signs,
 * trades or needs an account.
 *
 * Two feeds:
 * - "display": real market prices for the ticker. Hyperliquid MAINNET by
 *   default, since testnet prices are not real (VITE_HL_TESTNET=1 switches).
 * - "trade": the network orders go to (mainnet unless VITE_HL_TRADE_TESTNET=1),
 *   so position P&L moves with the prices those positions actually trade at.
 */
type Network = "display" | "trade";

const POLL_MS = 5_000;
/** A tab nobody is looking at, and the longest wait while Hyperliquid refuses (429). */
const SLOW_MS = 30_000;

function createFeed(isTestnet: boolean) {
  const info = new InfoClient({ transport: new HttpTransport({ isTestnet, timeout: 10_000 }) });
  let mids: Record<string, string> = {};
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inflight = false;
  let failures = 0;

  async function poll() {
    if (inflight) return;
    inflight = true;
    try {
      // Main exchange plus the extra ones (trade.xyz stocks, "xyz:NVDA").
      const [main, ...extra] = await Promise.all([
        info.allMids(),
        ...HL_EXTRA_DEXES.map((dex) => info.allMids({ dex }).catch(() => ({}))),
      ]);
      failures = 0;
      mids = Object.assign({}, mids, main, ...extra);
      for (const listener of listeners) listener();
    } catch {
      // Keep the last prices if Hyperliquid is unreachable.
      failures += 1;
    } finally {
      inflight = false;
      const wait = document.hidden ? SLOW_MS : Math.min(POLL_MS * 2 ** failures, SLOW_MS);
      timer = listeners.size > 0 ? setTimeout(poll, wait) : null;
    }
  }

  // Back on the tab: fresh prices now, not at the end of the slow wait.
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden || !timer || failures) return;
      clearTimeout(timer);
      timer = null;
      void poll();
    });
  }

  return {
    get: () => mids,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (!timer && !inflight) void poll();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && timer) {
          clearTimeout(timer);
          timer = null;
        }
      };
    },
  };
}

const DISPLAY_TESTNET = import.meta.env.VITE_HL_TESTNET === "1";
const display = createFeed(DISPLAY_TESTNET);
/** Usually the same network, so one feed serves both. */
const feeds: Record<Network, ReturnType<typeof createFeed>> = {
  display,
  trade: HL_TRADE_TESTNET === DISPLAY_TESTNET ? display : createFeed(HL_TRADE_TESTNET),
};

function midOf(mids: Record<string, string>, coin: string): number | null {
  const value = Number(mids[coin]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Every Hyperliquid mid on a network, by coin. Pass enabled=false to skip polling. */
export function useHyperliquidMids(network: Network, enabled = true): Record<string, string> {
  const feed = feeds[network];
  const [mids, setMids] = useState(() => (enabled ? feed.get() : {}));
  useEffect(() => {
    if (!enabled) {
      setMids({});
      return;
    }
    setMids(feed.get());
    return feed.subscribe(() => setMids(feed.get()));
  }, [feed, enabled]);
  return mids;
}

/**
 * Hyperliquid's mid price for a perp coin ("BTC", "ETH", …), or null when
 * Hyperliquid has no such market or hasn't answered yet. Pass "" for none.
 */
export function useHyperliquidMid(coin: string, network: Network = "display"): number | null {
  const mids = useHyperliquidMids(network, Boolean(coin));
  return coin ? midOf(mids, coin) : null;
}
