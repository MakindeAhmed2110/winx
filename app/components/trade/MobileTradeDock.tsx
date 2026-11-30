import { useState, type AnimationEvent, type CSSProperties } from "react";
import { NavLink } from "react-router";
import { SideButton } from "./SideButton";
import type { RevealPhase } from "../../lib/page-ready";
import { DockSidesSkeleton, SkeletonCover, skelHost } from "./TradeSkeletons";

/** Layers that build the progressive blur under the bar (see .mobile-dock-blur). */
const BLUR_LAYERS = [0, 1, 2, 3, 4, 5] as const;

const TABS = [
  { id: "perps", to: "/trade", label: "Perps", icon: "/logo/mobile/nav-perps.svg" },
  { id: "markets", to: "/markets", label: "Markets", icon: "/logo/mobile/nav-markets.svg" },
  { id: "portfolio", to: "/portfolio", label: "Portfolio", icon: "/logo/mobile/nav-portfolio.svg" },
] as const;

type Props = {
  active: "perps" | "markets" | "portfolio";
  /** Perps: show the Long / Short row. It stays mounted so it can rise in again. */
  showSides: boolean;
  /** Perps still loading: the row shows shimmer placeholders and Long / Short stay hidden. */
  sidesPhase: RevealPhase;
  /** Figma "Order flow" steps 2–8: Perps' ticket replaces Long / Short. */
  flowOpen: boolean;
  /** The node Perps portals its ticket into. */
  flowHostRef: (node: HTMLElement | null) => void;
  onLong: () => void;
  onShort: () => void;
  onDismissFlow: () => void;
};

/**
 * Figma "Order flow" bar, pinned 20px in from the sides and 17px up from the
 * bottom. Rendered once by the dock layout (routes/dock-layout.tsx), so it
 * survives switching between Perps, Markets and Portfolio.
 */
export function MobileTradeDock({
  active,
  showSides,
  sidesPhase,
  flowOpen,
  flowHostRef,
  onLong,
  onShort,
  onDismissFlow,
}: Props) {
  // Leaving Perps, the Long / Short row plays its rise-in backwards (sinks
  // 8px as it fades) before the bar snaps to the tab bar. Only when the row
  // was showing: if the ticket was open, both just go.
  const rowShown = showSides && !flowOpen;
  const [wasShown, setWasShown] = useState(rowShown);
  const [leaving, setLeaving] = useState(false);
  if (rowShown !== wasShown) {
    setWasShown(rowShown);
    setLeaving(wasShown && !showSides && !flowOpen && !prefersReducedMotion());
  }
  const sides = showSides || leaving;

  const onRowAnimationEnd = (event: AnimationEvent) => {
    if (event.animationName === "flow-out") setLeaving(false);
  };

  return (
    <>
      {/* Figma blurs from the top of the bar down to the bottom of the screen,
          getting stronger towards the bottom (a progressive blur). CSS can't
          vary one blur, so each span blurs a bit more and covers its own band. */}
      <div className={`mobile-dock-blur lg:hidden ${sides ? "" : "is-compact"}`} aria-hidden>
        {BLUR_LAYERS.map((layer) => (
          <span key={layer} style={{ "--layer": layer } as CSSProperties} />
        ))}
      </div>
      {flowOpen ? (
        <button
          type="button"
          className="mobile-flow-dismiss lg:hidden"
          aria-label="Close order"
          tabIndex={-1}
          onClick={onDismissFlow}
        />
      ) : null}
      <div className={`mobile-dock lg:hidden ${flowOpen ? "is-flow" : sides ? "has-sides" : ""}`}>
        {/* Perps portals its order ticket in here. */}
        <div ref={flowHostRef} className="mobile-dock-flow" />

        {/* Long / Short: shown on Perps, where the row rises into place and,
            leaving, sinks out (.mobile-dock-reveal), like the ticket's
            content. Otherwise hidden and inert. */}
        {!flowOpen ? (
          <div
            className={`mobile-dock-reveal ${showSides ? "is-open" : leaving ? "is-leaving" : ""}`}
            inert={!showSides || sidesPhase === "loading"}
            onAnimationEnd={onRowAnimationEnd}
          >
            <div
              className={`mobile-dock-sides ${skelHost(sidesPhase)}`}
              aria-busy={sidesPhase === "loading"}
            >
              <SkeletonCover phase={sidesPhase}>
                <DockSidesSkeleton />
              </SkeletonCover>
              {/* The desktop side buttons, both shown selected: hover, press
                  and glow behave exactly as on desktop. */}
              <SideButton side="long" active onClick={onLong} className="mobile-dock-long">
                Long
              </SideButton>
              <SideButton side="short" active onClick={onShort} className="mobile-dock-short">
                Short
              </SideButton>
            </div>
          </div>
        ) : null}

        <nav className="mobile-dock-nav" aria-label="Trade">
          {TABS.map((tab) => (
            <NavLink
              key={tab.id}
              to={tab.to}
              className={() => `mobile-dock-tab ${active === tab.id ? "is-active" : ""}`}
            >
              {/* One box so a press scales the icon and label together. */}
              <div className="mobile-dock-tab-content">
                <img src={tab.icon} alt="" width={20} height={20} />
                <span>{tab.label}</span>
              </div>
            </NavLink>
          ))}
        </nav>
      </div>
    </>
  );
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
