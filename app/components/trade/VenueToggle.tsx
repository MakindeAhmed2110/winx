import { SHOW_CURRENCY } from "../../lib/currency-display";
import { setVenue, useVenue, type Venue } from "../../lib/venue";

const TRIM = "[text-box:trim-both_cap_alphabetic]";

const OPTIONS: { id: Venue; label: string; hint: string }[] = [
  {
    id: "private",
    label: "Private",
    hint: "Winx pool, hidden trades. At 1x there is no size cap. Above 1x, margin is capped at $20 and leverage stops at 2x.",
  },
  {
    id: "hyperliquid",
    label: "Public",
    hint: "Public trades on Hyperliquid: its liquidity, any size, up to each market's max leverage. Trades are public.",
  },
];

/**
 * Private / Public switch. Public trades on Hyperliquid. Picks where orders go; the
 * choice is remembered and applies at once, without a reload (lib/venue).
 * `tabs` is the desktop panel's look (Figma 1684:163104): 32px underlined tabs.
 */
export function VenueToggle({ className = "", tabs = false }: { className?: string; tabs?: boolean }) {
  const venue = useVenue();
  return (
    <div
      role="radiogroup"
      aria-label="Trading venue"
      className={`flex shrink-0 ${tabs ? "h-8" : "h-[30px] gap-1 bg-white/[0.05] p-[3px]"} ${className}`}
    >
      {OPTIONS.map((o) => {
        const active = venue === o.id;
        return (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={active}
            title={o.hint}
            onClick={() => setVenue(o.id)}
            className={`relative flex flex-1 items-center justify-center gap-1.5 outline-none transition-colors duration-150 focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/35 motion-reduce:transition-none ${
              active
                ? "bg-white/10 text-white"
                : tabs
                  ? "text-white hover:bg-white/5"
                  : "text-white/50 hover:text-white/80"
            }`}
          >
            {tabs && active ? (
              <span
                aria-hidden
                className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 origin-center animate-[trade-tab-in_0.3s_ease] bg-white motion-reduce:animate-none"
              />
            ) : null}
            <span className={`font-display text-[11px] font-semibold uppercase tracking-[0.88px] ${TRIM}`}>
              {o.label}
            </span>
            {SHOW_CURRENCY ? (
              <span className={`text-[10px] opacity-60 ${TRIM}`}>{o.id === "private" ? "USDG" : "USDC"}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
