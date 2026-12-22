import { useSyncExternalStore } from "react";
import { swapStatus, type Coin } from "./coin-swap";

/**
 * Money on its way between Robinhood Chain and Hyperliquid. Each transfer is
 * saved in this browser the moment it is sent, so closing the page loses
 * nothing: the next visit picks it up and says when it has landed.
 */
export type PendingMove = {
  user: string;
  from: Coin;
  to: Coin;
  amount: number;
  /** What LI.FI said would arrive. */
  receive: number;
  tool: string;
  txHash?: string;
  taskId?: string;
  at: number;
};

const KEY = "winx.pendingMove.v1";
/** After this long without an answer, stop watching (LI.FI refunds failures). */
const GIVE_UP_MS = 24 * 60 * 60_000;
/** LI.FI still knows nothing of it after this long: it was most likely never sent. */
const UNKNOWN_MS = 60 * 60_000;

type State = { pending: PendingMove | null; signing: number; landed: PendingMove | null; failed: string | null };
let state: State = { pending: read(), signing: 0, landed: null, failed: null };
const listeners = new Set<() => void>();

function read(): PendingMove | null {
  if (typeof window === "undefined") return null;
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) || "null") as PendingMove | null;
    if (!saved?.user || !(saved.txHash || saved.taskId) || Date.now() - saved.at > GIVE_UP_MS) return null;
    return saved;
  } catch {
    return null;
  }
}

function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function save(move: PendingMove | null) {
  try {
    if (move) window.localStorage.setItem(KEY, JSON.stringify(move));
    else window.localStorage.removeItem(KEY);
  } catch {
    // Storage blocked: it is still tracked while this page is open.
  }
  set({ pending: move });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const getMoves = () => state;
export function useMoves() {
  return useSyncExternalStore(subscribe, getMoves, getMoves);
}

/** A transfer already on its way for this wallet (checked across tabs). */
export function pendingFor(user: string | undefined): PendingMove | null {
  const move = read() ?? state.pending;
  return user && move && move.user.toLowerCase() === user.toLowerCase() ? move : null;
}

/**
 * While the wallet is being switched between networks to sign a transfer, the
 * Private side must not pull it back to Robinhood Chain (RobinhoodChainGuard).
 */
export async function whileSigning<T>(run: () => Promise<T>): Promise<T> {
  set({ signing: state.signing + 1 });
  try {
    return await run();
  } finally {
    set({ signing: state.signing - 1 });
  }
}

export function clearMoveNotice() {
  if (state.landed || state.failed) set({ landed: null, failed: null });
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const dropped = new Set<string>();
let tracking: { id: string; done: Promise<void> } | null = null;
const idOf = (move: PendingMove) => move.txHash ?? move.taskId ?? "";

export class MoveFailed extends Error {}

/** Saves a sent transfer and resolves once it has landed; rejects if it failed. */
export function trackMove(move: PendingMove): Promise<void> {
  if (tracking?.id === idOf(move)) return tracking.done;
  save(move);
  set({ landed: null, failed: null });
  const done = (async () => {
    // Most transfers land within seconds: look early, then less and less often.
    let delay = 1_000;
    for (;;) {
      await wait(delay);
      if (dropped.has(idOf(move))) throw new MoveFailed("The transaction reverted. Nothing was taken.");
      delay = Math.min(delay + 750, Date.now() - move.at > 15 * 60_000 ? 60_000 : 15_000);
      const { status, message } = await swapStatus(move, move).catch(() => ({
        status: "NOT_FOUND" as const,
        message: "",
      }));
      if (status === "DONE") {
        save(null);
        set({ landed: move });
        return;
      }
      if (status === "FAILED" || status === "INVALID") {
        save(null);
        const text = message || "The transfer failed. LI.FI returns the money to your wallet or Hyperliquid account.";
        set({ failed: text });
        throw new MoveFailed(text);
      }
      const age = Date.now() - move.at;
      if (age > GIVE_UP_MS || (status === "NOT_FOUND" && age > UNKNOWN_MS)) {
        save(null);
        const text = "Couldn't confirm your last transfer. Check both balances before you send another.";
        set({ failed: text });
        throw new MoveFailed(text);
      }
    }
  })().finally(() => {
    tracking = null;
  });
  tracking = { id: idOf(move), done };
  return done;
}

/** A transfer that failed on chain: forget it, so it doesn't block the next one. */
export function dropMove(move: PendingMove) {
  dropped.add(idOf(move));
  if (state.pending && idOf(state.pending) === idOf(move)) save(null);
}

/** Picks up a transfer left over from an earlier visit. */
export function resumeMove(user: string | undefined) {
  const move = pendingFor(user);
  if (move) void trackMove(move).catch(() => undefined);
}
