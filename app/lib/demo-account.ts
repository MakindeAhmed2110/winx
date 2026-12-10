import { useSyncExternalStore } from "react";
import { marketStatsSnapshot } from "../hooks/use-market-stats";
import { markets } from "./config";
import { extendedMarketStatsUrl, liveMarketFetch, parseMarketStats } from "./market-stats";
import type { CashStep } from "./portfolio-curve";
import type { LocalNote, LocalPosition } from "./privacy/notes";

/**
 * Demo account (dev server only). Open any page with `?demo=1` to sign in a
 * pretend account with balances, open positions and a shielded note, so every
 * screen can be tried without Privy or a funded testnet wallet. Orders, closes,
 * deposits and withdrawals change this pretend account only; nothing is sent
 * to the chain. `?demo=0`, or "Exit demo" in the account menu, turns it off.
 */

/** Lowercase so viem's getAddress accepts it. Never used on-chain. */
export const DEMO_ADDRESS = "0xde30de30de30de30de30de30de30de30de30de30" as const;

const FLAG_KEY = "winx.demo";
const STATE_KEY = "winx.demo.account.v1";

let active: boolean | null = null;

export function demoActive(): boolean {
  if (!import.meta.env.DEV || typeof window === "undefined") return false;
  if (active != null) return active;
  try {
    const param = new URLSearchParams(window.location.search).get("demo");
    if (param === "1") window.localStorage.setItem(FLAG_KEY, "1");
    if (param === "0") window.localStorage.removeItem(FLAG_KEY);
    active = window.localStorage.getItem(FLAG_KEY) === "1";
  } catch {
    active = false;
  }
  return active;
}

/** Turns the demo off and reloads without `?demo`. The demo account is kept for next time. */
export function exitDemo() {
  try {
    window.localStorage.removeItem(FLAG_KEY);
  } catch {
    // Storage blocked: the reload below still drops the URL flag.
  }
  const url = new URL(window.location.href);
  url.searchParams.delete("demo");
  window.location.replace(url.toString());
}

export type DemoState = {
  /** USDW in the trading wallet, 6 decimals. */
  usdw: string;
  /** ETH for gas, as the desk shows it. */
  eth: string;
  notes: LocalNote[];
  positions: LocalPosition[];
  /** Cash in and out (faucet, deposit, withdraw), for the Portfolio chart. */
  steps: CashStep[];
  seeded: boolean;
};

const EMPTY: DemoState = { usdw: "0", eth: "0.000000", notes: [], positions: [], steps: [], seeded: false };

function load(): DemoState {
  if (typeof window === "undefined") return EMPTY;
  try {
    const raw = window.localStorage.getItem(STATE_KEY);
    if (raw) return { ...EMPTY, ...(JSON.parse(raw) as Partial<DemoState>) };
  } catch {
    // fall through to an empty account
  }
  return EMPTY;
}

let state: DemoState = load();
const listeners = new Set<() => void>();

function commit(next: DemoState) {
  state = next;
  try {
    window.localStorage.setItem(STATE_KEY, JSON.stringify(next));
  } catch {
    // The demo still works for this tab without storage.
  }
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (event.key !== STATE_KEY) return;
  state = load();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

export function useDemoState(): DemoState {
  return useSyncExternalStore(subscribe, () => state, () => EMPTY);
}

export function readDemoState(): DemoState {
  return state;
}

const units = (usd: number) => BigInt(Math.round(usd * 1e6));
const price8 = (usd: number) => BigInt(Math.round(usd * 1e8)).toString();

function fakeHash(): `0x${string}` {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function marketById(marketId: number) {
  return marketId === markets.eth.id ? markets.eth : markets.btc;
}

/**
 * Current Extended mark, the same feed the positions panel prices with. Uses
 * the shared stats poll's latest answer (a few seconds old at most while the
 * ticker is up) and only asks Extended itself when there is none: that request
 * goes through the dev proxy and took over a second.
 */
export async function demoMark(marketId: number): Promise<number | null> {
  const extendedMarket = marketById(marketId).extendedMarket;
  const cached = marketStatsSnapshot(extendedMarket).data;
  if (cached && (cached.markPrice || cached.lastPrice)) return cached.markPrice || cached.lastPrice;
  try {
    const res = await fetch(extendedMarketStatsUrl(extendedMarket), liveMarketFetch);
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: { marketStats?: Record<string, string | number> }[] };
    const raw = body.data?.[0]?.marketStats;
    if (!raw) return null;
    const stats = parseMarketStats(raw);
    return stats.markPrice || stats.lastPrice || null;
  } catch {
    return null;
  }
}

/** Hourly close nearest to `hoursAgo`, so a seeded position's entry matches the real chart. */
async function closeHoursAgo(marketId: number, hoursAgo: number): Promise<number | null> {
  const market = encodeURIComponent(marketById(marketId).extendedMarket);
  try {
    const res = await fetch(`/extended/api/v1/info/candles/${market}/trades?interval=PT1H&limit=48`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: { c?: string; T?: number }[] };
    const rows = (body.data ?? [])
      .map((row) => {
        const t = Number(row.T ?? 0);
        return { t: t > 1e12 ? t : t * 1000, c: Number(row.c) };
      })
      .filter((row) => row.t > 0 && Number.isFinite(row.c) && row.c > 0);
    if (rows.length === 0) return null;
    const target = Date.now() - hoursAgo * 3_600_000;
    let best = rows[0];
    for (const row of rows) if (Math.abs(row.t - target) < Math.abs(best.t - target)) best = row;
    return best.c;
  } catch {
    return null;
  }
}

function position(input: {
  marketId: number;
  isLong: boolean;
  leverage: number;
  margin: number;
  entry: number;
  createdAt: number;
}): LocalPosition {
  return {
    commitment: fakeHash(),
    noteCommitment: fakeHash(),
    marketId: input.marketId,
    isLong: input.isLong,
    leverage: input.leverage,
    size: (units(input.margin) * BigInt(input.leverage)).toString(),
    margin: units(input.margin).toString(),
    entryPrice: price8(input.entry),
    posBlinding: "0",
    openedAt: Math.floor(input.createdAt / 1000).toString(),
    fundingIndexEntry: "0",
    createdAt: input.createdAt,
  };
}

function note(amount: bigint, createdAt: number): LocalNote {
  return {
    commitment: fakeHash(),
    amount: amount.toString(),
    blinding: "0",
    owner: "0",
    leafIndex: 0,
    spent: false,
    createdAt,
  };
}

/** The starting account: three open positions, wallet and shielded USDW, and gas. */
const SEED = [
  { marketId: markets.btc.id, isLong: true, leverage: 20, margin: 250, hoursAgo: 30 },
  { marketId: markets.eth.id, isLong: false, leverage: 15, margin: 150, hoursAgo: 9 },
  { marketId: markets.eth.id, isLong: true, leverage: 25, margin: 100, hoursAgo: 2 },
] as const;

let seeding: Promise<void> | null = null;

export function ensureDemoSeeded(): Promise<void> {
  if (state.seeded) return Promise.resolve();
  seeding ??= seed().finally(() => {
    seeding = null;
  });
  return seeding;
}

async function seed() {
  const now = Date.now();
  const entries = await Promise.all(
    SEED.map(async (row) => (await closeHoursAgo(row.marketId, row.hoursAgo)) ?? (await demoMark(row.marketId))),
  );
  // No prices (offline or proxy down): try again on the next page load.
  if (entries.some((entry) => entry == null)) return;
  commit({
    usdw: units(10_000).toString(),
    eth: "0.050000",
    notes: [note(units(2_500), now - 3 * 86_400_000)],
    positions: SEED.map((row, i) =>
      position({ ...row, entry: entries[i] as number, createdAt: now - row.hoursAgo * 3_600_000 }),
    ),
    steps: [],
    seeded: true,
  });
}

/** Clears the demo account and builds a fresh one. */
export function resetDemo(): Promise<void> {
  commit(EMPTY);
  return ensureDemoSeeded();
}

function pnlOf(pos: LocalPosition, exit: number): number {
  const entry = Number(pos.entryPrice) / 1e8;
  const notional = Number(pos.size) / 1e6;
  return entry > 0 ? (pos.isLong ? 1 : -1) * ((exit - entry) / entry) * notional : 0;
}

export const demoAccount = {
  /** Margin leaves the wallet, as when the real desk shields it into the trade. */
  open(input: { marketId: number; isLong: boolean; leverage: number; margin: number; entry: number }) {
    const margin = units(input.margin);
    if (margin <= 0n) throw new Error("Enter a margin amount.");
    if (margin > BigInt(state.usdw)) throw new Error("Not enough USDW in the demo wallet.");
    const pos = position({ ...input, createdAt: Date.now() });
    commit({
      ...state,
      usdw: (BigInt(state.usdw) - margin).toString(),
      positions: [...state.positions, pos],
    });
    return pos;
  },

  /** The payout (margin plus P&L, never below zero) lands as a shielded note, as on the real desk. */
  close(commitment: `0x${string}`, exit: number) {
    const pos = state.positions.find((p) => p.commitment === commitment);
    if (!pos) throw new Error("That position is already closed.");
    const payout = BigInt(Math.max(0, Math.round(Number(pos.margin) + pnlOf(pos, exit) * 1e6)));
    commit({
      ...state,
      positions: state.positions.filter((p) => p.commitment !== commitment),
      notes: payout > 0n ? [...state.notes, note(payout, Date.now())] : state.notes,
    });
    return { position: pos, payout };
  },

  /** Moves shielded notes (one, or all) to the wallet. */
  unshield(commitment?: `0x${string}`) {
    let amount = 0n;
    const notes = state.notes.map((n) => {
      if (n.spent || (commitment && n.commitment !== commitment)) return n;
      amount += BigInt(n.amount);
      return { ...n, spent: true, spentBy: "withdraw" as const };
    });
    if (amount === 0n) throw new Error("No shielded USDW to withdraw.");
    commit({ ...state, notes, usdw: (BigInt(state.usdw) + amount).toString() });
    return amount;
  },

  deposit(amount: number) {
    commit({
      ...state,
      usdw: (BigInt(state.usdw) + units(amount)).toString(),
      steps: [...state.steps, { t: Date.now(), delta: amount }],
    });
  },

  /** The header Faucet: 1,000 USDW and 0.025 ETH. */
  faucet() {
    commit({
      ...state,
      usdw: (BigInt(state.usdw) + units(1_000)).toString(),
      eth: (Number(state.eth) + 0.025).toFixed(6),
      steps: [...state.steps, { t: Date.now(), delta: 1_000 }],
    });
  },

  withdraw(amount: number) {
    const value = units(amount);
    if (value > BigInt(state.usdw)) throw new Error("Amount is above your unshielded balance.");
    commit({
      ...state,
      usdw: (BigInt(state.usdw) - value).toString(),
      steps: [...state.steps, { t: Date.now(), delta: -amount }],
    });
  },
};
