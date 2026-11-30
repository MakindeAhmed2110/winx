import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useOutlet } from "react-router";
import {
  MobileDockContext,
  type MobileDockSlot,
  type TradeDockHandlers,
} from "../components/trade/MobileDockContext";
import { MobileTradeDock } from "../components/trade/MobileTradeDock";
import type { RevealPhase } from "../lib/page-ready";
import { TabActiveContext } from "../lib/tab-alive";

type Tab = "perps" | "markets" | "portfolio";

/**
 * Pathless layout around Perps, Markets and Portfolio. It renders the one phone
 * dock they share, so switching tabs keeps the same dock and its Long / Short
 * row can wipe open on Perps and shut on the other two.
 *
 * It also keeps each tab's page mounted once you've visited it, hidden while
 * another tab shows. Switching back is instant: live feeds, polls, the chart
 * and whatever you had open (tabs, scroll, the order ticket) carry on as they
 * were instead of reloading.
 */
export default function DockLayout() {
  const { pathname } = useLocation();
  const active: Tab = pathname.startsWith("/markets")
    ? "markets"
    : pathname.startsWith("/portfolio")
      ? "portfolio"
      : "perps";
  const perps = active === "perps";

  // Every visited tab's page, in first-visit order (so none ever remounts).
  // The active one is refreshed from the router each render.
  const outlet = useOutlet();
  const pages = useRef(new Map<Tab, ReactNode>());
  pages.current.set(active, outlet);
  const wrappers = useRef(new Map<Tab, HTMLDivElement>());
  const shown = useRef(new Set<Tab>());

  const handlers = useRef<TradeDockHandlers | null>(null);
  const [flowOpen, setFlowOpen] = useState(false);
  const [flowHost, setFlowHost] = useState<HTMLElement | null>(null);
  const [sidesPhase, setSidesPhase] = useState<RevealPhase>("loading");
  const slot = useMemo<MobileDockSlot>(
    () => ({ flowHost, handlers, setFlowOpen, sidesPhase, setSidesPhase }),
    [flowHost, sidesPhase],
  );

  // Selected-tab underlines grow in (trade-tab-in) when you pick a tab. A new
  // page mounts with its tabs already selected, so skip straight to the end
  // of those, before the first paint, instead of playing them all at once.
  // Parts that arrive a moment later (the Markets card once its list loads)
  // are settled too, until your first tap or key press, or 2 seconds.
  useLayoutEffect(() => {
    const settle = () => {
      for (const animation of document.getAnimations()) {
        if (animation instanceof CSSAnimation && animation.animationName === "trade-tab-in") {
          animation.finish();
        }
      }
    };
    settle();
    // Mutation callbacks run before the next paint, so late tabs never show
    // the first frame of the grow.
    const observer = new MutationObserver(settle);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class"],
    });
    const stop = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      window.removeEventListener("pointerdown", stop, true);
      window.removeEventListener("keydown", stop, true);
    };
    const timer = window.setTimeout(stop, 2000);
    window.addEventListener("pointerdown", stop, true);
    window.addEventListener("keydown", stop, true);
    return stop;
  }, [pathname]);

  // A page coming back from display: none restarts its CSS animations (rows
  // fading in, trade flashes, underlines growing). It was already on screen,
  // so jump them to their end before the first paint. Endless ones (shimmer,
  // pulses) keep running.
  useLayoutEffect(() => {
    const wrapper = wrappers.current.get(active);
    if (!shown.current.has(active)) {
      shown.current.add(active);
      return;
    }
    if (!wrapper) return;
    for (const animation of document.getAnimations()) {
      const effect = animation.effect as KeyframeEffect | null;
      if (!effect?.target || !wrapper.contains(effect.target)) continue;
      if (effect.getTiming().iterations === Infinity) continue;
      animation.finish();
    }
  }, [active]);

  return (
    <MobileDockContext.Provider value={slot}>
      {[...pages.current].map(([tab, page]) => (
        <div
          key={tab}
          ref={(node) => {
            if (node) wrappers.current.set(tab, node);
            else wrappers.current.delete(tab);
          }}
          style={{ display: tab === active ? "contents" : "none" }}
        >
          <TabActiveContext.Provider value={tab === active}>{page}</TabActiveContext.Provider>
        </div>
      ))}
      <MobileTradeDock
        active={active}
        showSides={perps}
        sidesPhase={sidesPhase}
        flowOpen={perps && flowOpen}
        flowHostRef={setFlowHost}
        onLong={() => handlers.current?.onLong()}
        onShort={() => handlers.current?.onShort()}
        onDismissFlow={() => handlers.current?.onDismissFlow()}
      />
    </MobileDockContext.Provider>
  );
}
