import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseUnits, type Address } from "viem";
import { useAccount, useSwitchChain } from "wagmi";
import { robinhoodBalances } from "../lib/coin-swap";
import { addresses, robinhoodTestnet, USDG } from "../lib/config";
import { demoActive } from "../lib/demo-account";
import {
  fetchHlCash,
  hlCash,
  knownHlCash,
  refreshHlAccount,
  useHlAccount,
  type HlCash,
} from "../lib/hyperliquid/account";
import { owedGuess, tabIsFull } from "../lib/fee-tab";
import { HL_TRADE_TESTNET } from "../lib/hyperliquid/client";
import { chainClient } from "../lib/hyperliquid/funding";
import { clearMoveNotice, pendingFor, resumeMove, useMoves } from "../lib/moves";
import {
  costTooHigh,
  maxMargin,
  placeWithOneBalance,
  maxMarginAll,
  planAll,
  planWithCover,
  unshieldFirst,
  privateNeed,
  sideName,
  totalUsd,
  type Money,
  type FullPlan,
  type Plan,
  type Side,
} from "../lib/one-balance";
import { useOperatingAddress, useTradingAddress } from "../lib/operating-wallet";
import type { LocalNote } from "../lib/privacy/notes";
import { findTradingNote, tradableNotes } from "../lib/privacy/tradable";
import { triggerNumber, triggerSide } from "../lib/trigger-order";
import { robinhoodChain, useVenue } from "../lib/venue";
import { quoteWinksFee } from "../lib/winks-fee";
import { moveErrorText, useCoinMover, withWallet } from "./useCoinMover";

type Status = { kind: "idle" | "work" | "ok" | "err"; text: string };

/** The parts of the desk this one reads. */
type DeskInput = {
  address?: `0x${string}`;
  market: { id: number };
  isLong: boolean;
  leverage: number;
  orderType: string;
  sizeUsd: string;
  limitPrice: string;
  triggerPrice: string;
  markUsd: number | null;
  takeProfitPrice: string;
  stopLossPrice: string;
  status: Status;
  busy: boolean;
  needsDeposit: boolean;
  needsNetworkSwitch: boolean;
  canSign: boolean;
  notes: LocalNote[];
  reservedNotes: Set<string>;
  privateSide: {
    usdgBal: bigint | undefined;
    shieldedBal: bigint;
    notes: LocalNote[];
    unshield: (ids: string[], onStep: (text: string) => void) => Promise<unknown>;
  };
  onOpen: () => Promise<unknown>;
  checkOrder: () => string | null;
  refetchUsdw: () => Promise<{ data: bigint | undefined }>;
};

/** Real money on both sides: Robinhood Chain mainnet USDG and mainnet Hyperliquid. */
const SUPPORTED =
  robinhoodTestnet.id === robinhoodChain.id &&
  addresses.usdw.toLowerCase() === USDG.toLowerCase() &&
  !HL_TRADE_TESTNET;

/** One balance is live: real money on both sides, and not the pretend account. */
export const ONE_BALANCE = SUPPORTED && !demoActive();

/** ETH a Private order sets aside for gas (see mainnetCallFees in useTradeDesk). */
const PRIVATE_ORDER_ETH = 0.00008;
const CASH_MS = 10_000;
/** A refused read is tried again after this, then twice as long each time. */
const CASH_RETRY_MS = 2_000;

const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const cents = (n: number) => (n < 1 ? `${Math.max(1, Math.ceil(n * 100))}¢` : usd(n));
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const LAST_KEY = "winx.lastBalance.v1";
function readLastTotal(user: string): number | null {
  try {
    const saved = JSON.parse(window.localStorage.getItem(LAST_KEY) ?? "null") as { user?: string; total?: number } | null;
    return saved?.user === user.toLowerCase() && Number.isFinite(saved.total) ? saved.total! : null;
  } catch {
    return null;
  }
}
function saveLastTotal(user: string, total: number) {
  try {
    window.localStorage.setItem(LAST_KEY, JSON.stringify({ user: user.toLowerCase(), total }));
  } catch {
    // Storage blocked: the next visit waits for both sides.
  }
}

/** Hyperliquid money while Private is on screen: a light read, shared by the pages. */
const cash = new Map<string, { at: number; value: Promise<HlCash> }>();
export function readCash(user: string, fresh = false) {
  const hit = cash.get(user);
  if (!fresh && hit && Date.now() - hit.at < CASH_MS - 1_000) return hit.value;
  // Another page may just have read the whole account: no need to ask again.
  const known = fresh ? null : knownHlCash(user, CASH_MS);
  if (known) return Promise.resolve(known);
  const value = fetchHlCash(user);
  const entry = { at: Date.now(), value };
  cash.set(user, entry);
  // A refused read isn't an answer: the next one asks again.
  value.catch(() => cash.get(user) === entry && cash.delete(user));
  return value;
}

function usePublicCash(user: string | undefined, publicOn: boolean): HlCash | null {
  const account = useHlAccount(publicOn ? user : undefined);
  const [light, setLight] = useState<{ user: string; cash: HlCash } | null>(null);
  const { landed } = useMoves();
  useEffect(() => {
    if (!user || publicOn) return;
    let cancelled = false;
    let timer = 0;
    let failed = 0;
    const load = async (fresh = false) => {
      try {
        const value = await readCash(user, fresh);
        failed = 0;
        if (!cancelled) setLight({ user, cash: value });
      } catch {
        failed += 1; // Keep the last answer.
      }
      if (cancelled) return;
      const wait = failed ? Math.min(CASH_RETRY_MS * 2 ** (failed - 1), 30_000) : CASH_MS;
      timer = window.setTimeout(() => void load(fresh && failed > 0), wait);
    };
    void load(Boolean(landed));
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [user, publicOn, landed]);
  if (publicOn) return hlCash(account);
  // Until this read answers, the last full read stands (e.g. coming from Public).
  return light && light.user === user ? light.cash : knownHlCash(user);
}

/** Both sides' money for the trading wallet, for the Send window. */
export function useWalletMoney() {
  const { address } = useAccount();
  const operating = useOperatingAddress();
  const user = (useTradingAddress() ?? operating ?? address) as Address | undefined;
  const publicCash = usePublicCash(user, false);
  const [held, setHeld] = useState<{ user: string; usdg: number | null } | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const load = () =>
      robinhoodBalances(user).then((b) => {
        if (!cancelled && b.USDG != null) setHeld({ user, usdg: b.USDG });
      });
    void load();
    const timer = window.setInterval(() => void load(), CASH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [user, turn]);
  const money: Money = useMemo(
    () => ({
      privateUsd: held && held.user === user ? held.usdg : null,
      publicUsd: publicCash?.available ?? null,
      shieldedUsd: 0,
      publicCross: publicCash?.cross ?? false,
      publicNew: publicCash?.value === 0,
    }),
    [held, user, publicCash?.available, publicCash?.cross, publicCash?.value],
  );
  const refresh = useCallback(() => setTurn((n) => n + 1), []);
  return { user, money, refresh };
}

export type OneBalance = {
  /** Off in the demo and on test networks: each side shows its own balance. */
  on: boolean;
  /** Both sides read at least once. */
  loaded: boolean;
  /** Everything unshielded, on both sides. */
  total: number;
  /** The total from the last visit, to show while both sides load. Never used for orders. */
  lastTotal: number | null;
  /** Largest margin for an order here, after moving what can move. */
  max: number;
  privateUsd: number | null;
  publicUsd: number | null;
  /** Shielded money. Counts in both modes: it is unshielded when an order needs that. Null when off. */
  shieldedUsd: number | null;
  publicCross: boolean;
  /** Winx pays this order's fee, because unshielded money can't. Paid back at unshield. */
  feeCovered: boolean;
  plan: Plan;
  /** "Moves $15.50 from Private first, about 8¢", or why there isn't enough. Shown above the button. */
  planText: string | null;
  /** A transfer still on its way, or one that failed. Arriving is not announced: the move stays in the background. */
  note: string | null;
};

const OFF: OneBalance = {
  on: false,
  loaded: false,
  total: 0,
  lastTotal: null,
  max: 0,
  privateUsd: null,
  publicUsd: null,
  shieldedUsd: 0,
  publicCross: false,
  feeCovered: false,
  plan: { kind: "none" },
  planText: null,
  note: null,
};

/**
 * Makes the Private and Public money one balance. Wraps whichever desk is on:
 * an order that is short on its own side first moves the missing part over.
 */
export function useOneBalance<T extends DeskInput>(desk: T): T & { money: OneBalance } {
  const publicOn = useVenue() === "hyperliquid";
  const side: Side = publicOn ? "public" : "private";
  const on = ONE_BALANCE;
  const trading = useTradingAddress();
  const user = on ? (desk.address ?? trading) : undefined;
  const publicCash = usePublicCash(user, publicOn);
  const move = useCoinMover();
  const moves = useMoves();
  const { switchChainAsync } = useSwitchChain();
  const [status, setStatus] = useState<Status | null>(null);

  const latest = useRef(desk);
  latest.current = desk;

  // A transfer from an earlier visit that hasn't landed yet.
  useEffect(() => resumeMove(user), [user]);
  // When one lands, both balances are out of date.
  useEffect(() => {
    if (!moves.landed) return;
    void latest.current.refetchUsdw();
    if (publicOn) void refreshHlAccount(user);
  }, [moves.landed, publicOn, user]);

  const { usdgBal, shieldedBal } = desk.privateSide;
  const money: Money = useMemo(
    () => ({
      privateUsd: usdgBal === undefined ? null : Number(usdgBal) / 1e6,
      publicUsd: publicCash?.available ?? null,
      shieldedUsd: Number(shieldedBal) / 1e6,
      publicCross: publicCash?.cross ?? false,
      publicNew: publicCash?.value === 0,
    }),
    [usdgBal, shieldedBal, publicCash?.available, publicCash?.cross, publicCash?.value],
  );

  const loaded = money.privateUsd != null && money.publicUsd != null;
  const total = totalUsd(money);
  const lastTotal = useMemo(() => (user ? readLastTotal(user) : null), [user]);
  useEffect(() => {
    if (user && loaded) saveLastTotal(user, total);
  }, [user, loaded, total]);

  const margin = Number(desk.sizeUsd) || 0;
  // Shielded money counts in both modes: Private spends it as it is, and
  // anything else unshields what it needs first.
  const { notes: heldNotes } = desk.privateSide;
  const shieldedNotes = useMemo(
    () => tradableNotes(heldNotes, desk.reservedNotes, user),
    [heldNotes, desk.reservedNotes, user],
  );
  const bits = useMemo(
    () => shieldedNotes.map((n) => ({ id: n.commitment as string, usd: Number(n.amount) / 1e6 })),
    [shieldedNotes],
  );
  const noteSum = useMemo(() => shieldedNotes.reduce((sum, n) => sum + Number(n.amount), 0) / 1e6, [shieldedNotes]);
  const noteMax = shieldedNotes.length ? Number(shieldedNotes[shieldedNotes.length - 1].amount) / 1e6 : 0;

  // The ones that cover this margin. This browser's list can be out of date, so
  // one only counts once the vault says it is there and unspent: otherwise the
  // order would skip the move and then find nothing to trade with.
  const want = useMemo(() => {
    try {
      return margin > 0 ? parseUnits(desk.sizeUsd, 6) : 0n;
    } catch {
      return 0n;
    }
  }, [margin, desk.sizeUsd]);
  const candidates = useMemo(
    () =>
      publicOn || want <= 0n
        ? []
        : tradableNotes(desk.notes, desk.reservedNotes, user, true).filter((n) => BigInt(n.amount) >= want),
    [publicOn, want, desk.notes, desk.reservedNotes, user],
  );
  const candidatesRef = useRef(candidates);
  candidatesRef.current = candidates;
  const candidateKey = candidates.map((n) => n.commitment).join();
  const [checked, setChecked] = useState<{ key: string; live: boolean } | null>(null);
  const checking = candidateKey !== "" && checked?.key !== candidateKey;
  const hasNote = candidateKey !== "" && !checking && Boolean(checked?.live);
  useEffect(() => {
    if (!candidateKey) return;
    let cancelled = false;
    findTradingNote(chainClient(robinhoodChain), candidatesRef.current, 0n)
      .then((found) => !cancelled && setChecked({ key: candidateKey, live: Boolean(found) }))
      .catch(() => undefined); // Asked again when the order is placed.
    return () => {
      cancelled = true;
    };
  }, [candidateKey]);

  // A Private order also pays the Winx fee from the wallet. If that can't pay
  // it, Winx covers it until the wallet unshields.
  const [fee, setFee] = useState(0);
  const [coverable, setCoverable] = useState(false);
  const wantsFee = on && !publicOn && margin > 0;
  useEffect(() => {
    if (!wantsFee) return;
    let cancelled = false;
    quoteWinksFee()
      .then((quote) => {
        if (cancelled) return;
        setFee(quote.usd);
        setCoverable(quote.covered && !tabIsFull(user));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [wantsFee, user]);

  const sideFee = publicOn ? 0 : fee;
  const { plan, covered, unshield } = useMemo<FullPlan>(
    () =>
      on && user
        ? planAll(
            money,
            side,
            { margin, leverage: desk.leverage, hasNote, fee: sideFee, noteMax, noteSum },
            coverable,
            bits,
            owedGuess(user),
          )
        : { plan: { kind: "none" }, covered: false, unshield: [] },
    [on, user, money, side, margin, desk.leverage, hasNote, sideFee, noteMax, noteSum, coverable, bits],
  );

  const orderKey = () => {
    const d = latest.current;
    return [d.address, d.market.id, d.isLong, d.leverage, d.orderType, d.sizeUsd, d.limitPrice, d.triggerPrice, d.takeProfitPrice, d.stopLossPrice].join("|");
  };
  const key = orderKey() + side;
  const working = status?.kind === "work";
  const getWorking = useRef(false);
  getWorking.current = working;
  // An old message goes away once the order is edited.
  useEffect(() => {
    setStatus((s) => (s?.kind === "work" ? s : null));
    if (!getWorking.current) clearMoveNotice();
  }, [key]);

  const sideRef = useRef(side);
  sideRef.current = side;

  const onOpen = useCallback(async () => {
    if (getWorking.current) return;
    setStatus(null);
    if (!on || !user) return latest.current.onOpen();
    // A trigger order waits for a rise or a fall. If the price passes it while
    // the money is made ready, placing it then would wait for the opposite.
    const waitsFor = () => {
      const d = latest.current;
      return d.orderType === "trigger" ? triggerSide(triggerNumber(d.triggerPrice), d.markUsd) : null;
    };
    const waited = waitsFor();
    const refused = () =>
      waitsFor() !== waited
        ? "The price passed your trigger while your money was moving, so the order was not placed."
        : latest.current.checkOrder();
    // Look again: the note may have been spent, or have arrived, since. The
    // Winx fee is priced again too, so the move brings enough for it.
    let noteNow = false;
    let feeNow = 0;
    let coverNow = false;
    if (side === "private" && margin > 0) {
      setStatus({ kind: "work", text: "Checking your balance…" });
      getWorking.current = true;
      try {
        [noteNow, [feeNow, coverNow]] = await Promise.all([
          findTradingNote(chainClient(robinhoodChain), candidatesRef.current, 0n).then(Boolean),
          quoteWinksFee().then(
            (quote): [number, boolean] => [quote.usd, quote.covered && !tabIsFull(user)],
            (): [number, boolean] => [fee, coverable],
          ),
        ]);
      } catch {
        setStatus({ kind: "err", text: "Robinhood Chain isn't answering. The order was not placed." });
        return;
      } finally {
        getWorking.current = false;
      }
      setChecked({ key: candidateKey, live: noteNow });
      setStatus(null);
    }
    const order = { margin, leverage: latest.current.leverage, hasNote: noteNow, fee: feeNow, noteMax, noteSum };
    const full = planAll(money, side, order, coverNow, bits, owedGuess(user));
    let { plan, covered: byWinx } = full;
    const step = (text: string) => setStatus({ kind: "work", text });
    if (full.unshield.length && !pendingFor(user)) {
      const ids = full.unshield.map((n) => n.id);
      getWorking.current = true;
      step("Unshielding your money…");
      try {
        Object.assign(order, { hasNote: false, noteMax: 0, noteSum: 0 });
        ({ plan, covered: byWinx } = await unshieldFirst({
          check: refused,
          snapshot: () => orderKey() + sideRef.current,
          preflight: async () => {
            const held = await robinhoodBalances(user as Address);
            if (held.ETH == null) throw new Error("Robinhood Chain isn't answering. The order was not placed.");
            if (held.ETH < PRIVATE_ORDER_ETH * (ids.length + 1)) throw new Error("The order was not placed.");
          },
          unshield: async () => void (await latest.current.privateSide.unshield(ids, step)),
          funds: async () => {
            const { data } = await latest.current.refetchUsdw();
            return data === undefined ? null : Number(data) / 1e6;
          },
          replan: (privateUsd) => planWithCover({ ...money, privateUsd }, side, order, coverNow),
        }));
      } catch (err) {
        getWorking.current = false;
        setStatus({ kind: "err", text: moveErrorText(err) });
        return;
      }
      if (plan.kind === "none" && side === "private") {
        // Let the desk see the money before it places the order.
        const held = order.margin + (byWinx ? 0 : feeNow);
        for (let i = 0; i < 40; i++) {
          const bal = latest.current.privateSide.usdgBal;
          if (bal !== undefined && Number(bal) / 1e6 + 1e-6 >= held) break;
          await pause(250);
        }
      }
      getWorking.current = false;
      setStatus(null);
    }
    if (byWinx) order.fee = 0;
    if (plan.kind === "none") {
      const late = waited ? refused() : null;
      if (late) {
        setStatus({ kind: "err", text: late });
        return;
      }
      return latest.current.onOpen();
    }
    if (plan.kind === "short") {
      setStatus({ kind: "err", text: plan.text });
      return;
    }
    if (pendingFor(user)) {
      setStatus({ kind: "err", text: "Your money is still on its way. The order was not placed." });
      return;
    }
    // What has to be on this side before the order goes out.
    const need = side === "private" ? privateNeed(order) : margin;
    const moving = plan;
    getWorking.current = true;
    let eth = 0;
    const result = await placeWithOneBalance({
      plan: moving,
      side,
      margin: need,
      snapshot: () => orderKey() + sideRef.current,
      check: refused,
      preflight: async () => {
        const held = await robinhoodBalances(user as Address);
        if (held.ETH == null) throw new Error("Robinhood Chain isn't answering. The order was not placed.");
        eth = held.ETH;
        if (side === "private" && eth < PRIVATE_ORDER_ETH) {
          throw new Error("The order was not placed.");
        }
      },
      move: async (gross) => {
        try {
          await move({
            from: moving.from === "private" ? "USDG" : "USDC",
            to: moving.from === "private" ? "USDC" : "USDG",
            raw: BigInt(Math.round(gross * 1e6)),
            user: user as Address,
            onStep: step,
            check: (quote) => {
              if (costTooHigh(moving.cost, gross - quote.receive)) {
                throw new Error(`Moving the money costs ${usd(gross - quote.receive)} right now, more than usual. Nothing was moved.`);
              }
              if (quote.kind === "tx" && Number(quote.nativeNeeded) / 1e18 > eth) {
                throw new Error("The order was not placed.");
              }
            },
          });
        } catch (err) {
          throw new Error(moveErrorText(err));
        }
      },
      funds: async () => {
        if (side === "private") {
          const { data } = await latest.current.refetchUsdw();
          return data === undefined ? null : Number(data) / 1e6;
        }
        return (await readCash(user, true)).available;
      },
      ready: async () => {
        if (side === "public") return void (await refreshHlAccount(user));
        await withWallet(() => switchChainAsync({ chainId: robinhoodChain.id }));
        for (let i = 0; i < 40; i++) {
          const d = latest.current;
          const bal = d.privateSide.usdgBal;
          if (d.canSign && !d.needsNetworkSwitch && bal !== undefined && Number(bal) / 1e6 + 1e-6 >= need) return;
          await pause(250);
        }
        throw new Error("Your wallet took too long to get ready. Your money is safe in your balance.");
      },
      place: async () => {
        setStatus(null);
        getWorking.current = false;
        await latest.current.onOpen();
      },
      step,
      pause,
    });
    getWorking.current = false;
    setStatus(result.error ? { kind: "err", text: result.error } : null);
    if (result.moved) clearMoveNotice();
    // orderKey reads the latest desk through a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, user, money, side, margin, fee, coverable, noteMax, noteSum, bits, candidateKey, move, switchChainAsync]);

  const note = (() => {
    if (!on || working) return null;
    const { pending, failed } = moves;
    if (pending && user && pending.user.toLowerCase() === user.toLowerCase()) {
      return pending.to === "ETH" || pending.from === "ETH"
        ? "Your swap is still on its way."
        : "Your money is still on its way.";
    }
    if (failed) return status?.kind === "err" ? null : failed;
    return null;
  })();

  // One order is paid from one shielded note, or from unshielded money. Using
  // everything means unshielding, so it isn't offered for a few cents more.
  const plainMax = Math.max(
    maxMargin(money, side, desk.leverage, sideFee),
    !publicOn && noteMax > 0 && planWithCover(money, side, { margin: noteMax, leverage: desk.leverage, hasNote: true, fee }, coverable).plan.kind !== "short"
      ? Math.floor(noteMax * 100 + 1e-6) / 100
      : 0,
  );
  const allMax = loaded ? maxMarginAll(money, side, desk.leverage, sideFee, bits, owedGuess(user)) : 0;

  const view: OneBalance = !on
    ? OFF
    : {
        on,
        loaded,
        total,
        max: allMax > plainMax * 1.05 ? allMax : plainMax,
        lastTotal,
        privateUsd: money.privateUsd,
        publicUsd: money.publicUsd,
        shieldedUsd: noteSum,
        publicCross: money.publicCross,
        feeCovered: covered && !checking,
        plan,
        planText:
          checking
            ? null
            : unshield.length
            ? `Unshields ${usd(unshield.reduce((sum, n) => sum + n.usd, 0))} of your shielded money for this order. The blockchain will show it.${
                plan.kind === "move" ? ` Costs about ${cents(plan.cost)}.` : ""
              }`
            : plan.kind === "move"
            ? `Moves ${usd(plan.gross)} from ${sideName(plan.from)} first, about ${cents(plan.cost)}`
            : plan.kind === "short" && money.privateUsd != null && money.publicUsd != null
              ? plan.text
              : null,
        note,
      };

  // With one balance, "nothing deposited" means nothing on either side. While
  // the other side is still being read, don't ask for money yet.
  const needsDeposit = on ? desk.needsDeposit && view.loaded && view.max <= 0 : desk.needsDeposit;
  return {
    ...desk,
    money: view,
    needsDeposit,
    status: status ?? desk.status,
    busy: desk.busy || working,
    onOpen,
  };
}
