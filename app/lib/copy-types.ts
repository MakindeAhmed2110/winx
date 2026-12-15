/** What /ops shows about the Hyperliquid copy dry run. No order is ever sent. */
export type CopyReport = {
  at: number;
  startedAt: number;
  store: "database" | "memory";
  error: string | null;
  copied: number;
  open: number;
  closed: number;
  refused: { reason: string; count: number }[];
  /** Private opens on chain that the app never reported, so no copy could be made. */
  unseen: number;
  spentToday: number;
  dailyLimit: number;
  /** What copied trades have won (+) or lost (-) so far, in USD. */
  traders: number;
  /** What the copy would have made on Hyperliquid, before fees. Null without a live price. */
  copy: number | null;
  fees: number;
  gas: number;
  markets: { label: string; traders: number; copy: number; price: number | null }[];
  orders: { at: number; label: string; usd: number; price: number; fee: number }[];
};

export const copyReadMessage = (ts: number) => `Winx ops: show the copy dry run\nTime: ${ts}`;
