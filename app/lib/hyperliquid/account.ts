import { useEffect, useState } from "react";
import { noteHyperliquidFills } from "../desk-note";
import { HL_EXTRA_DEXES, hlInfo } from "./client";
import { rememberOrderLots } from "./lots";

type ClearinghouseState = Awaited<ReturnType<typeof hlInfo.clearinghouseState>>;
type OpenOrders = Awaited<ReturnType<typeof hlInfo.frontendOpenOrders>>;
type Fills = Awaited<ReturnType<typeof hlInfo.userFills>>;

export type HlAccount = {
  user: string;
  state: ClearinghouseState | null;
  orders: OpenOrders;
  /** Mid prices on the trading network, by coin. */
  mids: Record<string, string>;
  /**
   * USDC in the spot balance. Unified accounts (Hyperliquid's newer default)
   * keep all USDC here and use it as trading margin, so the perps balance
   * reads 0 even when the account is funded.
   */
  spotUsdc: { total: number; available: number };
  /** Recent fills (newest 2000), used to split positions into separate trades. */
  fills: Fills;
  /** First answer arrived (or failed). */
  loaded: boolean;
  error: string | null;
};

const POLL_MS = 3_000;

const EMPTY = (user: string): HlAccount => ({
  user,
  state: null,
  orders: [],
  mids: {},
  spotUsdc: { total: 0, available: 0 },
  fills: [],
  loaded: false,
  error: null,
});

/**
 * What the account can trade or withdraw with, and what it's worth: the
 * perps balance plus spot USDC (unified accounts hold it there).
 */
export function hlBalances(account: HlAccount | null) {
  const withdrawable = Number(account?.state?.withdrawable ?? 0);
  const perpsValue = Number(account?.state?.marginSummary.accountValue ?? 0);
  const spot = account?.spotUsdc ?? { total: 0, available: 0 };
  return { available: withdrawable + spot.available, value: perpsValue + spot.total };
}

type SpotState = Awaited<ReturnType<typeof hlInfo.spotClearinghouseState>>;
function spotUsdcOf(spot: SpotState) {
  const usdc = spot.balances.find((b) => b.coin === "USDC");
  const free = spot.tokenToAvailableAfterMaintenance?.find(([token]) => token === 0)?.[1];
  return {
    total: Number(usdc?.total ?? 0),
    available: free != null ? Number(free) : Math.max(0, Number(usdc?.total ?? 0) - Number(usdc?.hold ?? 0)),
  };
}

export type HlCash = {
  available: number;
  value: number;
  /**
   * An open cross-margin position leans on the whole balance, so taking money
   * out could bring its liquidation closer. Winx only opens isolated ones.
   */
  cross: boolean;
};

const hasCross = (state: ClearinghouseState | null | undefined) =>
  Boolean(state?.assetPositions.some((p) => p.position.leverage.type === "cross" && Number(p.position.szi) !== 0));

export function hlCash(account: HlAccount | null): HlCash | null {
  return account?.loaded && account.state ? { ...hlBalances(account), cross: hasCross(account.state) } : null;
}

/** Just the money, read once: far lighter on Hyperliquid's limits than the full account. */
export async function fetchHlCash(user: string): Promise<HlCash> {
  const id = user as `0x${string}`;
  const [main, spot, ...extra] = await Promise.all([
    hlInfo.clearinghouseState({ user: id }),
    hlInfo.spotClearinghouseState({ user: id }),
    ...HL_EXTRA_DEXES.map((dex) => hlInfo.clearinghouseState({ user: id, dex }).catch(() => null)),
  ]);
  const usdc = spotUsdcOf(spot);
  return {
    available: Number(main.withdrawable) + usdc.available,
    value: Number(main.marginSummary.accountValue) + usdc.total,
    // An exchange that didn't answer might hold one: assume it does.
    cross: [main, ...extra].some((state) => !state || hasCross(state)),
  };
}

/**
 * One poll per user, shared by every desk on the page: positions, margin,
 * open orders and mids. Stops when nothing is watching.
 */
const accounts = new Map<string, HlAccount>();
const listeners = new Map<string, Set<() => void>>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** Fills are heavy to fetch; only when positions change, or every 30 s. */
const FILLS_MS = 30_000;
const fillsSeen = new Map<string, { key: string; at: number }>();

async function poll(user: string) {
  timers.delete(user);
  const prev = accounts.get(user) ?? EMPTY(user);
  try {
    const [mainState, mainOrders, mainMids, spot, ...extra] = await Promise.all([
      hlInfo.clearinghouseState({ user: user as `0x${string}` }),
      hlInfo.frontendOpenOrders({ user: user as `0x${string}` }),
      hlInfo.allMids(),
      hlInfo.spotClearinghouseState({ user: user as `0x${string}` }),
      // Positions, orders and prices on the extra exchanges (trade.xyz stocks).
      ...HL_EXTRA_DEXES.map((dex) =>
        Promise.all([
          hlInfo.clearinghouseState({ user: user as `0x${string}`, dex }),
          hlInfo.frontendOpenOrders({ user: user as `0x${string}`, dex }),
          hlInfo.allMids({ dex }),
        ]).catch(() => null),
      ),
    ]);
    // One view across exchanges: balances stay the main account's (unified
    // accounts share them); positions, orders and mids are merged.
    const state: ClearinghouseState = {
      ...mainState,
      assetPositions: [...mainState.assetPositions, ...extra.flatMap((e) => e?.[0].assetPositions ?? [])],
    };
    const orders: OpenOrders = [...mainOrders, ...extra.flatMap((e) => e?.[1] ?? [])];
    const mids: Record<string, string> = Object.assign({}, mainMids, ...extra.map((e) => e?.[2] ?? {}));
    const spotUsdc = spotUsdcOf(spot);
    rememberOrderLots(orders);
    const key = state.assetPositions.map((p) => `${p.position.coin}:${p.position.szi}`).join("|");
    const seen = fillsSeen.get(user);
    let fills = prev.fills;
    if (!seen || seen.key !== key || Date.now() - seen.at > FILLS_MS) {
      fills = await hlInfo.userFills({ user: user as `0x${string}` }).catch(() => prev.fills);
      fillsSeen.set(user, { key, at: Date.now() });
    }
    accounts.set(user, { user, state, orders, mids, spotUsdc, fills, loaded: true, error: null });
    if (fills !== prev.fills && fills.length) noteHyperliquidFills(user, fills);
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
  fillsSeen.delete(key);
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
