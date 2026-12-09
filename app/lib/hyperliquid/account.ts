import { useEffect, useState } from "react";
import { hlInfo } from "./client";

type ClearinghouseState = Awaited<ReturnType<typeof hlInfo.clearinghouseState>>;
type OpenOrders = Awaited<ReturnType<typeof hlInfo.frontendOpenOrders>>;

export type HlAccount = {
  user: string;
  state: ClearinghouseState | null;
  orders: OpenOrders;
  /** Mid prices on the trading network, by coin. */
  mids: Record<string, string>;
  /** First answer arrived (or failed). */
  loaded: boolean;
  error: string | null;
};

const POLL_MS = 3_000;

const EMPTY = (user: string): HlAccount => ({ user, state: null, orders: [], mids: {}, loaded: false, error: null });

/**
 * One poll per user, shared by every desk on the page: positions, margin,
 * open orders and mids. Stops when nothing is watching.
 */
const accounts = new Map<string, HlAccount>();
const listeners = new Map<string, Set<() => void>>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

async function poll(user: string) {
  timers.delete(user);
  const prev = accounts.get(user) ?? EMPTY(user);
  try {
    const [state, orders, mids] = await Promise.all([
      hlInfo.clearinghouseState({ user: user as `0x${string}` }),
      hlInfo.frontendOpenOrders({ user: user as `0x${string}` }),
      hlInfo.allMids(),
    ]);
    accounts.set(user, { user, state, orders, mids, loaded: true, error: null });
  } catch (err) {
    accounts.set(user, { ...prev, loaded: true, error: err instanceof Error ? err.message : String(err) });
  }
  for (const listener of listeners.get(user) ?? []) listener();
  if (listeners.get(user)?.size) timers.set(user, setTimeout(() => void poll(user), POLL_MS));
}

/** Asks for fresh data now (after placing or cancelling an order). */
export function refreshHlAccount(user: string | undefined) {
  if (!user) return Promise.resolve();
  const key = user.toLowerCase();
  const timer = timers.get(key);
  if (timer) clearTimeout(timer);
  return poll(key);
}

function subscribe(user: string, listener: () => void) {
  let set = listeners.get(user);
  if (!set) listeners.set(user, (set = new Set()));
  set.add(listener);
  if (set.size === 1 && !timers.has(user)) void poll(user);
  return () => {
    set!.delete(listener);
    if (set!.size === 0) {
      const timer = timers.get(user);
      if (timer) clearTimeout(timer);
      timers.delete(user);
    }
  };
}

/** The user's Hyperliquid account on the trading network, or null without a user. */
export function useHlAccount(user: string | undefined): HlAccount | null {
  const key = user?.toLowerCase() ?? "";
  const [account, setAccount] = useState<HlAccount | null>(() => (key ? accounts.get(key) ?? EMPTY(key) : null));

  useEffect(() => {
    if (!key) {
      setAccount(null);
      return;
    }
    setAccount(accounts.get(key) ?? EMPTY(key));
    return subscribe(key, () => setAccount(accounts.get(key) ?? EMPTY(key)));
  }, [key]);

  return account && account.user === key ? account : key ? EMPTY(key) : null;
}
