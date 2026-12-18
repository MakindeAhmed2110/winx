/**
 * Testing one balance (2026-12-18): the trade page shows amounts without a
 * currency name, so Private (USDG) and Public (USDC) read as one money.
 * Set to true to bring "USDG" / "USDC" back next to the numbers.
 */
export const SHOW_CURRENCY = false;

/** "12.50" when names are hidden, "12.50 USDG" when shown. */
export function withCoin(amount: string, coin: string) {
  return SHOW_CURRENCY ? `${amount} ${coin}` : amount;
}
