import { keccak256 } from "viem";
import { coverFeeMessage, viewFeesMessage } from "./fee-tab-message";

/**
 * Winx pays a Private order's fee, and the wallet pays the total back when it
 * unshields. See server/fee-tab.ts for the limits.
 */
export class TabFullError extends Error {}

/** Wallets the server said are at their limit. They pay each fee themselves until they settle. */
const full = new Set<string>();
export const tabIsFull = (wallet: string | undefined) => Boolean(wallet && full.has(wallet.toLowerCase()));

type Sign = (message: string) => Promise<`0x${string}`>;
const deadline = () => String(Math.floor(Date.now() / 1000) + 10 * 60);

async function post<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/timed-tx", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as T & { ok?: boolean; error?: string; code?: string };
  if (json.code === "tab-full") throw new TabFullError(json.error);
  if (!res.ok || !json.ok) throw new Error(json.error || "Winx's server didn't answer. Try again.");
  return json;
}

/** Sends the order with its fee covered by Winx. Throws TabFullError when the fee has to be paid now. */
export async function sendCoveredOpen(args: {
  data: `0x${string}`;
  owner: `0x${string}`;
  fee: bigint;
  sign: Sign;
  /** Runs after signing, right before the order leaves. */
  beforeSend: () => void;
}): Promise<`0x${string}`> {
  const claim = {
    owner: args.owner,
    orderHash: keccak256(args.data),
    fee: args.fee.toString(),
    deadline: deadline(),
  };
  const signature = await args.sign(coverFeeMessage(claim));
  args.beforeSend();
  try {
    const json = await post<{ hash: `0x${string}` }>({
      kind: "covered-open",
      data: args.data,
      claim: { owner: claim.owner, fee: claim.fee, deadline: claim.deadline, signature },
    });
    return json.hash;
  } catch (error) {
    if (error instanceof TabFullError) full.add(args.owner.toLowerCase());
    throw error;
  }
}

/** The fees Winx has covered for this wallet and not been paid back, in USDG units. */
export async function loadOwedFees(owner: `0x${string}`, sign: Sign): Promise<bigint> {
  const claim = { owner, deadline: deadline() };
  const signature = await sign(viewFeesMessage(claim));
  const json = await post<{ owed: string }>({ kind: "fees-owed", claim: { ...claim, signature } });
  return BigInt(json.owed);
}

/** Pays covered fees back with a signed permit. */
export async function payOwedFees(fee: {
  owner: `0x${string}`;
  value: bigint;
  deadline: bigint;
  v: number;
  r: `0x${string}`;
  s: `0x${string}`;
}): Promise<void> {
  await post({
    kind: "pay-fees",
    fee: { ...fee, value: fee.value.toString(), deadline: fee.deadline.toString() },
  });
  full.delete(fee.owner.toLowerCase());
}
