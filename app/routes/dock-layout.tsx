import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";
import { useLocation } from "react-router";
import { MarketsPage } from "../components/markets/MarketsPage";
import { PortfolioPage } from "../components/portfolio/PortfolioPage";
import { TradePage } from "../components/trade/TradePage";
import {
  MobileDockContext,
  type MobileDockSlot,
  type TradeDockHandlers,
} from "../components/trade/MobileDockContext";
import { MobileTradeDock } from "../components/trade/MobileTradeDock";
import { ONBOARDING_POPUP, shouldShowOnboarding } from "../lib/onboarding";
import type { RevealPhase } from "../lib/page-ready";
import { TabActiveContext } from "../lib/tab-alive";

const Onboarding = lazy(() => import("../components/onboarding/Onboarding"));

type Tab = "perps" | "markets" | "portfolio";

/** The order background pages are loaded in. */
const TABS: readonly Tab[] = ["perps", "markets", "portfolio"];

/**
 * The layout renders each tab's page itself (the route modules only carry
 * the title and description), so it can load pages before you open them.
 */
const PAGES: Record<Tab, ComponentType> = {
  perps: TradePage,
  markets: MarketsPage,
  portfolio: PortfolioPage,
};

/**
 * Pathless layout around Perps, Markets and Portfolio. It renders the one phone
 * dock they share, so switching tabs keeps the same dock and its Long / Short
 * row can wipe open on Perps and shut on the other two.
 *
 * It also keeps each tab's page mounted once you've visited it, hidden while
 * another tab shows. Switching back is instant: live feeds, polls, the chart
 * and whatever you had open (tabs, scroll, the order ticket) carry on as they
 * were instead of reloading.
 *
 * After a refresh, the page you're on loads first. Once it has fully loaded
 * (Perps: its skeletons have lifted; Markets and Portfolio: the window load
 * event), the other two load in the background, one at a time while the
 * browser is idle, so they're ready before you tap them.
 */
export default function DockLayout() {
  const { pathname } = useLocation();
  const active: Tab = pathname.startsWith("/markets")
    ? "markets"
    : pathname.startsWith("/portfolio")
      ? "portfolio"
      : "perps";
  const perps = active === "perps";

  // New people meet the onboarding first: full screen on a phone, a pop-up over
  // the dashboard on wider screens. The pages load under it,
  // which also creates the wallet of a new email account.
  const [onboarding, setOnboarding] = useState(shouldShowOnboarding);
  const endOnboarding = useCallback(() => setOnboarding(false), []);

  // Every mounted tab's page, in mount order (so none ever remounts).
  const [mounted, setMounted] = useState<Tab[]>([active]);
  if (!mounted.includes(active)) setMounted([...mounted, active]);
  const [docLoaded, setDocLoaded] = useState(() => document.readyState === "complete");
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

  useEffect(() => {
    if (docLoaded) return;
    const done = () => setDocLoaded(true);
    window.addEventListener("load", done, { once: true });
    return () => window.removeEventListener("load", done);
  }, [docLoaded]);

  // Load the next page in the background once everything mounted so far has
  // loaded: the window itself, and Perps' feeds and chart if it's mounted.
  const settled = docLoaded && !(mounted.includes("perps") && sidesPhase === "loading");
  useEffect(() => {
    if (!settled) return;
    const next = TABS.find((tab) => !mounted.includes(tab));
    if (!next) return;
    const add = () => setMounted((list) => (list.includes(next) ? list : [...list, next]));
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(add, { timeout: 2000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(add, 300);
    return () => window.clearTimeout(id);
  }, [settled, mounted]);

  return (
    <MobileDockContext.Provider value={slot}>
      {onboarding ? (
        <Suspense
          fallback={
            <div
              style={{
                position: "fixed",
                inset: 0,
                zIndex: 900000,
                background: window.matchMedia(ONBOARDING_POPUP).matches ? "rgba(0, 0, 0, 0.6)" : "#010204",
              }}
            />
          }
        >
          <Onboarding onDone={endOnboarding} />
        </Suspense>
      ) : null}
      <div style={{ display: "contents" }} inert={onboarding}>
        {mounted.map((tab) => {
          const Page = PAGES[tab];
          return (
            <div
              key={tab}
              ref={(node) => {
                if (node) wrappers.current.set(tab, node);
                else wrappers.current.delete(tab);
              }}
              style={{ display: tab === active ? "contents" : "none" }}
            >
              <TabActiveContext.Provider value={tab === active}>
                <Page />
              </TabActiveContext.Provider>
            </div>
          );
        })}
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
      </div>
    </MobileDockContext.Provider>
  );
}
