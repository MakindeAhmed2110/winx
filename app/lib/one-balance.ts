/**
 * One balance: the money for Private (USDG in the wallet on Robinhood Chain)
 * and for Public (USDC on Hyperliquid) counts as one. When an order is short
 * on its own side, only the missing part is moved over first.
 *
 * Plain functions only, so the rules can be tested without a wallet.
 */
export type Side = "private" | "public";

export type Money = {
  /** USDG in the wallet, not shielded. Null until read. */
  privateUsd: number | null;
  /** USDC free on Hyperliquid. Null until read. */
  publicUsd: number | null;
  /** Shielded USDG. Never moved: taking it out is public, which undoes the privacy. */
  shieldedUsd: number;
  /** A cross-margin position leans on the Public money, so it stays put. */
  publicCross: boolean;
  /** Hyperliquid takes $1 from the first transfer into a new account. */
  publicNew: boolean;
};

/** Smallest transfers worth sending. Hyperliquid loses deposits under 5 USDC. */
const MIN_INTO_PUBLIC = 6.1;
const MIN_INTO_PRIVATE = 1;
const NEW_ACCOUNT_FEE = 1;
/**
 * Left in Public when Winx moves money out: Hyperliquid drops the trading
 * approval of an account with no funds, and the user would have to approve again.
 */
const KEEP_IN_PUBLIC = 0.1;

const other = (side: Side): Side => (side === "private" ? "public" : "private");
const balance = (money: Money, side: Side) => (side === "private" ? money.privateUsd : money.publicUsd);
const floorCents = (n: number) => Math.floor(n * 100 + 1e-6) / 100;
const ceilCents = (n: number) => Math.ceil(n * 100 - 1e-6) / 100;
export const sideName = (side: Side) => (side === "private" ? "Private" : "Public");
const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * What moving `amount` costs, rounded up a little. Fitted to LI.FI quotes
 * taken 2026-12-16 ($5 to $1,000 each way). The live quote is checked against
 * it before the wallet opens, so a wrong estimate stops the move.
 */
export function moveCost(from: Side, amount: number) {
  return from === "private" ? 0.03 + amount * 0.0028 : 0.025 + amount * 0.001;
}
/** A live quote this far over the estimate stops the move. */
export function costTooHigh(estimate: number, actual: number) {
  return actual > Math.max(estimate * 2, estimate + 0.1);
}

/** Cushion so a slightly worse fill still covers the order. */
const CUSHION = (amount: number) => 0.02 + amount * 0.005;
const netOf = (from: Side, gross: number) => gross - moveCost(from, gross) - CUSHION(gross);

function grossFor(from: Side, net: number) {
  const rate = (from === "private" ? 0.0028 : 0.001) + 0.005;
  const flat = (from === "private" ? 0.03 : 0.025) + 0.02;
  return ceilCents((net + flat) / (1 - rate));
}

/** The most that can leave a side right now. */
function movable(money: Money, from: Side) {
  const held = floorCents((balance(money, from) ?? 0) - (from === "public" ? KEEP_IN_PUBLIC : 0));
  if (from === "public" && money.publicCross) return 0;
  return held >= (from === "private" ? MIN_INTO_PUBLIC : MIN_INTO_PRIVATE) ? held : 0;
}

/** Hyperliquid needs a little over the margin: fees, and the price moving. */
const PUBLIC_EXTRA = (leverage: number) => 0.01 + 0.0006 * leverage;
const PUBLIC_FEE = (leverage: number) => 0.0005 * leverage;

/** Everything that counts as the user's balance, wherever it sits. */
export function totalUsd(money: Money) {
  return (money.privateUsd ?? 0) + (money.publicUsd ?? 0);
}

/**
 * What a Private order takes from the wallet. The Winx fee is paid after the
 * margin is shielded, so without it the order would stop halfway. A shielded
 * note covers the margin, not the fee.
 */
export function privateNeed(order: { margin: number; hasNote?: boolean; fee?: number }) {
  return (order.hasNote ? 0 : order.margin) + (order.fee ?? 0);
}

/** The largest margin an order on `side` can have, after moving what it can. */
export function maxMargin(money: Money, side: Side, leverage: number, orderFee = 0) {
  const gross = movable(money, other(side));
  const fee = side === "public" && money.publicNew ? NEW_ACCOUNT_FEE : 0;
  const all = (balance(money, side) ?? 0) + (gross ? Math.max(0, netOf(other(side), gross) - fee) : 0);
  return floorCents(Math.max(0, side === "public" ? all / (1 + PUBLIC_EXTRA(leverage)) : all - orderFee));
}

export type Plan =
  | { kind: "none" }
  | { kind: "move"; from: Side; gross: number; cost: number }
  | { kind: "short"; text: string };

/** What has to happen to the money before an order with this margin. */
export function planOrder(
  money: Money,
  side: Side,
  /**
   * Private only. `fee`: the Winx fee, in dollars. `hasNote`: one shielded note
   * covers the margin. `noteMax`: the largest one, `noteSum`: all of them.
   */
  order: { margin: number; leverage: number; hasNote?: boolean; fee?: number; noteMax?: number; noteSum?: number },
): Plan {
  const { margin, leverage } = order;
  const own = balance(money, side);
  const need = side === "private" ? privateNeed(order) : margin;
  if (!(margin > 0) || need <= 0) return { kind: "none" };
  if (own != null && own + 1e-6 >= need) return { kind: "none" };
  const from = other(side);
  const there = balance(money, from);
  if (own == null || there == null) return { kind: "short", text: "Loading your balance…" };

  const fee = side === "public" && money.publicNew ? NEW_ACCOUNT_FEE : 0;
  const want = side === "public" ? margin * (1 + PUBLIC_EXTRA(leverage)) : need;
  const least = side === "public" ? margin * (1 + PUBLIC_FEE(leverage)) : need;
  const most = movable(money, from);
  const gross = Math.min(Math.max(grossFor(from, want - own + fee), from === "private" ? MIN_INTO_PUBLIC : MIN_INTO_PRIVATE), most);
  if (most > 0 && own + netOf(from, gross) - fee + 1e-6 >= least) {
    return { kind: "move", from, gross, cost: moveCost(from, gross) + fee };
  }

  const noteMax = side === "private" ? floorCents(order.noteMax ?? 0) : 0;
  return { kind: "short", text: shortText(Math.max(maxMargin(money, side, leverage, order.fee), noteMax), own + there) };
}

/** Says what an order can use. Never asks for a step: what can be done for the user already is. */
function shortText(max: number, held: number) {
  if (max > 0) return `This order can use up to ${usd(max)}.`;
  return held > 0.01 ? "Your balance is too low for this order." : "Your balance is empty.";
}

/**
 * planOrder, with Winx covering the fee as a last resort: only when unshielded
 * money, on either side, can't pay it. `coverable`: Winx can cover one now.
 */
export function planWithCover(
  money: Money,
  side: Side,
  order: Parameters<typeof planOrder>[2],
  coverable: boolean,
): { plan: Plan; covered: boolean } {
  const plan = planOrder(money, side, order);
  // Don't cover a fee just because a balance hasn't loaded yet.
  const known = money.privateUsd != null && money.publicUsd != null;
  if (plan.kind !== "short" || side !== "private" || !coverable || !known || !order.fee) return { plan, covered: false };
  const without = planOrder(money, side, { ...order, fee: 0 });
  return without.kind === "short" ? { plan, covered: false } : { plan: without, covered: true };
}

/** A shielded note: its commitment and dollar amount. */
export type NoteBit = { id: string; usd: number };
const sumOf = (notes: NoteBit[]) => notes.reduce((sum, n) => sum + n.usd, 0);
/** The money once these notes are unshielded. Covered fees (`owed`) come out of them first. */
const unshielded = (money: Money, notes: NoteBit[], owed: number): Money => ({
  ...money,
  privateUsd: (money.privateUsd ?? 0) + Math.max(0, sumOf(notes) - owed),
});

export type FullPlan = { plan: Plan; covered: boolean; unshield: NoteBit[] };

/**
 * The whole plan. Unshielding is public, so it is the last resort: only when
 * nothing else can pay for the order, and then as little as will do.
 */
export function planAll(
  money: Money,
  side: Side,
  order: Parameters<typeof planOrder>[2],
  coverable: boolean,
  notes: NoteBit[],
  owed = 0,
): FullPlan {
  const first = planWithCover(money, side, order, coverable);
  const known = money.privateUsd != null && money.publicUsd != null;
  if (first.plan.kind !== "short" || !known || notes.length === 0) return { ...first, unshield: [] };
  const bare = { ...order, hasNote: false, noteMax: 0, noteSum: 0 };
  const tryWith = (set: NoteBit[]): FullPlan | null => {
    const then = planWithCover(unshielded(money, set, owed), side, bare, coverable);
    return then.plan.kind === "short" ? null : { ...then, unshield: set };
  };
  const small = [...notes].sort((a, b) => a.usd - b.usd);
  for (const note of small) {
    const one = tryWith([note]);
    if (one) return one;
  }
  const set: NoteBit[] = [];
  for (const note of small.reverse()) {
    set.push(note);
    const some = set.length > 1 ? tryWith([...set]) : null;
    if (some) return some;
  }
  const max = Math.max(maxMarginAll(money, side, order.leverage, order.fee, notes, owed), floorCents(order.noteMax ?? 0));
  const held = (money.privateUsd ?? 0) + (money.publicUsd ?? 0) + sumOf(notes);
  return { plan: { kind: "short", text: shortText(max, held) }, covered: false, unshield: [] };
}

/** maxMargin with everything shielded unshielded first. */
export function maxMarginAll(money: Money, side: Side, leverage: number, orderFee = 0, notes: NoteBit[] = [], owed = 0) {
  return maxMargin(notes.length ? unshielded(money, notes, owed) : money, side, leverage, orderFee);
}

/**
 * Unshields for an order, then plans the rest from what really arrived. Stops,
 * with the money safe in the wallet, if the order was changed in the meantime.
 */
export async function unshieldFirst(d: {
  check: () => string | null;
  snapshot: () => string;
  preflight: () => Promise<void>;
  unshield: () => Promise<void>;
  /** Unshielded money in the wallet, read fresh. */
  funds: () => Promise<number | null>;
  replan: (privateUsd: number) => { plan: Plan; covered: boolean };
}): Promise<{ plan: Plan; covered: boolean }> {
  const before = d.snapshot();
  const refused = d.check();
  if (refused) throw new Error(refused);
  await d.preflight();
  await d.unshield();
  const held = await d.funds();
  if (held == null) throw new Error("Robinhood Chain isn't answering. The order was not placed.");
  if (d.snapshot() !== before) throw new Error("You changed the order, so it was not placed.");
  const next = d.replan(held);
  if (next.plan.kind === "short") throw new Error(next.plan.text);
  return next;
}

export type PlaceDeps = {
  plan: Extract<Plan, { kind: "move" }>;
  side: Side;
  margin: number;
  /** The order's details in one string, to notice edits made while money moves. */
  snapshot: () => string;
  /** Why the order itself would be refused, if it would. */
  check: () => string | null;
  /** Anything else the order needs, e.g. ETH for gas. Throws to stop. */
  preflight: () => Promise<void>;
  move: (gross: number) => Promise<void>;
  /** The order side's balance, read fresh. */
  funds: () => Promise<number | null>;
  /** Wallet back on the order's network. */
  ready: () => Promise<void>;
  place: () => Promise<void>;
  step: (text: string) => void;
  pause: (ms: number) => Promise<void>;
};

/**
 * Moves the missing money, waits for it, then places the order. Everything
 * that could refuse the order is checked before any money moves, and the
 * order is not placed if the user changed it in the meantime.
 */
export async function placeWithOneBalance(d: PlaceDeps): Promise<{ moved: boolean; error?: string }> {
  const before = d.snapshot();
  let moved = false;
  try {
    const refused = d.check();
    if (refused) return { moved, error: refused };
    d.step(`Moving ${usd(d.plan.gross)} from ${sideName(d.plan.from)}…`);
    await d.preflight();
    await d.move(d.plan.gross);
    moved = true;
    d.step("Getting your order ready…");
    let ok = false;
    for (let i = 0; i < 52 && !ok; i++) {
      const now = await d.funds().catch(() => null);
      ok = now != null && now + 1e-6 >= d.margin;
      if (!ok) await d.pause(i < 10 ? 500 : 2_000);
    }
    if (!ok) return { moved, error: "Your money is taking longer than usual to arrive. The order was not placed." };
    await d.ready();
    if (d.snapshot() !== before) {
      return { moved, error: "You changed the order, so it was not placed." };
    }
    const late = d.check();
    if (late) return { moved, error: late };
    d.step("Placing your order…");
    await d.place();
    return { moved };
  } catch (err) {
    return { moved, error: err instanceof Error ? err.message : String(err) };
  }
}
