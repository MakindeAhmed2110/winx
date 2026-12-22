import { useCallback, useEffect, useMemo, useState } from "react";
import { formatUnits } from "viem";
import type { TradeSuccess } from "../components/trade/TradeSuccessModal";
import {
  DEMO_ADDRESS,
  demoAccount,
  demoActive,
  demoMark,
  ensureDemoSeeded,
  useDemoState,
} from "../lib/demo-account";
import { formatUsdw } from "../lib/format";
import type { LocalNote, LocalPosition } from "../lib/privacy/notes";

type Status = { kind: "idle" | "work" | "ok" | "err"; text: string };

/** The parts of the real desk the demo reads. */
type DeskInput = {
  market: { id: number; label: string };
  isLong: boolean;
  leverage: number;
  sizeUsd: string;
  orderType: string;
  markUsd: number | null;
  setBottomTab: (tab: "positions" | "balances" | "notes" | "orders" | "history" | "orderHistory") => void;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const price8 = (usd: number) => BigInt(Math.round(usd * 1e8)).toString();

/**
 * With `?demo=1` on the dev server, swaps the desk's account for the pretend
 * one in `lib/demo-account`: its address, balances, notes and positions, and
 * open / close / unshield actions that only change that account. Off, it
 * returns the real desk untouched.
 */
export function useDemoDesk<T extends DeskInput>(real: T): T {
  const on = demoActive();
  const demo = useDemoState();
  const [status, setStatus] = useState<Status>({ kind: "idle", text: "Ready." });
  const [success, setSuccess] = useState<TradeSuccess | null>(null);
  const { market, isLong, leverage, sizeUsd, orderType, markUsd, setBottomTab } = real;

  useEffect(() => {
    if (on) void ensureDemoSeeded();
  }, [on]);

  const live = useMemo(() => demo.notes.filter((n) => !n.spent && !n.pending), [demo.notes]);
  const shieldedBal = useMemo(() => live.reduce((sum, n) => sum + BigInt(n.amount), 0n), [live]);
  const usdwBal = BigInt(demo.usdw);

  const onOpen = useCallback(async () => {
    const margin = Number(sizeUsd);
    if (!Number.isFinite(margin) || margin <= 0) {
      setStatus({ kind: "err", text: "Enter a margin amount." });
      return;
    }
    // Nothing watches prices for the pretend account, so don't open it at once instead.
    if (orderType === "trigger") {
      setStatus({ kind: "err", text: "The demo account can't hold trigger orders." });
      return;
    }
    setStatus({ kind: "work", text: "Opening the demo position…" });
    try {
      const entry = (await demoMark(market.id)) ?? markUsd;
      if (!entry) throw new Error("No price for this market yet. Try again in a moment.");
      const pos = demoAccount.open({ marketId: market.id, isLong, leverage, margin, entry });
      setSuccess({
        kind: "open",
        txHash: "",
        marketId: pos.marketId,
        isLong: pos.isLong,
        leverage: pos.leverage,
        margin: pos.margin,
        size: pos.size,
        entryPrice: pos.entryPrice,
      });
      setStatus({
        kind: "ok",
        text: `Demo ${isLong ? "long" : "short"} ${market.label} @ ${leverage}x opened.`,
      });
      setBottomTab("positions");
    } catch (e) {
      setStatus({ kind: "err", text: e instanceof Error ? e.message : String(e) });
    }
  }, [sizeUsd, orderType, market, markUsd, isLong, leverage, setBottomTab]);

  const onClosePosition = useCallback(
    async (pos: LocalPosition, _opts?: { quiet?: boolean; trigger?: "tp" | "sl" }): Promise<boolean> => {
    setStatus({ kind: "work", text: "Closing the demo position…" });
    try {
      const exit = (await demoMark(pos.marketId)) ?? Number(pos.entryPrice) / 1e8;
      const { payout } = demoAccount.close(pos.commitment, exit);
      setSuccess({
        kind: "close",
        txHash: "",
        marketId: pos.marketId,
        isLong: pos.isLong,
        leverage: pos.leverage,
        margin: pos.margin,
        size: pos.size,
        entryPrice: pos.entryPrice,
        exitPrice: price8(exit),
        leftover: payout.toString(),
        protocolFee: "0",
      });
      setStatus({ kind: "ok", text: "Demo position closed. The payout is in your shielded balance." });
      return true;
    } catch (e) {
      setStatus({ kind: "err", text: e instanceof Error ? e.message : String(e) });
      return false;
    }
  },
    [],
  );

  const unshield = useCallback(async (only?: LocalNote) => {
    setStatus({ kind: "work", text: "Withdrawing shielded USDW…" });
    try {
      await sleep(900);
      const amount = demoAccount.unshield(only?.commitment);
      setSuccess({ kind: "unshield", txHash: "", amount: amount.toString() });
      setStatus({ kind: "ok", text: "Shielded USDW moved to your wallet." });
    } catch (e) {
      setStatus({ kind: "err", text: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  const dismissSuccess = useCallback(() => setSuccess(null), []);

  if (!on) return real;

  return {
    ...real,
    address: DEMO_ADDRESS,
    isConnected: true,
    canSign: true,
    needsNetworkSwitch: false,
    ensureNetwork: async () => true,
    status,
    success,
    dismissSuccess,
    notes: demo.notes,
    positions: demo.positions,
    live,
    ethDisplay: demo.eth,
    usdwBal,
    usdwDisplay: formatUsdw(formatUnits(usdwBal, 6)),
    shieldedBal,
    shieldedDisplay: formatUsdw(formatUnits(shieldedBal, 6)),
    onOpen,
    onClosePosition,
    onWithdraw: () => void unshield(),
    onWithdrawNote: (note: LocalNote) => void unshield(note),
    busy: status.kind === "work",
  } as T;
}
