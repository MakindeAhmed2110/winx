import { useSyncExternalStore } from "react";

/**
 * Whether the desktop Place order button is still playing its sequence
 * (Checking → success → bounce home). The trade page holds the "order
 * opened" popup until it ends, so the popup's backdrop doesn't cover it.
 */
let running = false;
const listeners = new Set<() => void>();

export function setOrderMotion(next: boolean) {
  if (next === running) return;
  running = next;
  for (const fn of listeners) fn();
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export function useOrderMotion() {
  return useSyncExternalStore(
    subscribe,
    () => running,
    () => false,
  );
}
