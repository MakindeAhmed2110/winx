import { useEffect, useState } from "react";
import { HttpTransport, InfoClient } from "@nktkas/hyperliquid";

/**
 * Read-only Hyperliquid prices (mid of each perp's book), for showing next to
 * our own mark. Nothing here signs, trades or needs an account.
 *
 * Defaults to Hyperliquid mainnet data: its testnet prices are not real
 * market prices (some coins sit far from the real one). Set
 * VITE_HL_TESTNET=1 to read testnet instead. Anything that ever signs or
 * trades must use testnet until mainnet is decided.
 */
const info = new InfoClient({
  transport: new HttpTransport({ isTestnet: import.meta.env.VITE_HL_TESTNET === "1", timeout: 10_000 }),
});

const POLL_MS = 5_000;

/** One request covers every coin; it runs only while something is subscribed. */
let mids: Record<string, string> = {};
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let inflight = false;

async function poll() {
  if (inflight) return;
  inflight = true;
  try {
    mids = await info.allMids();
    for (const listener of listeners) listener();
  } catch {
    // Keep the last prices if Hyperliquid is unreachable.
  } finally {
    inflight = false;
    timer = listeners.size > 0 ? setTimeout(poll, POLL_MS) : null;
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer && !inflight) void poll();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

function midOf(coin: string): number | null {
  const value = Number(mids[coin]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Hyperliquid's mid price for a perp coin ("BTC", "ETH", …), or null when
 * Hyperliquid has no such market or hasn't answered yet. Pass "" for none.
 */
export function useHyperliquidMid(coin: string): number | null {
  const [state, setState] = useState(() => ({ coin, price: coin ? midOf(coin) : null }));

  useEffect(() => {
    if (!coin) {
      setState({ coin, price: null });
      return;
    }
    setState({ coin, price: midOf(coin) });
    return subscribe(() => setState({ coin, price: midOf(coin) }));
  }, [coin]);

  return coin && state.coin === coin ? state.price : null;
}
