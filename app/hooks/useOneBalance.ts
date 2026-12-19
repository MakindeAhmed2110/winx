import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseUnits, type Address } from "viem";
import { useAccount, useSwitchChain } from "wagmi";
import { vaultAbi } from "../lib/abis";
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
import { HL_TRADE_TESTNET } from "../lib/hyperliquid/client";
import { chainClient } from "../lib/hyperliquid/funding";
import { clearMoveNotice, pendingFor, resumeMove, useMoves } from "../lib/moves";
import {
  costTooHigh,
  maxMargin,
  placeWithOneBalance,
  planOrder,
  privateNeed,
  sideName,
  totalUsd,
  type Money,
  type Plan,
  type Side,
} from "../lib/one-balance";
import { useOperatingAddress, useTradingAddress } from "../lib/operating-wallet";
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
  takeProfitPrice: string;
  stopLossPrice: string;
  status: Status;
  busy: boolean;
  needsDeposit: boolean;
  needsNetworkSwitch: boolean;
  canSign: boolean;
  notes: { amount: string; spent?: boolean; commitment: string; blinding?: string; owner?: string }[];
  reservedNotes: Set<string>;
  privateSide: { usdgBal: bigint | undefined; shieldedBal: bigint };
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

/** Whether the vault holds any of these notes. Throws when the network doesn't answer. */
async function anyLiveNote(commitments: `0x${string}`[]) {
  const answers = await Promise.all(
    commitments.map((commitment) =>
      chainClient(robinhoodChain).readContract({
        address: addresses.vault,
        abi: vaultAbi,
        functionName: "isLiveNote",
        args: [commitment],
      }),
    ),
  );
  return answers.some(Boolean);
}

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
  total: number;
  /** The total from the last visit, to show while both sides load. Never used for orders. */
  lastTotal: number | null;
  /** Largest margin for an order here, after moving what can move. */
  max: number;
  privateUsd: number | null;
  publicUsd: number | null;
  shieldedUsd: number;
  publicCross: boolean;
  plan: Plan;
  /** "Moves $15.50 from Private first, about 8¢", or why there isn't enough. Shown above the button. */
  planText: string | null;
  /** About a transfer that is on its way, or just landed. */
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
  const [placed, setPlaced] = useState<string | null>(null);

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
  // Shielded notes that could pay this margin. The list in this browser also has
  // notes of other wallets, and ones whose shield never went through, so a match
  // only counts once the vault says it is live: otherwise the order would skip
  // the move and then find nothing to trade with.
  const candidates = useMemo(() => {
    if (publicOn || !user || !(margin > 0)) return [];
    let want: string;
    try {
      want = parseUnits(desk.sizeUsd, 6).toString();
    } catch {
      return [];
    }
    const owner = BigInt(user).toString();
    return desk.notes
      .filter(
        (n) =>
          !n.spent &&
          n.amount === want &&
          n.blinding &&
          n.blinding !== "0" &&
          (!n.owner || n.owner === owner) &&
          !desk.reservedNotes.has(n.commitment.toLowerCase()),
      )
      .map((n) => n.commitment);
  }, [publicOn, user, margin, desk.sizeUsd, desk.notes, desk.reservedNotes]);
  const candidateKey = candidates.join();
  const [liveNote, setLiveNote] = useState("");
  const hasNote = candidateKey !== "" && liveNote === candidateKey;
  useEffect(() => {
    if (!candidateKey) return;
    let cancelled = false;
    anyLiveNote(candidateKey.split(",") as `0x${string}`[])
      .then((live) => !cancelled && setLiveNote(live ? candidateKey : ""))
      .catch(() => undefined); // Asked again when the order is placed.
    return () => {
      cancelled = true;
    };
  }, [candidateKey]);

  // A Private order also pays the Winx fee from the wallet.
  const [fee, setFee] = useState(0);
  const wantsFee = on && !publicOn && margin > 0;
  useEffect(() => {
    if (!wantsFee) return;
    let cancelled = false;
    quoteWinksFee()
      .then((quote) => !cancelled && setFee(quote.usd))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [wantsFee]);

  const plan: Plan = useMemo(
    () => (on && user ? planOrder(money, side, { margin, leverage: desk.leverage, hasNote, fee }) : { kind: "none" }),
    [on, user, money, side, margin, desk.leverage, hasNote, fee],
  );

  const orderKey = () => {
    const d = latest.current;
    return [d.address, d.market.id, d.isLong, d.leverage, d.orderType, d.sizeUsd, d.limitPrice, d.takeProfitPrice, d.stopLossPrice].join("|");
  };
  const key = orderKey() + side;
  const working = status?.kind === "work";
  const getWorking = useRef(false);
  getWorking.current = working;
  // An old message goes away once the order is edited.
  useEffect(() => {
    setStatus((s) => (s?.kind === "work" ? s : null));
    setPlaced(null);
    if (!getWorking.current) clearMoveNotice();
  }, [key]);

  const sideRef = useRef(side);
  sideRef.current = side;

  const onOpen = useCallback(async () => {
    if (getWorking.current) return;
    setStatus(null);
    setPlaced(null);
    if (!on || !user) return latest.current.onOpen();
    // Look again: the note may have been spent, or have arrived, since. The
    // Winx fee is priced again too, so the move brings enough for it.
    let noteNow = false;
    let feeNow = 0;
    if (side === "private" && margin > 0) {
      setStatus({ kind: "work", text: "Checking your balance…" });
      getWorking.current = true;
      try {
        [noteNow, feeNow] = await Promise.all([
          candidateKey ? anyLiveNote(candidateKey.split(",") as `0x${string}`[]) : false,
          quoteWinksFee().then(
            (quote) => quote.usd,
            () => fee,
          ),
        ]);
      } catch {
        setStatus({ kind: "err", text: "Robinhood Chain isn't answering. Try again in a moment." });
        return;
      } finally {
        getWorking.current = false;
      }
      setLiveNote(noteNow ? candidateKey : "");
      setStatus(null);
    }
    const order = { margin, leverage: latest.current.leverage, hasNote: noteNow, fee: feeNow };
    const plan = planOrder(money, side, order);
    if (plan.kind === "none") return latest.current.onOpen();
    if (plan.kind === "short") {
      setStatus({ kind: "err", text: plan.text });
      return;
    }
    if (pendingFor(user)) {
      setStatus({ kind: "err", text: "Money is already on its way. Wait for it to arrive, then place the order." });
      return;
    }
    // What has to be on this side before the order goes out.
    const need = side === "private" ? privateNeed(order) : margin;
    const step = (text: string) => setStatus({ kind: "work", text });
    getWorking.current = true;
    let eth = 0;
    const result = await placeWithOneBalance({
      plan,
      side,
      margin: need,
      snapshot: () => orderKey() + sideRef.current,
      check: () => latest.current.checkOrder(),
      preflight: async () => {
        const held = await robinhoodBalances(user as Address);
        if (held.ETH == null) throw new Error("Robinhood Chain isn't answering. Try again in a moment.");
        eth = held.ETH;
        if (side === "private" && eth < PRIVATE_ORDER_ETH) {
          throw new Error("The order was not placed.");
        }
      },
      move: async (gross) => {
        try {
          await move({
            from: plan.from === "private" ? "USDG" : "USDC",
            to: plan.from === "private" ? "USDC" : "USDG",
            raw: BigInt(Math.round(gross * 1e6)),
            user: user as Address,
            onStep: step,
            check: (quote) => {
              if (costTooHigh(plan.cost, gross - quote.receive)) {
                throw new Error(`Moving the money costs ${usd(gross - quote.receive)} right now, more than usual. Nothing was moved. Try again later.`);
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
        throw new Error("Your money is in Private, but the wallet isn't ready on Robinhood Chain. Press Place order again.");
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
    if (result.moved) {
      clearMoveNotice();
      setPlaced(`${usd(plan.gross)} was moved from ${sideName(plan.from)} to ${sideName(side)} for this order.`);
    }
    // orderKey reads the latest desk through a ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, user, money, side, margin, fee, candidateKey, move, switchChainAsync]);

  const note = (() => {
    if (!on || working) return null;
    const { pending, landed, failed } = moves;
    const where = (coin: string) => (coin === "USDC" ? "Public" : "Private");
    if (pending && user && pending.user.toLowerCase() === user.toLowerCase()) {
      return pending.to === "ETH" || pending.from === "ETH"
        ? "Your swap is still on its way."
        : `${usd(pending.amount)} is on its way from ${where(pending.from)} to ${where(pending.to)}.`;
    }
    if (placed) return placed;
    if (failed) return status?.kind === "err" ? null : failed;
    if (landed && landed.to !== "ETH") return `${usd(landed.receive)} arrived in ${where(landed.to)}.`;
    return null;
  })();

  const view: OneBalance = !on
    ? OFF
    : {
        on,
        loaded,
        total,
        max: maxMargin(money, side, desk.leverage, side === "private" ? fee : 0),
        lastTotal,
        privateUsd: money.privateUsd,
        publicUsd: money.publicUsd,
        shieldedUsd: money.shieldedUsd,
        publicCross: money.publicCross,
        plan,
        planText:
          plan.kind === "move"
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
