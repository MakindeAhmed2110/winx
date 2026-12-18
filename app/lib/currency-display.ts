/**
 * One balance: Private and Public are one money, written as USDW.
 * Set SHOW_CURRENCY to bring the venue name (USDG / USDC) back instead.
 */
export const SHOW_CURRENCY = false;

/** A one-currency number reads "12.50 USDW". Words, dashes, and blanks stay as they are. */
export function asUsdw(amount: string) {
  if (SHOW_CURRENCY) return amount;
  if (!amount || amount === "—" || amount === "…" || amount === "N/A") return amount;
  if (!/\d/.test(amount) || /\bUSDW\b/.test(amount)) return amount;
  return `${amount} USDW`;
}

/** "12.50 USDW" as one currency, or "12.50 USDG" when venue names are on. */
export function withCoin(amount: string, coin: string) {
  return SHOW_CURRENCY ? `${amount} ${coin}` : asUsdw(amount);
}
