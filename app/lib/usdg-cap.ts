import { VENUE } from "./venue";

/** USDG orders are limited while the house pool is small. */
export const USDG_MAX_MARGIN = 20;
export const USDG_MAX_LEVERAGE = 2;
/** The leverage scale while USDG is capped. The knob stops at USDG_MAX_LEVERAGE. */
export const USDG_SCALE = [1, 2, 4, 5, 10] as const;

/** Badge on the market list: the tradable cap, not the old testnet listing. */
export function listedLeverage(maxLeverage: number) {
  if (VENUE !== "private" || maxLeverage <= 0) return maxLeverage;
  return Math.min(maxLeverage, USDG_MAX_LEVERAGE);
}
