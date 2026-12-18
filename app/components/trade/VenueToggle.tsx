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
 * Private / Public switch (not in Figma). Public trades on Hyperliquid. Picks where orders go; the
 * choice is remembered and applies at once, without a reload (lib/venue).
 */
export function VenueToggle({ className = "" }: { className?: string }) {
  const venue = useVenue();
  return (
    <div
      role="radiogroup"
      aria-label="Trading venue"
      className={`flex h-[30px] shrink-0 gap-1 bg-white/[0.05] p-[3px] ${className}`}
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
            className={`flex flex-1 items-center justify-center gap-1.5 outline-none transition-colors duration-150 focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/35 motion-reduce:transition-none ${
              active ? "bg-white/10 text-white" : "text-white/50 hover:text-white/80"
            }`}
          >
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
