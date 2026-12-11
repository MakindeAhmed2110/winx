/** Which private trigger `price` (1e8) has crossed. Take profit wins if both are through. */
export function stopTrigger(
  isLong: boolean,
  price: bigint,
  takeProfit?: string,
  stopLoss?: string,
): "tp" | "sl" | null {
  if (price <= 0n) return null;
  const tp = takeProfit ? BigInt(takeProfit) : 0n;
  const sl = stopLoss ? BigInt(stopLoss) : 0n;
  const tpHit = tp > 0n && (isLong ? price >= tp : price <= tp);
  const slHit = sl > 0n && (isLong ? price <= sl : price >= sl);
  if (tpHit) return "tp";
  if (slHit) return "sl";
  return null;
}
