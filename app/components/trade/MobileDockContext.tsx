import {
  createContext,
  useContext,
  useLayoutEffect,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import type { RevealPhase } from "../../lib/page-ready";

export type TradeDockHandlers = {
  onLong: () => void;
  onShort: () => void;
  /** Tapping outside the open ticket closes it. */
  onDismissFlow: () => void;
};

/**
 * The phone dock lives in the layout around Perps, Markets and Portfolio, so it
 * stays mounted when you switch tabs. Perps hands it the order ticket through
 * this slot.
 */
export type MobileDockSlot = {
  /** Where Perps portals its order ticket, inside the dock. */
  flowHost: HTMLElement | null;
  handlers: MutableRefObject<TradeDockHandlers | null>;
  setFlowOpen: Dispatch<SetStateAction<boolean>>;
  /** Perps' load phase: Long / Short wait until everything on it has loaded. */
  sidesPhase: RevealPhase;
  setSidesPhase: Dispatch<SetStateAction<RevealPhase>>;
};

export const MobileDockContext = createContext<MobileDockSlot | null>(null);

/**
 * Perps: give the shared dock the Long / Short / dismiss actions and say when
 * the ticket is open, and whether the page has finished loading. Returns the
 * node to portal the ticket into (null until the dock has mounted, or outside
 * the dock layout).
 */
export function useTradeDock(
  handlers: TradeDockHandlers,
  flowOpen: boolean,
  phase: RevealPhase,
): HTMLElement | null {
  const slot = useContext(MobileDockContext);

  // Keep the latest callbacks without re-rendering the layout.
  useLayoutEffect(() => {
    if (slot) slot.handlers.current = handlers;
  });

  useLayoutEffect(() => {
    if (!slot) return;
    return () => {
      slot.handlers.current = null;
    };
  }, [slot]);

  useLayoutEffect(() => {
    if (!slot) return;
    slot.setFlowOpen(flowOpen);
    return () => slot.setFlowOpen(false);
  }, [slot, flowOpen]);

  // Back to loading each time Perps unmounts, so the row waits for the next visit's load.
  useLayoutEffect(() => {
    if (!slot) return;
    slot.setSidesPhase(phase);
    return () => slot.setSidesPhase("loading");
  }, [slot, phase]);

  return slot?.flowHost ?? null;
}
