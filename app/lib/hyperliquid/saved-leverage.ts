import { SubscriptionClient, WebSocketTransport } from "@nktkas/hyperliquid";
import { HL_TRADE_TESTNET } from "./client";

/**
 * The leverage Hyperliquid has saved for a coin, pushed about every 5 seconds.
 * Only an answer this fresh counts: after a dropped connection, or a change made
 * on another device, the order sets the leverage itself as before.
 */
const FRESH_MS = 8_000;

type Saved = { user: string; coin: string; isolated: boolean; value: number; at: number };
let saved: Saved | null = null;
let live: SubscriptionClient | null = null;

/** Follows one coin's saved leverage. Returns a stop function. */
export function watchLeverage(user: string, coin: string): () => void {
  live ??= new SubscriptionClient({ transport: new WebSocketTransport({ isTestnet: HL_TRADE_TESTNET }) });
  let stopped = false;
  let stop: (() => void) | null = null;
  live
    .activeAssetData({ user: user as `0x${string}`, coin }, (data) => {
      if (stopped || data.coin !== coin || data.user.toLowerCase() !== user.toLowerCase()) return;
      saved = { user, coin, isolated: data.leverage.type === "isolated", value: data.leverage.value, at: Date.now() };
    })
    .then((sub) => {
      stop = () => void sub.unsubscribe().catch(() => undefined);
      if (stopped) stop();
    })
    .catch(() => undefined); // Without it every order just sets the leverage.
  return () => {
    stopped = true;
    stop?.();
  };
}

/** True only when Hyperliquid said moments ago that this exact leverage is set. */
export function leverageIsSet(user: string | undefined, coin: string, leverage: number): boolean {
  return Boolean(
    saved &&
      user &&
      saved.user === user &&
      saved.coin === coin &&
      saved.isolated &&
      saved.value === leverage &&
      Date.now() - saved.at < FRESH_MS,
  );
}
