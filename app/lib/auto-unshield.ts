import { useSyncExternalStore } from "react";
import type { NoteBit } from "./one-balance";

/**
 * The open desk's shielded money and how to unshield it, for windows that sit
 * outside the desk (Send). Null while no desk is signed in.
 */
export type AutoUnshield = {
  user: string;
  notes: NoteBit[];
  /** Unshields these notes to the wallet, pays back covered fees, and resolves once the rest is there. */
  run: (ids: string[], onStep: (text: string) => void) => Promise<void>;
};

let current: AutoUnshield | null = null;
const listeners = new Set<() => void>();

export function setAutoUnshield(next: AutoUnshield | null) {
  current = next;
  for (const listener of listeners) listener();
}

/** Clears it only if it is still this desk's: Perps and Portfolio each have one. */
export function clearAutoUnshield(mine: AutoUnshield) {
  if (current === mine) setAutoUnshield(null);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAutoUnshield(user: string | undefined): AutoUnshield | null {
  const value = useSyncExternalStore(subscribe, () => current, () => null);
  return value && user && value.user.toLowerCase() === user.toLowerCase() ? value : null;
}
