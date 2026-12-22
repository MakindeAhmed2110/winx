/**
 * Trigger orders: open a position at market once the mark price reaches a
 * chosen price. The price may sit on either side of the mark. Above it means
 * "wait until it rises to this", below it "wait until it falls to this"; that
 * is fixed when the order is placed.
 *
 * Public orders rest on Hyperliquid. Private ones rest in this browser.
 */
export type TriggerSide = "above" | "below";

/**
 * A triggered order fills at market, but never more than this much worse than
 * its trigger price: past it, the order is dropped instead of chasing.
 */
export const TRIGGER_SLIPPAGE = 0.03;

export const triggerNumber = (raw: string) => Number(raw.replace(/,/g, "").trim());

/** Which way the price has to move, or null without a usable price. */
export function triggerSide(trigger: number, mark: number | null | undefined): TriggerSide | null {
  if (!Number.isFinite(trigger) || trigger <= 0 || !mark || mark <= 0 || trigger === mark) return null;
  return trigger > mark ? "above" : "below";
}

/** Why this trigger price can't be used, or null. */
export function triggerProblem(raw: string, mark: number | null | undefined): string | null {
  const trigger = triggerNumber(raw);
  if (!raw.trim() || !Number.isFinite(trigger) || trigger <= 0) return "Enter a trigger price.";
  if (!mark || mark <= 0) return "No live price yet, so the order was not placed.";
  if (trigger === mark) return "The price is already at your trigger.";
  return null;
}

/** Whether `price` has reached the trigger. Works on any one scale. */
export function triggerReached<T extends number | bigint>(side: TriggerSide, trigger: T, price: T): boolean {
  return side === "above" ? price >= trigger : price <= trigger;
}

/** The worst price a triggered order may open at. */
export function triggerWorst(trigger: number, isLong: boolean): number {
  return trigger * (isLong ? 1 + TRIGGER_SLIPPAGE : 1 - TRIGGER_SLIPPAGE);
}

/** Whether `price` is too far past the trigger, on the losing side. */
export function triggerMissed(trigger: number, isLong: boolean, price: number): boolean {
  return isLong ? price > triggerWorst(trigger, true) : price < triggerWorst(trigger, false);
}

/**
 * Hyperliquid's name for it: "sl" (Stop Market) buys above the mark or sells
 * below it, "tp" (Take Market) buys below it or sells above it.
 */
export function hlTriggerKind(isLong: boolean, side: TriggerSide): "tp" | "sl" {
  return isLong === (side === "above") ? "sl" : "tp";
}

/** The other way round, for an order read back from Hyperliquid. */
export function hlTriggerSide(isLong: boolean, orderType: string): TriggerSide {
  return isLong === /stop/i.test(orderType) ? "above" : "below";
}

/** The line under the trigger price: what will happen, and what keeps it waiting. */
export function triggerNote({
  isLong,
  waitsFor,
  price,
  decimals,
  isPublic,
}: {
  isLong: boolean;
  waitsFor: TriggerSide | null;
  price: number;
  decimals: number;
  isPublic: boolean;
}): string {
  const side = isLong ? "long" : "short";
  const opens = waitsFor
    ? `Opens your ${side} at market when the mark ${waitsFor === "above" ? "rises" : "falls"} to $${price.toLocaleString("en-US", { maximumFractionDigits: decimals })}.`
    : `Opens your ${side} at market when the mark reaches this price.`;
  return `${opens} ${isPublic ? "Waits on Hyperliquid, also with this tab closed." : "Works only while Winx is open in this browser."}`;
}
