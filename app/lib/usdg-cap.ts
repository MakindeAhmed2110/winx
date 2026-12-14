import { useEffect, useState } from "react";
import { hlCoinFor, loadHlAssets, type HlAsset } from "./hyperliquid/client";
import { getVenue, useVenue, type Venue } from "./venue";

/** USDG orders are limited while the house pool is small. */
export const USDG_MAX_MARGIN = 20;
export const USDG_MAX_LEVERAGE = 2;
/** The leverage scale while USDG is capped. The knob stops at USDG_MAX_LEVERAGE. */
export const USDG_SCALE = [1, 2, 4, 5, 10] as const;

/** Badge on the market list: the tradable cap, not the old testnet listing. */
export function listedLeverage(maxLeverage: number, venue: Venue = getVenue()) {
  if (venue !== "private" || maxLeverage <= 0) return maxLeverage;
  return Math.min(maxLeverage, USDG_MAX_LEVERAGE);
}

/**
 * The leverage badge for a market on the current venue, for a component
 * (re-renders when the venue toggle switches):
 * - Private: Winx's listing, capped while USDG is capped.
 * - Hyperliquid: Hyperliquid's own max for that coin (BTC 40x, not Winx's
 *   50x listing); 0 when Hyperliquid doesn't list the market, so no badge.
 *   Until Hyperliquid's list loads, Winx's listing is shown.
 */
export function useListedLeverage() {
  const venue = useVenue();
  const [hl, setHl] = useState<Map<string, HlAsset> | null>(null);
  useEffect(() => {
    if (venue !== "hyperliquid" || hl) return;
    let cancelled = false;
    loadHlAssets()
      .then((map) => !cancelled && setHl(map))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [venue, hl]);
  return (maxLeverage: number, market?: { pair: string; category?: string }) => {
    if (venue === "hyperliquid" && market && hl) {
      const coin = hlCoinFor(market);
      return (coin && hl.get(coin)?.maxLeverage) || 0;
    }
    return listedLeverage(maxLeverage, venue);
  };
}
