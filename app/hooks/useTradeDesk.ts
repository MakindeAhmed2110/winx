import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import {
  useAccount,
  usePublicClient,
  useReadContract,
  useSwitchChain,
  useWalletClient,
  useWriteContract,
} from "wagmi";
import {
  createPublicClient,
  createWalletClient,
  type WalletClient,
  custom,
  encodeFunctionData,
  http,
  formatEther,
  formatUnits,
  maxUint256,
  parseUnits,
  pad,
  type PublicClient,
} from "viem";
import { erc20Abi, engineAbi, oracleAbi, vaultAbi } from "../lib/abis";
import {
  addresses,
  explorerTx,
  feedForMarketId,
  marketById,
  markets,
  robinhoodTestnet,
  type MarketKey,
} from "../lib/config";
import { engineMarket, isEngineListed, useEngineMarkets } from "../lib/engine-markets";
import { demoActive } from "../lib/demo-account";
import { useCmcQuote } from "./useCmcQuote";
import { useSettlementMarks } from "./useSettlementMarks";
import { formatUsdw } from "../lib/format";
import { handoffPosition } from "../lib/keeper";
import {
  ackFired,
  claimPayouts,
  clearRemoteStop,
  heartbeatStops,
  peekFired,
  publishStop,
  remoteStopCommitments,
  remoteStopMatches,
  rememberDeclined,
  StopSignatureDenied,
  wasDeclined,
} from "../lib/stops";
import {
  TRIGGER_SLIPPAGE,
  triggerMissed,
  triggerNumber,
  triggerProblem,
  triggerReached,
  triggerSide,
} from "../lib/trigger-order";
import { getVenue, useVenue, type Venue } from "../lib/venue";
import {
  addLimitOrder,
  addNote,
  addPosition,
  availableLiveNotes,
  cancelLimitOrder,
  confirmNote,
  downloadNotesFile,
  downloadSingleNote,
  dropPendingNote,
  liveNotes,
  loadStore,
  markNoteSpent,
  removePosition,
  reservedNoteCommitments,
  restorePayoutBackups,
  updateLimitOrder,
  updatePositionTpSl,
  type LocalLimitOrder,
  type LocalNote,
  type LocalPosition,
} from "../lib/privacy/notes";
import { backupExternalFor, useTradingAddress } from "../lib/operating-wallet";
import { SHOW_CURRENCY, asUsdw, withCoin } from "../lib/currency-display";
import { USDG_MAX_LEVERAGE, USDG_MAX_MARGIN } from "../lib/usdg-cap";
import { BackupSignatureDenied, syncPrivateBackup, type BackupSyncResult } from "../lib/privacy/backup";
import { addressToOwner, createHasher, toHex32 } from "../lib/privacy/commitments";
import {
  absIndex,
  impactBpsFromSkew,
  loadProver,
  proveClose,
  proveOpen,
  proveShield,
  proveUnshield,
  warmCircuits,
} from "../lib/privacy/prove";
import { clearAutoUnshield, setAutoUnshield } from "../lib/auto-unshield";
import { findTradingNote, noteBits, tradableNotes } from "../lib/privacy/tradable";
import { appendLeafAfterInsert, resyncVaultLeaves } from "../lib/privacy/vaultSync";
import { requestKeeperMarkSync, requestServerMarkSync, settlementUpdatedAt, syncAggregatorMarks } from "../lib/syncMarks";
import { loadOwedFees, payOwedFees, sendCoveredOpen, tabIsFull, TabFullError } from "../lib/fee-tab";
import { loadWinksRelayer, sendRelayedOpen, sendTimedClose, sendWinksOpen } from "../lib/timed-tx";
import { loadWinksOffer, WINKS_PERMIT_DOMAIN, WINKS_PERMIT_TYPES, winksNonce } from "../lib/winks-fee";
import { useDemoDesk } from "./useDemoDesk";
import { useHyperliquidDesk } from "./useHyperliquidDesk";
import { useOneBalance } from "./useOneBalance";
import type { TradeSuccess } from "../components/trade/TradeSuccessModal";

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

/** Proof `closedAt` must equal the inclusion block's timestamp, exactly. */
const CLOSE_LEAD_S = 8n;
/** Seconds that must remain after the proof so the server can still hit that second. */
const CLOSE_SLACK_S = 4n;
const CLOSE_GAS = 1_600_000n;
/** A USDG approve uses ~50k gas; the cap is what the wallet reserves ETH for. */
const APPROVE_GAS = 100_000n;
const PROOF_GAS = 1_600_000n;
/** Blocks come every ~250 ms: don't wait longer than that to look for a receipt. */
const RECEIPT_POLL_MS = 250;
/** A limit price no market reaches: what a short trigger order stores (see LocalLimitOrder). */
const NEVER_HIT = (10n ** 30n).toString();

/**
 * Robinhood mainnet gas is ~0.02 gwei. Before signing, a wallet checks it
 * holds gas cap x maxFeePerGas, so a large fee cap makes a small balance look
 * short. Robinhood Chain runs on Arbitrum Nitro, which charges the base fee
 * only (no tip), so the tip is a token 0.001 gwei and the cap 2x base.
 * At 0.02 gwei base an order reserves ~0.00007 ETH (was ~0.00018).
 */
async function mainnetCallFees(publicClient: PublicClient | undefined) {
  if (robinhoodTestnet.id !== 4663 || !publicClient) return {};
  const block = await publicClient.getBlock();
  const base = block.baseFeePerGas ?? 20_000_000n;
  const maxPriorityFeePerGas = 1_000_000n;
  return {
    maxFeePerGas: base * 2n + maxPriorityFeePerGas,
    maxPriorityFeePerGas,
  };
}

/** Private desk trades inside the USDG cap. The proof still uses the engine max. */
function tradableLeverage(marketMax: number) {
  if (getVenue() !== "private" || marketMax <= 0) return marketMax;
  return Math.min(marketMax, USDG_MAX_LEVERAGE);
}

function orderLeverage(chosen: number, marketMax: number) {
  return BigInt(Math.min(chosen, tradableLeverage(marketMax)));
}

function assertUsdgCap(noteAmount: bigint, leverage: number) {
  if (getVenue() !== "private" || leverage <= 1) return;
  const cap = parseUnits(String(USDG_MAX_MARGIN), 6);
  if (noteAmount > cap) throw new Error(`Private orders are capped at $${USDG_MAX_MARGIN} above 1x.`);
}

function txError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (/insufficient funds|total cost \(gas/i.test(msg)) {
    return "The order was not placed.";
  }
  if (/exceeds the balance/i.test(msg)) {
    return "This wallet doesn't have enough USDW for this order.";
  }
  return msg;
}

type HeadSample = { ts: bigint; recv: number; rtt: number };

function freshHeadClient(): PublicClient {
  return createPublicClient({
    chain: robinhoodTestnet,
    transport: http(robinhoodTestnet.rpcUrls.default.http[0], {
      batch: false,
      timeout: 4_000,
    }),
    cacheTime: 0,
  }) as PublicClient;
}

/** Uncached head sampler. Wagmi's client caches `latest` for several seconds, which skips the close second. */
function startCloseClock() {
  const client = freshHeadClient();
  let stopped = false;
  let latest: HeadSample | null = null;
  let step: { chainTs: bigint; secondStartMs: number } | null = null;
  let prev: HeadSample | null = null;

  void (async () => {
    while (!stopped) {
      const sent = Date.now();
      try {
        const block = await client.getBlock({ blockTag: "latest" });
        if (stopped) return;
        const recv = Date.now();
        const sample: HeadSample = {
          ts: block.timestamp,
          recv,
          rtt: Math.max(1, recv - sent),
        };
        if (prev && sample.ts === prev.ts + 1n) {
          const oneWay = Math.min(prev.rtt, sample.rtt) / 2;
          step = { chainTs: sample.ts, secondStartMs: recv - oneWay };
        }
        prev = sample;
        latest = sample;
        await sleep(80);
      } catch {
        if (!stopped) await sleep(100);
      }
    }
  })();

  return {
    client,
    stop() {
      stopped = true;
    },
    latest() {
      return latest;
    },
    async head(): Promise<HeadSample> {
      const waitUntil = Date.now() + 4_000;
      while (Date.now() < waitUntil) {
        if (latest && Date.now() - latest.recv < 1_500) return latest;
        await sleep(40);
      }
      if (latest) return latest;
      throw new Error("Could not read the chain clock");
    },
    /** Local ms when `target` begins, from the last observed second boundary. */
    startOf(target: bigint): number | null {
      if (!step) return null;
      return step.secondStartMs + Number(target - step.chainTs) * 1000;
    },
  };
}

/** The smallest live shielded note that covers this margin, skipping notes reserved by open limit orders. */
async function findLiveMarginNote(
  publicClient: PublicClient,
  margin: bigint,
  address: string,
): Promise<LocalNote | null> {
  const store = loadStore();
  const notes = tradableNotes(store.notes, reservedNoteCommitments(store), address, true);
  const note = await findTradingNote(publicClient, notes, margin);
  if (!note) return null;
  confirmNote(note.commitment);
  return { ...note, pending: false };
}

/**
 * What a larger note leaves over comes back as a new shielded note. Its secret
 * exists only here, so it is saved before the order is sent: closing the page
 * mid-order must not lose it. It stays pending until the vault has it.
 */
function saveChangeNote(
  proved: { changeAmount: bigint; changeBlinding: bigint; changeNoteCommitment: `0x${string}` },
  address: `0x${string}`,
) {
  if (proved.changeAmount <= 0n) return;
  addNote({
    commitment: proved.changeNoteCommitment,
    amount: proved.changeAmount.toString(),
    blinding: proved.changeBlinding.toString(),
    owner: addressToOwner(address).toString(),
    leafIndex: 0,
    spent: false,
    pending: true,
    createdAt: Date.now(),
  });
}

/** Lets Winx's wallet take exactly `value` USDG, once. */
async function signFeePermit(
  wallet: WalletClient,
  publicClient: PublicClient,
  owner: `0x${string}`,
  spender: `0x${string}`,
  value: bigint,
) {
  const nonce = await winksNonce(publicClient, owner);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 30 * 60);
  const signature = await wallet.signTypedData({
    account: owner,
    domain: WINKS_PERMIT_DOMAIN,
    types: WINKS_PERMIT_TYPES,
    primaryType: "Permit",
    message: { owner, spender, value, nonce, deadline },
  });
  let v = Number.parseInt(signature.slice(130, 132), 16);
  if (v < 27) v += 27;
  return {
    owner,
    value,
    deadline,
    v,
    r: `0x${signature.slice(2, 66)}` as `0x${string}`,
    s: `0x${signature.slice(66, 130)}` as `0x${string}`,
  };
}

const userSaidNo = (error: unknown) =>
  /user rejected|denied|rejected the request/i.test(error instanceof Error ? error.message : String(error));

export type TradeStatus = { kind: "idle" | "work" | "ok" | "err"; text: string };
export type { MarketKey };

function feedId(feed: `0x${string}`): `0x${string}` {
  return pad(feed, { size: 32 });
}

function asBig(v: unknown, fallback = 0n): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isFinite(v)) return BigInt(Math.trunc(v));
  if (typeof v === "string" && v !== "") return BigInt(v);
  return fallback;
}

function oraclePrice(mark: unknown): bigint | null {
  if (mark == null) return null;
  if (Array.isArray(mark)) return asBig(mark[0]);
  if (typeof mark === "object" && mark && "price" in mark) {
    return asBig((mark as { price: bigint }).price);
  }
  return null;
}

const maxPriceAgeAbi = [
  {
    type: "function",
    name: "maxPriceAge",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
] as const;

/** Same window the engine uses. A published live mark stays valid through the signature. */
async function engineMaxPriceAge(client: PublicClient): Promise<bigint> {
  try {
    return await client.readContract({
      address: addresses.engine,
      abi: maxPriceAgeAbi,
      functionName: "maxPriceAge",
    });
  } catch {
    return robinhoodTestnet.id === 4663 ? 300n : 90n;
  }
}

const marketFeedAbi = [
  {
    type: "function",
    name: "marketFeed",
    stateMutability: "view",
    inputs: [{ name: "marketId", type: "uint32" }],
    outputs: [{ type: "bytes32" }],
  },
] as const;

/** Feed id the engine settles this market on. */
async function engineSettlementFeed(client: PublicClient, marketId: number): Promise<`0x${string}`> {
  try {
    return await client.readContract({
      address: addresses.engine,
      abi: marketFeedAbi,
      functionName: "marketFeed",
      args: [marketId],
    });
  } catch {
    return feedId(feedForMarketId(marketId));
  }
}

function feedAddress(id: `0x${string}`): `0x${string}` {
  return `0x${id.slice(-40)}` as `0x${string}`;
}

function priceIsFresh(now: bigint, updatedAt: bigint, maxAge: bigint) {
  if (updatedAt <= 0n) return false;
  const age = now - updatedAt;
  return age >= 0n && age <= maxAge;
}

/** The market's own leverage cap. Throws when the engine doesn't list it, before any proof is made. */
function engineMaxLeverage(row: unknown) {
  const r = row as Record<string, unknown> & unknown[];
  const max = BigInt(Number(r.maxLeverage ?? r[1] ?? 0));
  if (!(r.listed ?? r[3]) || max <= 0n) throw new Error("This market isn't open in Private yet.");
  return max;
}

function marketRisk(row: unknown) {
  const r = row as Record<string, unknown> & unknown[];
  return {
    borrowRate: asBig(r.borrowFactorPerSecond ?? r[5]),
    impactFactorBps: asBig(r.impactFactorBps ?? r[6]),
    longOi: asBig(r.longOi ?? r[9]),
    shortOi: asBig(r.shortOi ?? r[10]),
    fundingIndexLong: asBig(r.fundingIndexLong ?? r[11]),
  };
}

export function validateTpSl(args: {
  isLong: boolean;
  refPriceUsd: number | null | undefined;
  tpRaw: string;
  slRaw: string;
}): {
  takeProfitPrice?: string;
  stopLossPrice?: string;
  error?: string;
} {
  const tpClean = args.tpRaw.replace(/,/g, "").trim();
  const slClean = args.slRaw.replace(/,/g, "").trim();
  const ref = args.refPriceUsd;
  let takeProfitPrice: string | undefined;
  let stopLossPrice: string | undefined;

  if (tpClean) {
    const tpNum = Number(tpClean);
    if (!Number.isFinite(tpNum) || tpNum <= 0) {
      return { error: "Enter a valid take profit price." };
    }
    if (ref != null && ref > 0) {
      if (args.isLong && tpNum <= ref) {
        return { error: "Take profit for a Long must be above entry price." };
      }
      if (!args.isLong && tpNum >= ref) {
        return { error: "Take profit for a Short must be below entry price." };
      }
    }
    try {
      takeProfitPrice = parseUnits(tpClean, 8).toString();
    } catch {
      return { error: "Enter a valid take profit price." };
    }
  }

  if (slClean) {
    const slNum = Number(slClean);
    if (!Number.isFinite(slNum) || slNum <= 0) {
      return { error: "Enter a valid stop loss price." };
    }
    if (ref != null && ref > 0) {
      if (args.isLong && slNum >= ref) {
        return { error: "Stop loss for a Long must be below entry price." };
      }
      if (!args.isLong && slNum <= ref) {
        return { error: "Stop loss for a Short must be above entry price." };
      }
    }
    try {
      stopLossPrice = parseUnits(slClean, 8).toString();
    } catch {
      return { error: "Enter a valid stop loss price." };
    }
  }

  return { takeProfitPrice, stopLossPrice };
}

/** Order form starting values for each venue. The amount starts empty: people pick their own. */
const VENUE_START: Record<Venue, { leverage: number; sizeUsd: string }> = {
  private: { leverage: USDG_MAX_LEVERAGE, sizeUsd: "" },
  hyperliquid: { leverage: 40, sizeUsd: "" },
};

export function useTradeDesk() {
  const venue = useVenue();
  const { address: wagmiAddress, isConnected, chainId } = useAccount();
  const publicClient = usePublicClient({ chainId: robinhoodTestnet.id });
  const { data: walletClient } = useWalletClient({ chainId: robinhoodTestnet.id });
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();

  const [privyAddress, setPrivyAddress] = useState<`0x${string}` | undefined>();
  // Wagmi switches to the trading wallet before the order is sent.
  // Connected wallet, or the embedded wallet for an email login.
  const address = privyAddress ?? (isConnected ? wagmiAddress : undefined);
  // Header shows this wallet before wagmi adopts it. Balance reads use it;
  // signing still waits until `address` matches the active account.
  const tradingAddress = useTradingAddress();
  const balanceAccount = address ?? tradingAddress;

  const [searchParams, setSearchParams] = useSearchParams();
  const marketParam = searchParams.get("market");
  const [marketKey, setMarketKey] = useState<MarketKey>(
    marketParam != null && marketParam in markets ? (marketParam as MarketKey) : "btc",
  );
  const [isLong, setIsLong] = useState(true);
  const [leverage, setLeverage] = useState(() => VENUE_START[getVenue()].leverage);

  useEffect(() => {
    if (marketParam == null || !(marketParam in markets)) return;
    const key = marketParam as MarketKey;
    setMarketKey(key);
    const max = tradableLeverage(markets[key].maxLeverage);
    if (max > 0) setLeverage(max);
  }, [marketParam]);
  const [orderType, setOrderType] = useState<"market" | "limit" | "trigger">("market");
  const [sizeUsd, setSizeUsd] = useState(() => VENUE_START[getVenue()].sizeUsd);
  const [limitPrice, setLimitPrice] = useState("");
  const [triggerPrice, setTriggerPrice] = useState("");
  const [takeProfitPrice, setTakeProfitPrice] = useState("");
  const [stopLossPrice, setStopLossPrice] = useState("");
  const [status, setStatus] = useState<TradeStatus>({ kind: "idle", text: "Ready." });
  const [success, setSuccess] = useState<TradeSuccess | null>(null);
  const [notes, setNotes] = useState<LocalNote[]>([]);
  const [positions, setPositions] = useState<LocalPosition[]>([]);
  // Private upkeep (server stops, heartbeats, fired-stop payouts) keeps running
  // while the Hyperliquid side is on screen, as long as private positions are open.
  const privateUpkeep = venue === "private" || positions.length > 0;
  // A venue switch starts the order form on that venue's limits, with no
  // half-typed prices or old messages carried over.
  const venueSeen = useRef(venue);
  useEffect(() => {
    if (venueSeen.current === venue) return;
    venueSeen.current = venue;
    const start = VENUE_START[venue];
    setLeverage(Math.min(start.leverage, tradableLeverage(markets[marketKey].maxLeverage) || start.leverage));
    setSizeUsd(start.sizeUsd);
    setLimitPrice("");
    setTakeProfitPrice("");
    setStopLossPrice("");
    setStatus({ kind: "idle", text: "Ready." });
    setSuccess(null);
  }, [venue, marketKey]);
  const [limitOrders, setLimitOrders] = useState<LocalLimitOrder[]>([]);
  // Fetch the proof code once the page has settled, so a Private order doesn't
  // wait for it. Public-only visitors never download it.
  const wantsProver = privateUpkeep || limitOrders.length > 0;
  useEffect(() => {
    if (!wantsProver) return;
    // Then the proof files themselves, for opening and, with a position open,
    // for closing. They stay in the browser's cache for later visits.
    const timer = window.setTimeout(
      () =>
        void loadProver()
          .then(() => warmCircuits(positions.length > 0 ? ["close", "shield", "open"] : ["shield", "open"]))
          .catch(() => undefined),
      3_000,
    );
    return () => window.clearTimeout(timer);
  }, [wantsProver, positions.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const [ethDisplay, setEthDisplay] = useState("—");
  const [bottomTab, setBottomTab] = useState<
    "positions" | "balances" | "notes" | "orders" | "history" | "orderHistory"
  >("positions");
  const liveMarkByMarket = useSettlementMarks();
  const fillingOrdersRef = useRef<Set<string>>(new Set());
  const retryAfterRef = useRef<Map<string, number>>(new Map());
  const closingTpslRef = useRef<Set<string>>(new Set());
  const tpslRetryRef = useRef<Map<string, number>>(new Map());

  const onPrivyAddress = useCallback((a: `0x${string}` | undefined) => {
    setPrivyAddress(a);
  }, []);

  // Private trades what the engine lists, at the engine's leverage and feed.
  // Public and the demo account keep the catalog's market.
  useEngineMarkets(venue === "private");
  const listing = engineMarket(markets[marketKey].id);
  const offEngine = venue === "private" && !demoActive() && !isEngineListed(marketKey);
  const engineMax = venue === "private" && !demoActive() ? listing?.maxLeverage : undefined;
  const market = useMemo(() => {
    const base = markets[marketKey];
    return { ...base, tradable: base.tradable && !offEngine, maxLeverage: engineMax ?? base.maxLeverage };
  }, [marketKey, offEngine, engineMax]);

  const refreshLocal = useCallback(() => {
    const s = loadStore();
    setNotes([...s.notes]);
    setPositions([...s.positions]);
    setLimitOrders([...s.limitOrders]);
  }, []);

  useEffect(() => {
    // Recover any limit order left in "filling" if a previous tab closed mid-proof.
    const s = loadStore();
    for (const o of s.limitOrders) {
      if (o.status === "filling") updateLimitOrder(o.id, { status: "open" });
    }
    const restored = restorePayoutBackups();
    refreshLocal();
    if (restored > 0) {
      setStatus({
        kind: "ok",
        text: `Restored ${restored} payout note${restored > 1 ? "s" : ""} from local backup.`,
      });
      setBottomTab("notes");
    }
  }, [refreshLocal]);

  useEffect(() => {
    if (!address) return;
    for (const pos of loadStore().positions) {
      void handoffPosition({
        commitment: pos.commitment,
        marketId: pos.marketId,
        isLong: pos.isLong,
        leverage: pos.leverage,
        size: pos.size,
        entryPrice: pos.entryPrice,
        posBlinding: pos.posBlinding,
        openedAt: pos.openedAt,
        owner: addressToOwner(address).toString(),
        fundingIndexEntry: pos.fundingIndexEntry ?? "0",
        collateralId: 1,
      }).catch(() => {});
    }
  }, [address]);

  /** Drop ghost positions and confirm pending notes against the vault. */
  useEffect(() => {
    if (!publicClient) return;
    let cancelled = false;
    const hydrate = async () => {
      const local = loadStore();
      let removed = 0;
      for (const pos of local.positions) {
        try {
          const open = await publicClient.readContract({
            address: addresses.engine,
            abi: engineAbi,
            functionName: "positions",
            args: [pos.commitment],
          });
          if (!open) {
            removePosition(pos.commitment);
            void clearRemoteStop(pos.commitment);
            removed += 1;
          }
        } catch {
          // ignore transient RPC errors
        }
      }

      restorePayoutBackups();
      const notesNow = loadStore().notes;
      for (const note of notesNow) {
        if (note.spent) continue;
        try {
          const liveOnVault = await publicClient.readContract({
            address: addresses.vault,
            abi: vaultAbi,
            functionName: "isLiveNote",
            args: [note.commitment],
          });
          if (liveOnVault) {
            confirmNote(note.commitment);
            const owner = BigInt(note.owner || "0");
            const blinding = BigInt(note.blinding || "0");
            if (owner > 0n && blinding > 0n) {
              const h = await createHasher();
              const vaultNull = toHex32(
                h.noteNullifier(owner, blinding, BigInt(addresses.vault)),
              );
              const engineNull = toHex32(
                h.noteNullifier(owner, blinding, BigInt(addresses.engine)),
              );
              const [vaultSpent, engineSpent] = await Promise.all([
                publicClient.readContract({
                  address: addresses.vault,
                  abi: vaultAbi,
                  functionName: "isSpentNullifier",
                  args: [vaultNull],
                }),
                publicClient.readContract({
                  address: addresses.vault,
                  abi: vaultAbi,
                  functionName: "isSpentNullifier",
                  args: [engineNull],
                }),
              ]);
              if (vaultSpent || engineSpent) {
                markNoteSpent(note.commitment, vaultSpent ? "withdraw" : "trade");
              }
            }
          } else if (note.pending) {
            // Not inserted yet — leave pending (open/close in flight) or drop after close fail.
          }
        } catch {
          // ignore
        }
      }

      if (cancelled) return;
      // If a resting limit order's note was already spent externally, cancel the stale order.
      const storeAfter = loadStore();
      for (const order of storeAfter.limitOrders) {
        if (order.status !== "open") continue;
        const n = storeAfter.notes.find(
          (x) => x.commitment.toLowerCase() === order.noteCommitment.toLowerCase(),
        );
        if (!n || n.spent) {
          cancelLimitOrder(order.id);
        }
      }
      if (removed > 0) refreshLocal();
      else refreshLocal();
    };
    void hydrate();
    const id = window.setInterval(() => void hydrate(), 20_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [publicClient, refreshLocal]);

  // Available USDG is the wallet that signs the order, not some other wallet on the session.
  const [usdwBal, setUsdwBal] = useState<bigint | undefined>();
  const [usdwLoading, setUsdwLoading] = useState(false);
  /** Whose balance `usdwBal` is. */
  const usdwHolder = useRef<string | undefined>(undefined);
  const refetchUsdw = useCallback(async () => {
    const holder = balanceAccount;
    if (!holder) return { data: undefined as bigint | undefined };
    const client = createPublicClient({
      chain: robinhoodTestnet,
      transport: http(robinhoodTestnet.rpcUrls.default.http[0], { timeout: 8_000 }),
    });
    try {
      const value = await client.readContract({
        address: addresses.usdw,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [holder],
      });
      usdwHolder.current = holder;
      setUsdwBal(value);
      return { data: value };
    } catch {
      // One missed read doesn't blank the balance. Another wallet's is never kept.
      if (usdwHolder.current !== holder) setUsdwBal(undefined);
      return { data: undefined as bigint | undefined };
    }
  }, [balanceAccount]);

  useEffect(() => {
    if (!balanceAccount) {
      setUsdwBal(undefined);
      setUsdwLoading(false);
      return;
    }
    let cancelled = false;
    setUsdwLoading(true);
    const load = () => {
      void refetchUsdw()
        .catch(() => {
          if (!cancelled) setUsdwBal(undefined);
        })
        .finally(() => {
          if (!cancelled) setUsdwLoading(false);
        });
    };
    load();
    const id = window.setInterval(load, 8_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [balanceAccount, refetchUsdw]);

  const { data: mark } = useReadContract({
    address: addresses.oracle,
    abi: oracleAbi,
    functionName: "getPrice",
    args: [listing?.feedId ?? feedId(market.feed)],
    query: { refetchInterval: 12_000, enabled: market.tradable },
  });

  const cmc = useCmcQuote(markets[marketKey].cmcId);
  const markPrice = oraclePrice(mark) ?? undefined;
  const chainUsd = markPrice != null ? Number(markPrice) / 1e8 : null;
  const markUsd = market.tradable ? chainUsd : cmc.price;

  useEffect(() => {
    if (!address || !publicClient) {
      setEthDisplay("—");
      return;
    }
    setEthDisplay("…");
    let cancelled = false;
    publicClient.getBalance({ address }).then((b) => {
      if (!cancelled) setEthDisplay(Number(formatEther(b)).toFixed(6));
    }).catch(() => {
      if (!cancelled) setEthDisplay("—");
    });
    const id = window.setInterval(() => {
      publicClient.getBalance({ address }).then((b) => {
        if (!cancelled) setEthDisplay(Number(formatEther(b)).toFixed(6));
      }).catch(() => {});
    }, 12_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [address, publicClient, status.kind]);

  const ownerId = address ? addressToOwner(address).toString() : "";
  const sameOwner = (owner: string | undefined) => !ownerId || !owner || owner === ownerId;
  // Notes stay visible so a shielded balance on the embedded wallet can be unshielded
  // into the wallet that now trades. Positions stay with the wallet that opened them.
  const visiblePositions = useMemo(() => {
    const byNote = new Map(notes.map((note) => [note.commitment.toLowerCase(), note.owner]));
    return positions.filter((position) => sameOwner(byNote.get(position.noteCommitment.toLowerCase())));
  }, [positions, notes, ownerId]);
  const live = useMemo(() => liveNotes(), [notes]);
  const reservedNotes = useMemo(() => reservedNoteCommitments(), [limitOrders]);
  const openLimitOrders = useMemo(
    () => limitOrders.filter((o) => o.status === "open" || o.status === "filling"),
    [limitOrders],
  );

  const shieldedBal = useMemo(
    () => live.reduce((sum, n) => sum + BigInt(n.amount), 0n),
    [live],
  );
  const shieldedDisplay =
    live.length > 0 ? formatUsdw(formatUnits(shieldedBal, 6)) : balanceAccount ? "0.00" : "—";

  const onRobinhood = chainId === robinhoodTestnet.id;
  /** Only when wagmi reports a different chain — not merely “Privy has an address”. */
  const needsNetworkSwitch = Boolean(address && chainId != null && !onRobinhood);

  const ensureNetwork = useCallback(async (): Promise<boolean> => {
    if (chainId === robinhoodTestnet.id) return true;
    try {
      setStatus({ kind: "work", text: `Switching wallet to ${robinhoodTestnet.name}…` });
      await switchChainAsync({ chainId: robinhoodTestnet.id });
      return true;
    } catch {
      setStatus({
        kind: "err",
        text: "Your wallet stayed on another network. Nothing was sent.",
      });
      return false;
    }
  }, [chainId, switchChainAsync]);

  const ensureSigner = useCallback(async (): Promise<boolean> => {
    if (!address) {
      setStatus({
        kind: "err",
        text: isConnected
          ? "Your wallet is still connecting."
          : "Connect a wallet first.",
      });
      return false;
    }
    if (!publicClient) {
      setStatus({ kind: "err", text: "Robinhood Chain isn't answering." });
      return false;
    }
    if (!(await ensureNetwork())) return false;
    return true;
  }, [address, publicClient, ensureNetwork, walletClient, isConnected]);

  const signBackup = useCallback(
    (message: string) => {
      const signer = walletClient?.account?.address;
      if (!walletClient || !address || !signer || signer.toLowerCase() !== address.toLowerCase()) {
        return Promise.reject(new BackupSignatureDenied());
      }
      return walletClient.signMessage({ account: address, message });
    },
    [walletClient, address],
  );

  const signStop = useCallback(
    (message: string) => {
      const signer = walletClient?.account?.address;
      if (!walletClient || !address || !signer || signer.toLowerCase() !== address.toLowerCase()) {
        return Promise.reject(new StopSignatureDenied());
      }
      return walletClient.signMessage({ account: address, message });
    },
    [walletClient, address],
  );

  const armingRef = useRef(new Set<string>());
  const armRemoteStop = useCallback(
    async (pos: LocalPosition): Promise<"armed" | "local" | "skipped"> => {
      if (!address) return "skipped";
      const key = pos.commitment.toLowerCase();
      const tp = pos.takeProfitPrice || "";
      const sl = pos.stopLossPrice || "";
      if (!tp && !sl) return "skipped";
      if (!pos.posBlinding || pos.posBlinding === "0") return "skipped";
      const sigKey = `${key}|${tp}|${sl}`;
      if (remoteStopMatches(key, tp, sl)) return "armed";
      if (wasDeclined(sigKey) || armingRef.current.has(key)) return "local";
      armingRef.current.add(key);
      try {
        await publishStop(address, signStop, pos);
        return "armed";
      } catch (err) {
        if (err instanceof StopSignatureDenied) rememberDeclined(sigKey);
        return "local";
      } finally {
        armingRef.current.delete(key);
      }
    },
    [address, signStop],
  );

  const pushBackup = useCallback(async (): Promise<BackupSyncResult | null> => {
    const signer = walletClient?.account?.address;
    if (!address || !walletClient || !publicClient || !signer || signer.toLowerCase() !== address.toLowerCase()) {
      return null;
    }
    try {
      const result = await syncPrivateBackup({
        address,
        publicClient,
        signMessage: signBackup,
        externalAddress: backupExternalFor(address),
      });
      if (result.restored) refreshLocal();
      return result;
    } catch (err) {
      if (!(err instanceof BackupSignatureDenied)) {
        console.warn("backup sync failed");
      }
      return null;
    }
  }, [address, walletClient, publicClient, signBackup, refreshLocal]);

  const backupNote = (result: BackupSyncResult | null) =>
    result ? "" : " Backup did not sync — stay on this browser.";

  const autoBackup = useRef<string | null>(null);
  useEffect(() => {
    const signer = walletClient?.account?.address;
    if (!address || !walletClient || !publicClient || !signer || signer.toLowerCase() !== address.toLowerCase()) {
      return;
    }
    const id = address.toLowerCase();
    if (autoBackup.current === id) return;
    autoBackup.current = id;
    let cancelled = false;
    void pushBackup().then((result) => {
      if (cancelled || !result?.restored) return;
      setStatus((prev) =>
        prev.text === "Ready." || prev.kind === "idle"
          ? { kind: "ok", text: "Restored notes and positions from your backup." }
          : prev,
      );
    });
    return () => {
      cancelled = true;
    };
  }, [address, walletClient, publicClient, pushBackup]);

  // Hand each private stop to the server once, so it can still close after this tab is gone.
  useEffect(() => {
    if (!privateUpkeep || !address || !walletClient) return;
    for (const pos of positions) void armRemoteStop(pos);
  }, [privateUpkeep, address, walletClient, positions, armRemoteStop]);

  useEffect(() => {
    const live = new Set(
      loadStore().positions.filter((p) => p.takeProfitPrice || p.stopLossPrice).map((p) => p.commitment.toLowerCase()),
    );
    for (const commitment of remoteStopCommitments()) {
      if (!live.has(commitment)) void clearRemoteStop(commitment);
    }
  }, [positions]);

  useEffect(() => {
    if (!privateUpkeep || !address) return;
    void heartbeatStops();
    const id = window.setInterval(() => void heartbeatStops(), 8_000);
    return () => window.clearInterval(id);
  }, [privateUpkeep, address]);

  useEffect(() => {
    if (!privateUpkeep || !address || !publicClient || !walletClient) return;
    let cancelled = false;
    void (async () => {
      let fired: Awaited<ReturnType<typeof peekFired>> = [];
      try {
        fired = await peekFired(address);
      } catch {
        return;
      }
      if (cancelled || fired.length === 0) return;
      const withPayout = fired.filter((row) => row.hasPayout);
      const notices = fired.filter((row) => !row.hasPayout);
      if (notices.length) {
        for (const row of notices) removePosition(row.commitment);
        refreshLocal();
        await ackFired(address, notices.map((row) => row.commitment));
        if (!cancelled && withPayout.length === 0) {
          setStatus({
            kind: "ok",
            text: "A stop fired while this tab was closed. The position is closed.",
          });
        }
      }
      if (!withPayout.length || cancelled) return;
      try {
        const claimed = await claimPayouts(
          address,
          signStop,
          withPayout.map((row) => row.commitment),
        );
        if (cancelled) return;
        for (const row of claimed.payouts) {
          addNote(row.note);
          try {
            await appendLeafAfterInsert(publicClient, row.note.commitment);
          } catch (syncErr) {
            console.warn("append payout leaf failed", syncErr);
          }
          removePosition(row.positionCommitment);
        }
        await ackFired(
          address,
          claimed.payouts.map((row) => row.positionCommitment),
          { ts: claimed.ts, signature: claimed.signature },
        );
        refreshLocal();
        void pushBackup();
        setStatus({
          kind: "ok",
          text: "A stop fired while this tab was closed. The payout is in Notes.",
        });
        setBottomTab("notes");
      } catch (err) {
        if (!(err instanceof StopSignatureDenied)) console.warn("stop claim failed", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [privateUpkeep, address, publicClient, walletClient, signStop, refreshLocal, pushBackup]);

  const walletClientRef = useRef(walletClient);
  walletClientRef.current = walletClient;
  /**
   * The permit that pays back the fees Winx covered, signed before anything is
   * unshielded. If Winx's server doesn't answer, the unshield goes on without
   * it: people must always be able to get their money out.
   */
  const signOwedFees = useCallback(
    async (unshielding: bigint, say: (text: string) => void) => {
      if (!address || !publicClient) return null;
      // Coming from Public mode, the wallet may still be switching networks.
      for (let i = 0; i < 40 && !walletClientRef.current; i++) await new Promise((r) => setTimeout(r, 100));
      const wallet = walletClientRef.current;
      if (!wallet) return null;
      try {
        const relayer = await loadWinksRelayer();
        if (!relayer) return null;
        say("Checking your Winx fees…");
        const owed = await loadOwedFees(address, (message) => wallet.signMessage({ account: address, message }));
        const value = owed < unshielding ? owed : unshielding;
        if (value <= 0n) return null;
        say(`Paying back $${(Number(value) / 1e6).toFixed(2)} in Winx fees…`);
        return await signFeePermit(wallet, publicClient, address, relayer, value);
      } catch (error) {
        if (userSaidNo(error)) throw new Error("Cancelled in the wallet. Nothing was unshielded.");
        console.warn("[winx] fees not collected", error);
        return null;
      }
    },
    [address, publicClient],
  );

  /**
   * Unshields one note, or all of them. `auto` is an order or a send that needs
   * the money: it names the notes, hears each step, gets errors thrown, and is
   * resolved once covered fees are paid and the rest is in the wallet.
   */
  const onWithdraw = useCallback(async (only?: LocalNote, auto?: { ids: string[]; onStep: (text: string) => void }) => {
    const say = (text: string) => (auto ? auto.onStep(text) : setStatus({ kind: "work", text }));
    if (!(await ensureSigner())) {
      if (auto) throw new Error("Your wallet isn't ready. Nothing was unshielded.");
      return;
    }
    const reserved = reservedNoteCommitments();
    if (only && reserved.has(only.commitment.toLowerCase())) {
      setStatus({
        kind: "err",
        text: "This money is held by an open limit order.",
      });
      return;
    }
    const wanted = auto && new Set(auto.ids.map((id) => id.toLowerCase()));
    const toWithdraw = wanted
      ? availableLiveNotes().filter((n) => wanted.has(n.commitment.toLowerCase()))
      : only
      ? availableLiveNotes().filter(
          (n) => n.commitment.toLowerCase() === only.commitment.toLowerCase(),
        )
      : availableLiveNotes();
    if (toWithdraw.length === 0) {
      if (auto) throw new Error("Your shielded balance just changed. Nothing was unshielded.");
      setStatus({
        kind: "err",
        text:
          reserved.size > 0
            ? "All your shielded money is held by open limit orders."
            : "Nothing is shielded.",
      });
      return;
    }

    try {
      const h = await createHasher();
      let withdrawn = 0n;
      let lastHash: `0x${string}` | undefined;
      let i = 0;
      const heldBefore = auto ? (await refetchUsdw()).data : undefined;
      const owedFees = await signOwedFees(toWithdraw.reduce((sum, n) => sum + BigInt(n.amount), 0n), say);

      say("Unshielding your money…");
      const syncedOnce = await resyncVaultLeaves(publicClient);
      refreshLocal();

      for (const note of toWithdraw) {
        i += 1;
        const syncedNote =
          syncedOnce.notes.find(
            (n) => n.commitment.toLowerCase() === note.commitment.toLowerCase(),
          ) ?? note;
        const owner = BigInt(syncedNote.owner || addressToOwner(address).toString());

        say(toWithdraw.length > 1 ? `Unshielding your money, ${i} of ${toWithdraw.length}…` : "Unshielding your money…");

        const vaultNull = toHex32(
          h.noteNullifier(owner, BigInt(syncedNote.blinding), BigInt(addresses.vault)),
        );
        const engineNull = toHex32(
          h.noteNullifier(owner, BigInt(syncedNote.blinding), BigInt(addresses.engine)),
        );
        const [vaultSpent, engineSpent] = await Promise.all([
          publicClient.readContract({
            address: addresses.vault,
            abi: vaultAbi,
            functionName: "isSpentNullifier",
            args: [vaultNull],
          }),
          publicClient.readContract({
            address: addresses.vault,
            abi: vaultAbi,
            functionName: "isSpentNullifier",
            args: [engineNull],
          }),
        ]);
        if (vaultSpent || engineSpent) {
          markNoteSpent(note.commitment, vaultSpent ? "withdraw" : "trade");
          continue;
        }

        const leafKey = syncedNote.commitment.toLowerCase();
        const leafIndex = syncedOnce.leaves.findIndex((c) => c.toLowerCase() === leafKey);
        if (leafIndex < 0) {
          throw new Error(
            `Note ${note.commitment.slice(0, 10)}… not found in vault merkle tree — cannot unshield`,
          );
        }

        const proved = await proveUnshield({
          vault: addresses.vault,
          owner,
          noteAmount: BigInt(syncedNote.amount),
          noteBlinding: BigInt(syncedNote.blinding),
          leafIndex,
          leaves: syncedOnce.leaves.map((c) => BigInt(c)),
          merkleRoot: syncedOnce.root,
          recipient: address,
        });

        const hash = await writeContractAsync({
          ...(await mainnetCallFees(publicClient)),
          address: addresses.vault,
          abi: vaultAbi,
          functionName: "unshield",
          gas: PROOF_GAS,
          args: [
            proved.proof,
            {
              merkleRoot: proved.merkleRoot,
              noteNullifier: proved.noteNullifier,
              collateralId: 1,
              amount: proved.amount,
              recipient: proved.recipient,
            },
          ],
        });
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status === "reverted") throw new Error("Unshield reverted.");
        markNoteSpent(note.commitment, "withdraw");
        withdrawn += proved.amount;
        lastHash = hash;

        // Tree root changes after each unshield nullifier spend only — leaves stay;
        // refresh root for the next note by re-reading (no leaf rebuild needed).
      }

      refreshLocal();
      const { data: heldAfter } = await refetchUsdw();
      if (auto) {
        if (withdrawn === 0n) throw new Error("Your shielded balance just changed. Nothing was unshielded.");
        void pushBackup();
        if (owedFees && owedFees.value <= withdrawn) {
          // The order counts on what is left, so wait until the fees are gone.
          let settled = false;
          void payOwedFees(owedFees)
            .catch((error) => console.warn("[winx] fees stay on the tab", error))
            .finally(() => {
              settled = true;
            });
          const target = (heldBefore ?? heldAfter ?? 0n) + withdrawn - owedFees.value;
          for (let n = 0; n < 120 && !settled; n++) {
            const { data } = await refetchUsdw();
            if (heldBefore !== undefined && data === target) break;
            await new Promise((resolve) => setTimeout(resolve, 500));
          }
          await refetchUsdw();
        }
        return;
      }
      const backed = await pushBackup();

      if (withdrawn === 0n || !lastHash) {
        setStatus({
          kind: "ok",
          text: `Nothing is shielded.${backupNote(backed)}`,
        });
      } else {
        // Pay back what Winx covered, out of what just arrived. Not awaited: the
        // unshield is done either way, and a failed payment stays on the tab.
        const paid = owedFees && owedFees.value <= withdrawn ? owedFees.value : 0n;
        if (owedFees && paid > 0n) {
          void payOwedFees(owedFees)
            .then(() => refetchUsdw())
            .catch((error) => console.warn("[winx] fees stay on the tab", error));
        }
        const net = withdrawn - paid;
        setSuccess({
          kind: "unshield",
          txHash: lastHash,
          amount: net.toString(),
        });
        setStatus({
          kind: "ok",
          text: `Unshielded ${withCoin(formatUsdw(formatUnits(net, 6)), "USDG")} to your wallet${
            paid > 0n ? `, after $${(Number(paid) / 1e6).toFixed(2)} in Winx fees` : ""
          }.${backupNote(backed)}`,
        });
      }
      setBottomTab("positions");
    } catch (e) {
      refreshLocal();
      if (auto) throw new Error(txError(e));
      setStatus({ kind: "err", text: txError(e) });
    }
  }, [ensureSigner, writeContractAsync, refreshLocal, refetchUsdw, address, publicClient, pushBackup, signOwedFees]);

  const unshield = useCallback(
    (ids: string[], onStep: (text: string) => void) => onWithdraw(undefined, { ids, onStep }),
    [onWithdraw],
  );
  // For the Send window, which opens outside the desk.
  useEffect(() => {
    if (!address || demoActive()) return;
    const mine = { user: address, notes: noteBits(notes, reservedNotes, address), run: unshield };
    setAutoUnshield(mine);
    return () => clearAutoUnshield(mine);
  }, [address, notes, reservedNotes, unshield]);

  const onDownloadNotes = useCallback(() => {
    downloadNotesFile();
    setStatus({ kind: "ok", text: "Notes backup downloaded." });
  }, []);

  const onDownloadNote = useCallback((note: LocalNote) => {
    downloadSingleNote(note);
    setStatus({ kind: "ok", text: `Downloaded note ${note.commitment.slice(0, 10)}…` });
  }, []);

  /** Publish the live book into the settlement feed when the on-chain print is old. */
  const refreshSettlementMark = useCallback(
    async (marketId?: number) => {
      if (!publicClient) throw new Error("RPC not ready — cannot refresh mark");
      if (marketId == null) throw new Error("Missing market");
      const maxAge = await engineMaxPriceAge(publicClient);
      const feedAddr = feedAddress(await engineSettlementFeed(publicClient, marketId));
      const fresh = async () => {
        const updatedAt = await settlementUpdatedAt(
          (args) => publicClient.readContract(args),
          feedAddr,
        );
        if (updatedAt == null) return false;
        const block = await publicClient.getBlock();
        return priceIsFresh(block.timestamp, updatedAt, maxAge);
      };
      if (await fresh()) return;
      setStatus({ kind: "work", text: "Publishing the live price…" });
      const synced = await requestKeeperMarkSync();
      if (synced && (await fresh())) return;
      await requestServerMarkSync(marketId);
      if (!(await fresh())) throw new Error("The live price did not arrive.");
    },
    [publicClient],
  );

  const onClosePosition = useCallback(
    async (
      pos: LocalPosition,
      opts?: { quiet?: boolean; trigger?: "tp" | "sl" },
    ): Promise<boolean> => {
      const quiet = opts?.quiet === true;
      const trigger = opts?.trigger;
      if (trigger) {
        if (!address || !publicClient) return false;
      } else {
        if (!(await ensureSigner()) || !address || !publicClient) return false;
      }
      const clock = startCloseClock();
      try {
        const stillOpen = await publicClient.readContract({
          address: addresses.engine,
          abi: engineAbi,
          functionName: "positions",
          args: [pos.commitment],
        });
        if (!stillOpen) {
          removePosition(pos.commitment);
            void clearRemoteStop(pos.commitment);
          restorePayoutBackups();
          refreshLocal();
          setStatus({
            kind: "err",
            text: "This position is already closed on-chain. Check Notes for a Live payout — if none, the blinding was never saved.",
          });
          if (!quiet) setBottomTab("notes");
          return false;
        }

        // The close is only valid for one second, so have the proof code in hand first.
        await loadProver();
        const feed = await engineSettlementFeed(publicClient, pos.marketId);

        if (trigger) {
          // Ensure on-chain oracle mark reflects the crossed TP/SL price before proving.
          const [curMark, curBlock] = await Promise.all([
            publicClient.readContract({
              address: addresses.oracle,
              abi: oracleAbi,
              functionName: "getPrice",
              args: [feed],
            }),
            publicClient.getBlock(),
          ]);
          const curPrice = oraclePrice(curMark);
          const curUpdated = Array.isArray(curMark)
            ? asBig(curMark[1])
            : asBig((curMark as { publishTime?: bigint } | null)?.publishTime);
          const maxAge = await engineMaxPriceAge(publicClient);
          const stale =
            curPrice == null ||
            curPrice <= 0n ||
            !priceIsFresh(curBlock.timestamp, curUpdated, maxAge);
          const threshold =
            trigger === "tp"
              ? pos.takeProfitPrice
                ? BigInt(pos.takeProfitPrice)
                : null
              : pos.stopLossPrice
                ? BigInt(pos.stopLossPrice)
                : null;
          const alreadyCrossed =
            curPrice != null &&
            threshold != null &&
            (trigger === "tp"
              ? pos.isLong
                ? curPrice >= threshold
                : curPrice <= threshold
              : pos.isLong
                ? curPrice <= threshold
                : curPrice >= threshold);
          if (stale || !alreadyCrossed) {
            setStatus({
              kind: "work",
              text: `${trigger === "tp" ? "Take profit" : "Stop loss"} hit — syncing settlement mark…`,
            });
            try {
              await requestServerMarkSync(pos.marketId);
            } catch {
              await refreshSettlementMark(pos.marketId);
            }
          }
        } else {
          await refreshSettlementMark(pos.marketId);
        }

        for (let attempt = 0; attempt < 3; attempt++) {
        let proved: Awaited<ReturnType<typeof proveClose>> | null = null;
        let closedAt = 0n;
        try {
        setStatus({ kind: "work", text: attempt === 0 ? "Proving close…" : "That second passed. Proving the close again…" });
        for (let built = 0; built < 2 && !proved; built++) {
          const [markTuple, marketRow, feeBps, head] = await Promise.all([
            publicClient.readContract({
              address: addresses.oracle,
              abi: oracleAbi,
              functionName: "getPrice",
              args: [feed],
            }),
            publicClient.readContract({
              address: addresses.engine,
              abi: engineAbi,
              functionName: "markets",
              args: [pos.marketId],
            }),
            publicClient.readContract({
              address: addresses.engine,
              abi: engineAbi,
              functionName: "profitFeeBps",
            }),
            clock.head(),
          ]);

          const exitPrice = oraclePrice(markTuple);
          if (exitPrice == null || exitPrice <= 0n) {
            throw new Error("Settlement mark unavailable after sync");
          }

          if (trigger) {
            const threshold =
              trigger === "tp"
                ? pos.takeProfitPrice
                  ? BigInt(pos.takeProfitPrice)
                  : null
                : pos.stopLossPrice
                  ? BigInt(pos.stopLossPrice)
                  : null;
            const okOnChain =
              threshold != null &&
              (trigger === "tp"
                ? pos.isLong
                  ? exitPrice >= threshold
                  : exitPrice <= threshold
                : pos.isLong
                  ? exitPrice <= threshold
                  : exitPrice >= threshold);
            if (!okOnChain) {
              return false;
            }
          }

          const risk = marketRisk(marketRow);
          const impactBps = impactBpsFromSkew(risk.longOi, risk.shortOi, risk.impactFactorBps);
          closedAt = head.ts + CLOSE_LEAD_S;
          const candidate = await proveClose({
            engine: addresses.engine,
            ownerAddress: address,
            size: BigInt(pos.size),
            isLong: pos.isLong,
            entryPrice: BigInt(pos.entryPrice),
            leverage: BigInt(pos.leverage),
            posBlinding: BigInt(pos.posBlinding),
            fundingIndexEntry: BigInt(pos.fundingIndexEntry ?? "0"),
            marketId: pos.marketId,
            openedAt: BigInt(pos.openedAt),
            closedAt,
            exitPrice,
            fundingIndex: absIndex(risk.fundingIndexLong),
            impactBps,
            borrowRate: risk.borrowRate,
            profitFeeBps: asBig(feeBps),
          });
          const afterProve = clock.latest() ?? head;
          if (closedAt - afterProve.ts >= CLOSE_SLACK_S) proved = candidate;
        }
        if (!proved) throw new Error("The close took too long. Your trade is still open.");

        setStatus({ kind: "work", text: "Sending close…" });
        const closeArgs = [
          proved.proof,
          {
            positionCommitment: proved.positionCommitment,
            positionNullifier: proved.positionNullifier,
            payoutNoteCommitment: proved.payoutNoteCommitment,
            exitPrice: proved.exitPrice,
            protocolFee: proved.protocolFee,
            marketId: proved.marketId,
            collateralId: 1,
          },
        ] as const;
        const closeData = encodeFunctionData({
          abi: engineAbi,
          functionName: "close",
          args: closeArgs,
        });

        try {
          const markNow = await clock.client.readContract({
            address: addresses.oracle,
            abi: oracleAbi,
            functionName: "getPrice",
            args: [feed],
          });
          const liveExit = oraclePrice(markNow);
          if (liveExit != null && liveExit !== proved.exitPrice) {
            throw new Error("The price moved before the close landed. Your trade is still open.");
          }
        } catch (e) {
          if (e instanceof Error && e.message.startsWith("Settlement mark moved")) throw e;
        }

        if (proved.leftover > 0n) {
          addNote({
            commitment: proved.payoutNoteCommitment,
            amount: proved.leftover.toString(),
            blinding: proved.payoutBlinding.toString(),
            owner: proved.owner.toString(),
            leafIndex: 0,
            spent: false,
            pending: true,
            createdAt: Date.now(),
          });
          refreshLocal();
        }

        const tick = setInterval(() => {
          const start = clock.startOf(closedAt);
          const left = start == null ? 0 : start - Date.now();
          setStatus({
            kind: "work",
            text: left > 1_500 ? `Sending in ${Math.ceil(left / 1000)}s…` : "Sending close…",
          });
        }, 250);
        let hash: `0x${string}`;
        try {
          hash = await sendTimedClose({ data: closeData, closedAt, gas: CLOSE_GAS });
        } finally {
          clearInterval(tick);
        }
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status === "reverted") {
          if (proved.leftover > 0n) dropPendingNote(proved.payoutNoteCommitment);
          throw new Error("The close came in too late. Your trade is still open.");
        }

        if (proved.leftover > 0n) {
          try {
            await appendLeafAfterInsert(publicClient, proved.payoutNoteCommitment);
          } catch (syncErr) {
            console.warn("append payout leaf failed", syncErr);
          }
          confirmNote(proved.payoutNoteCommitment);
        }

        removePosition(pos.commitment);
            void clearRemoteStop(pos.commitment);
        refreshLocal();
        const backed = await pushBackup();

        const triggerLabel =
          trigger === "tp"
            ? "Take profit hit"
            : trigger === "sl"
              ? "Stop loss hit"
              : "Closed";

        if (!quiet) {
          setSuccess({
            kind: "close",
            trigger,
            txHash: hash,
            marketId: pos.marketId,
            isLong: pos.isLong,
            leverage: pos.leverage,
            margin: pos.margin,
            size: pos.size,
            entryPrice: pos.entryPrice,
            exitPrice: proved.exitPrice.toString(),
            leftover: proved.leftover.toString(),
            protocolFee: proved.protocolFee.toString(),
          });
        }
        setStatus({
          kind: "ok",
          text:
            (proved.leftover > 0n
              ? `${triggerLabel} · Live payout ${asUsdw(formatUsdw(formatUnits(proved.leftover, 6)))} — Notes → Withdraw`
              : `${triggerLabel} · no payout (loss/fees consumed equity)`) + backupNote(backed),
        });
        if (!quiet) setBottomTab("notes");
        return true;
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          const permanent = /relayer is low|not configured|Only a close|server failed/i.test(message);
          if (proved) {
            const still = await publicClient
              .readContract({
                address: addresses.engine,
                abi: engineAbi,
                functionName: "positions",
                args: [pos.commitment],
              })
              .catch(() => true);
            if (!still) {
              if (proved.leftover > 0n) {
                try {
                  await appendLeafAfterInsert(publicClient, proved.payoutNoteCommitment);
                } catch (syncErr) {
                  console.warn("append payout leaf failed", syncErr);
                }
                confirmNote(proved.payoutNoteCommitment);
              }
              removePosition(pos.commitment);
              void clearRemoteStop(pos.commitment);
              refreshLocal();
              const backed = await pushBackup();
              setStatus({
                kind: "ok",
                text:
                  (proved.leftover > 0n
                    ? `Closed · Live payout ${asUsdw(formatUsdw(formatUnits(proved.leftover, 6)))} — Notes → Withdraw`
                    : "Closed · no payout (loss/fees consumed equity)") + backupNote(backed),
              });
              if (!quiet) setBottomTab("notes");
              return true;
            }
          }
          if (!permanent && attempt < 2) {
            if (proved && proved.leftover > 0n) dropPendingNote(proved.payoutNoteCommitment);
            continue;
          }
          throw e;
        }
        }
        return false;
      } catch (e) {
        refreshLocal();
        setStatus({ kind: "err", text: txError(e) });
        return false;
      } finally {
        clock.stop();
      }
    },
    [ensureSigner, address, publicClient, refreshLocal, refreshSettlementMark, pushBackup],
  );

  const onOpen = useCallback(async () => {
    if (!market.tradable) {
      setStatus({
        kind: "err",
        text: `${market.label} isn't open in Private yet.`,
      });
      return;
    }
    if (!(await ensureSigner()) || !address || !publicClient) return;
    const tpSlChecked = validateTpSl({
      isLong,
      refPriceUsd: liveMarkByMarket[market.id] ?? markUsd,
      tpRaw: takeProfitPrice,
      slRaw: stopLossPrice,
    });
    if (tpSlChecked.error) {
      setStatus({ kind: "err", text: tpSlChecked.error });
      return;
    }
    let shieldConfirmed = false;
    try {
      const noteAmount = parseUnits(sizeUsd || "0", 6);
      if (noteAmount <= 0n) throw new Error("Enter a size greater than 0");

      const reusable = await findLiveMarginNote(publicClient, noteAmount, address);
      let openCommitment: `0x${string}`;

      const lev = orderLeverage(leverage, market.maxLeverage);
      const size = noteAmount * lev;
      assertUsdgCap(noteAmount, leverage);
      if (!reusable && usdwBal !== undefined && usdwBal < noteAmount) {
        throw new Error(`Need ${withCoin(formatUsdw(formatUnits(noteAmount, 6)), "USDG")} (available ${asUsdw(formatUsdw(formatUnits(usdwBal, 6)))})`);
      }

      await loadProver();
      // Shield proof does not need the mark. Start it while the feed check runs.
      // Money that is already shielded skips both: only the final price matters then.
      const markReady = reusable ? null : refreshSettlementMark(market.id);
      markReady?.catch(() => undefined);
      const shieldProof = reusable
        ? null
        : proveShield({
            vault: addresses.vault,
            amount: noteAmount,
            ownerAddress: address,
          });

      // These don't depend on each other, so they run while the proof is made.
      const feedReady = engineSettlementFeed(publicClient, market.id);
      const allowanceReady = reusable
        ? null
        : publicClient.readContract({
            address: addresses.usdw,
            abi: erc20Abi,
            functionName: "allowance",
            args: [address, addresses.vault],
          });
      allowanceReady?.catch(() => undefined);
      // The price the order opens at, published while the deposit confirms.
      let priced: Promise<void>;
      const publishPrice = () => {
        const sent = requestServerMarkSync(market.id, { force: true });
        sent.catch(() => undefined);
        return sent;
      };

      if (reusable) {
        openCommitment = reusable.commitment;
        shieldConfirmed = true;
        setStatus({ kind: "work", text: SHOW_CURRENCY ? "1/3 Using shielded USDG…" : "1/3 Using shielded funds…" });
        priced = publishPrice();
      } else {
        setStatus({ kind: "work", text: "Proving shield…" });
        const shielded = await shieldProof;
        await markReady;
        if (!shielded) throw new Error("Shield proof failed");

        const allowance = (await allowanceReady) ?? 0n;
        if (allowance < noteAmount) {
          setStatus({ kind: "work", text: SHOW_CURRENCY ? "Approve USDG once for the vault…" : "Approve once for the vault…" });
          const ah = await writeContractAsync({
            ...(await mainnetCallFees(publicClient)),
            address: addresses.usdw,
            abi: erc20Abi,
            functionName: "approve",
            gas: APPROVE_GAS,
            args: [addresses.vault, maxUint256],
          });
          await publicClient.waitForTransactionReceipt({ hash: ah, pollingInterval: RECEIPT_POLL_MS });
        }

        addNote({
          commitment: shielded.noteCommitment,
          amount: noteAmount.toString(),
          blinding: shielded.blinding.toString(),
          owner: shielded.owner.toString(),
          leafIndex: 0,
          spent: false,
          pending: true,
          createdAt: Date.now(),
        });
        refreshLocal();

        setStatus({ kind: "work", text: "Submitting shield…" });
        const shieldHash = await writeContractAsync({
          ...(await mainnetCallFees(publicClient)),
          address: addresses.vault,
          abi: vaultAbi,
          functionName: "shield",
          gas: PROOF_GAS,
          args: [
            shielded.proof,
            {
              noteCommitment: shielded.noteCommitment,
              collateralId: 1,
              amount: noteAmount,
            },
          ],
        });
        priced = publishPrice();
        const shieldReceipt = await publicClient.waitForTransactionReceipt({
          hash: shieldHash,
          pollingInterval: RECEIPT_POLL_MS,
        });
        if (shieldReceipt.status === "reverted") throw new Error("Shield transaction reverted");
        shieldConfirmed = true;
        openCommitment = shielded.noteCommitment;
      }

      setStatus({
        kind: "work",
        text: "Proving open…",
      });
      // The first proof uses this tree; a retry reads it again.
      const [firstTree] = await Promise.all([resyncVaultLeaves(publicClient, openCommitment), refetchUsdw()]);
      confirmNote(
        openCommitment,
        firstTree.leaves.findIndex((c) => c.toLowerCase() === openCommitment.toLowerCase()),
      );
      const syncedNote = loadStore().notes.find(
        (n) => n.commitment.toLowerCase() === openCommitment.toLowerCase(),
      );
      if (!syncedNote) {
        throw new Error("Shielded note missing after vault sync — retry place order");
      }
      refreshLocal();

      // open() reverts PriceMismatch unless the proof's mark equals the oracle
      // in the inclusion block. The live book is published once the shield is
      // sent; prove against that print. Discard the proof if it moves again.
      let provedOpen: Awaited<ReturnType<typeof proveOpen>> | null = null;
      let lastOpenErr: unknown;
      const openFeed = await feedReady;
      let offerReady: ReturnType<typeof loadWinksOffer> | null = null;

      for (let attempt = 1; attempt <= 4 && !provedOpen; attempt++) {
        setStatus({ kind: "work", text: "Publishing the live price…" });
        await (attempt === 1 ? priced : publishPrice());
        const [fresh, marketRow, tree, openedBlock] = await Promise.all([
          publicClient.readContract({
            address: addresses.oracle,
            abi: oracleAbi,
            functionName: "getPrice",
            args: [openFeed],
          }),
          publicClient.readContract({
            address: addresses.engine,
            abi: engineAbi,
            functionName: "markets",
            args: [market.id],
          }),
          attempt === 1 ? firstTree : resyncVaultLeaves(publicClient, openCommitment),
          publicClient.getBlock(),
        ]);
        const openMark = oraclePrice(fresh);
        if (openMark == null || openMark <= 0n) throw new Error("Mark price unavailable");
        const risk = marketRisk(marketRow);
        const impactBps = impactBpsFromSkew(risk.longOi, risk.shortOi, risk.impactFactorBps);
        const fundingIndex = absIndex(risk.fundingIndexLong);
        const openedAt = openedBlock.timestamp;

        setStatus({ kind: "work", text: "Proving open at the live mark…" });
        // Who sends it and the fee, asked for while the proof is made. Fresh
        // each time: the server refuses a fee that is out of date.
        offerReady = loadWinksOffer();
        const proved = await proveOpen({
          engine: addresses.engine,
          ownerAddress: address,
          // The whole note goes in; what the margin doesn't use comes back as change.
          noteAmount: BigInt(syncedNote.amount),
          noteBlinding: BigInt(syncedNote.blinding),
          leafIndex: tree.leaves.findIndex((c) => c.toLowerCase() === openCommitment.toLowerCase()),
          leaves: tree.leaves.map((c) => BigInt(c)),
          merkleRoot: tree.root,
          size,
          isLong,
          leverage: lev,
          markPrice: openMark,
          // The engine checks the proof against its own cap, so prove with that one.
          maxLeverage: engineMaxLeverage(marketRow),
          marketId: market.id,
          openedAt,
          fundingIndex,
          impactBps,
        });

        const [freshAgain, marketAgain, blockAgain] = await Promise.all([
          publicClient.readContract({
            address: addresses.oracle,
            abi: oracleAbi,
            functionName: "getPrice",
            args: [openFeed],
          }),
          publicClient.readContract({
            address: addresses.engine,
            abi: engineAbi,
            functionName: "markets",
            args: [market.id],
          }),
          publicClient.getBlock(),
        ]);
        const markNow = oraclePrice(freshAgain);
        const riskNow = marketRisk(marketAgain);
        const impactNow = impactBpsFromSkew(riskNow.longOi, riskNow.shortOi, riskNow.impactFactorBps);
        const fundingNow = absIndex(riskNow.fundingIndexLong);
        const proveAge = blockAgain.timestamp - openedAt;
        if (markNow !== openMark || impactNow !== impactBps || fundingNow !== fundingIndex || proveAge > 60n) {
          lastOpenErr = new Error("The price moved before the order landed.");
          continue;
        }
        provedOpen = proved;
      }

      if (!provedOpen) {
        throw lastOpenErr instanceof Error
          ? lastOpenErr
          : new Error("The price moved before the order landed.");
      }

      setStatus({ kind: "work", text: "Confirm the order." });
      const openArgs = [
        provedOpen.proof,
        {
          merkleRoot: provedOpen.merkleRoot,
          noteNullifier: provedOpen.noteNullifier,
          positionCommitment: provedOpen.positionCommitment,
          changeNoteCommitment: provedOpen.changeNoteCommitment,
          markPrice: provedOpen.markPrice,
          openedAt: provedOpen.openedAt,
          marketId: provedOpen.marketId,
          collateralId: 1,
        },
      ] as const;
      const openData = encodeFunctionData({ abi: engineAbi, functionName: "open", args: openArgs });
      let hash: `0x${string}`;
      const offer = await (offerReady ?? loadWinksOffer());
      if (offer && walletClient && address) {
        const { relayer } = offer;
        const fee = offer.fee();
        const ready = provedOpen;
        const payNow = async () => {
          setStatus({ kind: "work", text: "Confirm the Winx fee." });
          const permit = await signFeePermit(walletClient, publicClient, address, relayer, fee.raw);
          saveChangeNote(ready, address);
          return sendWinksOpen({ data: openData, ...permit });
        };
        const { data: held } = await refetchUsdw();
        if (held === undefined) throw new Error("Robinhood Chain isn't answering.");
        if (held < fee.raw && fee.covered && !tabIsFull(address)) {
          // Unshielded money can't pay the fee, so Winx does, and takes it back
          // when this wallet unshields.
          try {
            hash = await sendCoveredOpen({
              data: openData,
              owner: address,
              fee: fee.raw,
              sign: (message) => walletClient.signMessage({ account: address, message }),
              beforeSend: () => saveChangeNote(ready, address),
            });
          } catch (error) {
            throw error instanceof TabFullError ? new Error(error.message) : error;
          }
        } else {
          hash = await payNow();
        }
      } else {
        saveChangeNote(provedOpen, address);
        hash = await writeContractAsync({
          ...(await mainnetCallFees(publicClient)),
          address: addresses.engine,
          abi: engineAbi,
          functionName: "open",
          gas: PROOF_GAS,
          args: openArgs,
        });
      }
      const openReceipt = await publicClient.waitForTransactionReceipt({ hash, pollingInterval: RECEIPT_POLL_MS });
      if (openReceipt.status === "reverted") {
        throw new Error("The price moved before the order landed.");
      }
      const proved = provedOpen;

      markNoteSpent(openCommitment, "trade");
      if (proved.changeAmount > 0n) {
        addNote({
          commitment: proved.changeNoteCommitment,
          amount: proved.changeAmount.toString(),
          blinding: proved.changeBlinding.toString(),
          owner: addressToOwner(address).toString(),
          leafIndex: 0,
          spent: false,
          pending: true,
          createdAt: Date.now(),
        });
        // The order is open: finding the change's place in the vault can follow.
        void appendLeafAfterInsert(publicClient, proved.changeNoteCommitment)
          .catch(() => confirmNote(proved.changeNoteCommitment))
          .finally(() => refreshLocal());
      }
      addPosition({
        commitment: proved.positionCommitment,
        noteCommitment: openCommitment,
        marketId: market.id,
        isLong,
        leverage: Number(lev),
        size: size.toString(),
        margin: noteAmount.toString(),
        entryPrice: proved.markPrice.toString(),
        posBlinding: proved.posBlinding.toString(),
        openedAt: proved.openedAt.toString(),
        fundingIndexEntry: proved.fundingIndex.toString(),
        takeProfitPrice: tpSlChecked.takeProfitPrice,
        stopLossPrice: tpSlChecked.stopLossPrice,
        createdAt: Date.now(),
      });
      setTakeProfitPrice("");
      setStopLossPrice("");
      refreshLocal();

      // Optional liquidation handoff: nothing here waits for it.
      void handoffPosition({
        commitment: proved.positionCommitment,
        marketId: market.id,
        isLong,
        leverage: Number(lev),
        size: size.toString(),
        entryPrice: proved.markPrice.toString(),
        posBlinding: proved.posBlinding.toString(),
        openedAt: proved.openedAt.toString(),
        owner: addressToOwner(address).toString(),
        fundingIndexEntry: proved.fundingIndex.toString(),
        collateralId: 1,
      }).catch(() => undefined);

      setStatus({
        kind: "ok",
        text: `Private ${isLong ? "long" : "short"} ${market.label} @ ${lev}x opened.`,
      });
      void pushBackup();
      setSuccess({
        kind: "open",
        txHash: hash,
        marketId: market.id,
        isLong,
        leverage: Number(lev),
        margin: noteAmount.toString(),
        size: size.toString(),
        entryPrice: proved.markPrice.toString(),
      });
      setBottomTab("positions");
    } catch (e) {
      refreshLocal();
      const msg = txError(e);
      setStatus({
        kind: "err",
        text: shieldConfirmed
          ? `The order didn't go through. Your money is still shielded. (${msg})`
          : msg,
      });
      if (shieldConfirmed) {
        setBottomTab("notes");
        void pushBackup();
      }
    }
  }, [
    ensureSigner,
    address,
    publicClient,
    sizeUsd,
    usdwBal,
    leverage,
    market,
    isLong,
    writeContractAsync,
    refreshLocal,
    refetchUsdw,
    refreshSettlementMark,
    pushBackup,
    liveMarkByMarket,
    markUsd,
    takeProfitPrice,
    stopLossPrice,
  ]);

  const onPlaceLimitOrder = useCallback(async () => {
    if (!market.tradable) {
      setStatus({
        kind: "err",
        text: `${market.label} isn't open in Private yet.`,
      });
      return;
    }
    if (!(await ensureSigner()) || !address || !publicClient) return;
    // A trigger order rests the same way; only what opens it differs.
    const isTrigger = orderType === "trigger";
    const liveUsd = liveMarkByMarket[market.id] ?? markUsd;
    const triggerErr = isTrigger ? triggerProblem(triggerPrice, liveUsd) : null;
    if (triggerErr) {
      setStatus({ kind: "err", text: triggerErr });
      return;
    }
    const side = isTrigger ? triggerSide(triggerNumber(triggerPrice), liveUsd) : null;
    const cleanedLimit = (isTrigger ? triggerPrice : limitPrice).replace(/,/g, "").trim();
    const limitNum = Number(cleanedLimit);
    if (!cleanedLimit || !Number.isFinite(limitNum) || limitNum <= 0) {
      setStatus({ kind: "err", text: "Enter a valid limit price." });
      return;
    }
    let limitPrice8: bigint;
    try {
      limitPrice8 = parseUnits(cleanedLimit, 8);
    } catch {
      setStatus({ kind: "err", text: "Enter a valid limit price." });
      return;
    }
    if (limitPrice8 <= 0n) {
      setStatus({ kind: "err", text: "Enter a limit price greater than 0." });
      return;
    }

    const tpSlChecked = validateTpSl({
      isLong,
      refPriceUsd: limitNum,
      tpRaw: takeProfitPrice,
      slRaw: stopLossPrice,
    });
    if (tpSlChecked.error) {
      setStatus({ kind: "err", text: tpSlChecked.error });
      return;
    }

    // Standard marketable limit behavior: if the live mark is already at or better
    // than the limit price, execute immediately at the live mark.
    const crossed =
      !isTrigger &&
      liveUsd != null &&
      liveUsd > 0 &&
      (isLong ? liveUsd <= limitNum : liveUsd >= limitNum);
    if (crossed) {
      await onOpen();
      return;
    }

    let shieldConfirmed = false;
    try {
      const noteAmount = parseUnits(sizeUsd || "0", 6);
      if (noteAmount <= 0n) throw new Error("Enter a size greater than 0");

      const lev = orderLeverage(leverage, market.maxLeverage);
      const size = noteAmount * lev;
      assertUsdgCap(noteAmount, leverage);
      const reusable = await findLiveMarginNote(publicClient, noteAmount, address);

      if (!reusable && usdwBal !== undefined && usdwBal < noteAmount) {
        throw new Error(
          `Need ${asUsdw(formatUsdw(formatUnits(noteAmount, 6)))} (available ${asUsdw(formatUsdw(formatUnits(usdwBal, 6)))})`,
        );
      }

      let noteCommitment: `0x${string}`;
      let shieldTxHash: `0x${string}` | undefined;

      if (reusable) {
        noteCommitment = reusable.commitment;
        shieldConfirmed = true;
        setStatus({ kind: "work", text: "Reserving live shielded note…" });
      } else {
        setStatus({ kind: "work", text: `Proving shield for ${isTrigger ? "trigger" : "limit"} margin…` });
        const shielded = await proveShield({
          vault: addresses.vault,
          amount: noteAmount,
          ownerAddress: address,
        });

        const allowance = await publicClient.readContract({
          address: addresses.usdw,
          abi: erc20Abi,
          functionName: "allowance",
          args: [address, addresses.vault],
        });
        if (allowance < noteAmount) {
          setStatus({ kind: "work", text: SHOW_CURRENCY ? "Approve USDG once for the vault…" : "Approve once for the vault…" });
          const ah = await writeContractAsync({
            ...(await mainnetCallFees(publicClient)),
            address: addresses.usdw,
            abi: erc20Abi,
            functionName: "approve",
            gas: APPROVE_GAS,
            args: [addresses.vault, maxUint256],
          });
          await publicClient.waitForTransactionReceipt({ hash: ah });
        }

        addNote({
          commitment: shielded.noteCommitment,
          amount: noteAmount.toString(),
          blinding: shielded.blinding.toString(),
          owner: shielded.owner.toString(),
          leafIndex: 0,
          spent: false,
          pending: true,
          createdAt: Date.now(),
        });
        refreshLocal();

        setStatus({ kind: "work", text: `Shielding ${isTrigger ? "trigger" : "limit"} margin…` });
        shieldTxHash = await writeContractAsync({
          ...(await mainnetCallFees(publicClient)),
          address: addresses.vault,
          abi: vaultAbi,
          functionName: "shield",
          gas: PROOF_GAS,
          args: [
            shielded.proof,
            {
              noteCommitment: shielded.noteCommitment,
              collateralId: 1,
              amount: noteAmount,
            },
          ],
        });
        const shieldReceipt = await publicClient.waitForTransactionReceipt({
          hash: shieldTxHash,
        });
        if (shieldReceipt.status === "reverted") {
          dropPendingNote(shielded.noteCommitment);
          throw new Error("Shield transaction reverted");
        }
        shieldConfirmed = true;
        noteCommitment = shielded.noteCommitment;
        await appendLeafAfterInsert(publicClient, noteCommitment);
        confirmNote(noteCommitment);
        await refetchUsdw();
      }

      const id =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `lim-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;

      addLimitOrder({
        id,
        noteCommitment,
        marketId: market.id,
        isLong,
        leverage: Number(lev),
        margin: noteAmount.toString(),
        size: size.toString(),
        limitPrice: side ? (isLong ? "0" : NEVER_HIT) : limitPrice8.toString(),
        ...(side ? { triggerPrice: limitPrice8.toString(), triggerSide: side } : {}),
        takeProfitPrice: tpSlChecked.takeProfitPrice,
        stopLossPrice: tpSlChecked.stopLossPrice,
        status: "open",
        createdAt: Date.now(),
      });
      setTakeProfitPrice("");
      setStopLossPrice("");
      refreshLocal();
      void pushBackup();

      const priceLabel = limitNum.toLocaleString(undefined, {
        maximumFractionDigits: Math.max(2, market.priceDecimals),
      });
      setStatus({
        kind: "ok",
        text: side
          ? `Private ${isLong ? "long" : "short"} ${market.label} opens when the mark ${side === "above" ? "rises" : "falls"} to $${priceLabel}.`
          : `Private ${isLong ? "long" : "short"} limit ${market.label} @ $${priceLabel} resting.`,
      });
      setSuccess({
        kind: "limit",
        txHash: shieldTxHash,
        marketId: market.id,
        isLong,
        leverage: Number(lev),
        margin: noteAmount.toString(),
        size: size.toString(),
        limitPrice: limitPrice8.toString(),
        trigger: isTrigger,
      });
      setBottomTab("orders");
    } catch (e) {
      refreshLocal();
      const msg = txError(e);
      setStatus({
        kind: "err",
        text: shieldConfirmed
          ? `${isTrigger ? "Trigger" : "Limit"} order failed after shield — margin is in Notes as Live. (${msg})`
          : msg,
      });
      if (shieldConfirmed) {
        setBottomTab("notes");
        void pushBackup();
      }
    }
  }, [
    market,
    ensureSigner,
    address,
    publicClient,
    orderType,
    limitPrice,
    triggerPrice,
    liveMarkByMarket,
    markUsd,
    isLong,
    onOpen,
    sizeUsd,
    leverage,
    usdwBal,
    writeContractAsync,
    refreshLocal,
    refetchUsdw,
    pushBackup,
    takeProfitPrice,
    stopLossPrice,
  ]);

  const onCancelLimitOrder = useCallback(
    (orderId: string) => {
      const current = loadStore().limitOrders.find((o) => o.id === orderId);
      if (!current) return;
      if (current.status === "filling" || fillingOrdersRef.current.has(orderId)) {
        setStatus({ kind: "work", text: "Order is currently filling on-chain." });
        return;
      }
      cancelLimitOrder(orderId);
      refreshLocal();
      void pushBackup();
      setStatus({
        kind: "ok",
        text: "Limit order cancelled — margin returned to Live shielded notes.",
      });
    },
    [refreshLocal, pushBackup],
  );

  const executeLimitOrder = useCallback(
    async (order: LocalLimitOrder) => {
      if (!address || !publicClient) return;
      if (fillingOrdersRef.current.has(order.id)) return;
      const meta = marketById(order.marketId);
      if (!meta || !meta.tradable) return;

      const storeNow = loadStore();
      const note = storeNow.notes.find(
        (n) =>
          n.commitment.toLowerCase() === order.noteCommitment.toLowerCase() &&
          !n.spent,
      );
      if (!note) {
        cancelLimitOrder(order.id);
        refreshLocal();
        return;
      }
      if (note.owner && note.owner !== addressToOwner(address).toString()) return;

      fillingOrdersRef.current.add(order.id);
      updateLimitOrder(order.id, { status: "filling" });
      refreshLocal();

      try {
        await loadProver();
        const orderFeed = await engineSettlementFeed(publicClient, order.marketId);
        const kind = order.triggerPrice ? "trigger" : "limit";
        /** The mark lets this order open: a limit's price or better, or past the trigger. */
        const crossed = (price: bigint) =>
          order.triggerPrice && order.triggerSide
            ? triggerReached(order.triggerSide, BigInt(order.triggerPrice), price)
            : order.isLong
              ? price <= BigInt(order.limitPrice)
              : price >= BigInt(order.limitPrice);

        setStatus({
          kind: "work",
          text: `${order.triggerPrice ? "Trigger" : "Limit"} hit on ${meta.label} — checking on-chain mark…`,
        });

        // Push fresh live settlement mark if stale or if on-chain mark hasn't crossed yet.
        const [initialMark, initialBlock] = await Promise.all([
          publicClient.readContract({
            address: addresses.oracle,
            abi: oracleAbi,
            functionName: "getPrice",
            args: [orderFeed],
          }),
          publicClient.getBlock(),
        ]);
        const initialPrice = oraclePrice(initialMark);
        const initialUpdated = Array.isArray(initialMark)
          ? asBig(initialMark[1])
          : asBig((initialMark as { publishTime?: bigint } | null)?.publishTime);
        const maxAge = await engineMaxPriceAge(publicClient);
        const initialStale =
          initialPrice == null ||
          initialPrice <= 0n ||
          !priceIsFresh(initialBlock.timestamp, initialUpdated, maxAge);
        const initialCrossed =
          initialPrice != null &&
          initialPrice > 0n &&
          crossed(initialPrice);

        if (initialStale || !initialCrossed) {
          try {
            await requestServerMarkSync(order.marketId);
          } catch {
            // Fall through and verify whatever is currently on-chain.
          }
        }

        const lev = BigInt(order.leverage);
        const size = BigInt(order.size);

        let provedOpen: Awaited<ReturnType<typeof proveOpen>> | null = null;
        for (let attempt = 1; attempt <= 3 && !provedOpen; attempt++) {
          const [fresh, marketRow, tree, openedBlock] = await Promise.all([
            publicClient.readContract({
              address: addresses.oracle,
              abi: oracleAbi,
              functionName: "getPrice",
              args: [orderFeed],
            }),
            publicClient.readContract({
              address: addresses.engine,
              abi: engineAbi,
              functionName: "markets",
              args: [order.marketId],
            }),
            resyncVaultLeaves(publicClient, order.noteCommitment),
            publicClient.getBlock(),
          ]);

          const openMark = oraclePrice(fresh);
          if (openMark == null || openMark <= 0n) {
            throw new Error("On-chain mark unavailable");
          }

          // Strict price protection against the actual on-chain settlement mark.
          if (!crossed(openMark)) {
            retryAfterRef.current.set(order.id, Date.now() + 8_000);
            updateLimitOrder(order.id, { status: "open" });
            refreshLocal();
            setStatus({
              kind: "idle",
              text: `${meta.label} ${kind} resting — waiting for on-chain mark to cross.`,
            });
            return;
          }
          // Winx was shut while the price ran past the trigger: don't chase it.
          if (order.triggerPrice && triggerMissed(Number(order.triggerPrice), order.isLong, Number(openMark))) {
            cancelLimitOrder(order.id);
            refreshLocal();
            void pushBackup();
            setStatus({
              kind: "err",
              text: `${meta.label} moved more than ${TRIGGER_SLIPPAGE * 100}% past your trigger, so the order was dropped. Your margin is still shielded.`,
            });
            return;
          }

          const risk = marketRisk(marketRow);
          const impactBps = impactBpsFromSkew(
            risk.longOi,
            risk.shortOi,
            risk.impactFactorBps,
          );
          const fundingIndex = absIndex(risk.fundingIndexLong);
          const openedAt = openedBlock.timestamp;

          setStatus({
            kind: "work",
            text: `Proving ${meta.label} ${kind} fill…`,
          });

          const proved = await proveOpen({
            engine: addresses.engine,
            ownerAddress: address,
            // The order reserved the whole note; what the margin doesn't use comes back as change.
            noteAmount: BigInt(note.amount),
            noteBlinding: BigInt(note.blinding),
            leafIndex: tree.leaves.findIndex((c) => c.toLowerCase() === order.noteCommitment.toLowerCase()),
            leaves: tree.leaves.map((c) => BigInt(c)),
            merkleRoot: tree.root,
            size,
            isLong: order.isLong,
            leverage: lev,
            markPrice: openMark,
            maxLeverage: engineMaxLeverage(marketRow),
            marketId: order.marketId,
            openedAt,
            fundingIndex,
            impactBps,
          });

          const [freshAgain, marketAgain, blockAgain] = await Promise.all([
            publicClient.readContract({
              address: addresses.oracle,
              abi: oracleAbi,
              functionName: "getPrice",
              args: [orderFeed],
            }),
            publicClient.readContract({
              address: addresses.engine,
              abi: engineAbi,
              functionName: "markets",
              args: [order.marketId],
            }),
            publicClient.getBlock(),
          ]);
          const markNow = oraclePrice(freshAgain);
          const riskNow = marketRisk(marketAgain);
          const impactNow = impactBpsFromSkew(
            riskNow.longOi,
            riskNow.shortOi,
            riskNow.impactFactorBps,
          );
          const fundingNow = absIndex(riskNow.fundingIndexLong);
          const proveAge = blockAgain.timestamp - openedAt;
          if (
            markNow !== openMark ||
            impactNow !== impactBps ||
            fundingNow !== fundingIndex ||
            proveAge > 60n
          ) {
            continue;
          }
          provedOpen = proved;
        }

        if (!provedOpen) {
          retryAfterRef.current.set(order.id, Date.now() + 8_000);
          updateLimitOrder(order.id, { status: "open" });
          refreshLocal();
          setStatus({
            kind: "idle",
            text: `${meta.label} mark shifted during the proof — watching again.`,
          });
          return;
        }

        const openArgs = [
          provedOpen.proof,
          {
            merkleRoot: provedOpen.merkleRoot,
            noteNullifier: provedOpen.noteNullifier,
            positionCommitment: provedOpen.positionCommitment,
            changeNoteCommitment: provedOpen.changeNoteCommitment,
            markPrice: provedOpen.markPrice,
            openedAt: provedOpen.openedAt,
            marketId: provedOpen.marketId,
            collateralId: 1,
          },
        ] as const;

        setStatus({ kind: "work", text: `Submitting ${meta.label} ${kind} fill…` });
        saveChangeNote(provedOpen, address);
        let hash: `0x${string}`;
        try {
          const openData = encodeFunctionData({
            abi: engineAbi,
            functionName: "open",
            args: openArgs,
          });
          hash = await sendRelayedOpen({ data: openData });
        } catch (relayErr) {
          const msg = relayErr instanceof Error ? relayErr.message : "";
          if (/not configured|unavailable/i.test(msg)) {
            hash = await writeContractAsync({
              ...(await mainnetCallFees(publicClient)),
              address: addresses.engine,
              abi: engineAbi,
              functionName: "open",
              gas: PROOF_GAS,
              args: openArgs,
            });
            const receipt = await publicClient.waitForTransactionReceipt({ hash });
            if (receipt.status === "reverted") throw new Error("The fill reverted");
          } else {
            throw relayErr;
          }
        }

        markNoteSpent(order.noteCommitment, "trade");
        if (provedOpen.changeAmount > 0n) {
          addNote({
            commitment: provedOpen.changeNoteCommitment,
            amount: provedOpen.changeAmount.toString(),
            blinding: provedOpen.changeBlinding.toString(),
            owner: addressToOwner(address).toString(),
            leafIndex: 0,
            spent: false,
            pending: true,
            createdAt: Date.now(),
          });
          try {
            const changeIdx = await appendLeafAfterInsert(
              publicClient,
              provedOpen.changeNoteCommitment,
            );
            confirmNote(provedOpen.changeNoteCommitment, changeIdx);
          } catch {
            confirmNote(provedOpen.changeNoteCommitment);
          }
        }

        addPosition({
          commitment: provedOpen.positionCommitment,
          noteCommitment: order.noteCommitment,
          marketId: order.marketId,
          isLong: order.isLong,
          leverage: order.leverage,
          size: order.size,
          margin: order.margin,
          entryPrice: provedOpen.markPrice.toString(),
          posBlinding: provedOpen.posBlinding.toString(),
          openedAt: provedOpen.openedAt.toString(),
          fundingIndexEntry: provedOpen.fundingIndex.toString(),
          takeProfitPrice: order.takeProfitPrice,
          stopLossPrice: order.stopLossPrice,
          createdAt: Date.now(),
        });

        updateLimitOrder(order.id, {
          status: "filled",
          filledAt: Date.now(),
          fillPrice: provedOpen.markPrice.toString(),
          txHash: hash,
          positionCommitment: provedOpen.positionCommitment,
        });
        refreshLocal();

        try {
          await handoffPosition({
            commitment: provedOpen.positionCommitment,
            marketId: order.marketId,
            isLong: order.isLong,
            leverage: order.leverage,
            size: order.size,
            entryPrice: provedOpen.markPrice.toString(),
            posBlinding: provedOpen.posBlinding.toString(),
            openedAt: provedOpen.openedAt.toString(),
            owner: addressToOwner(address).toString(),
            fundingIndexEntry: provedOpen.fundingIndex.toString(),
            collateralId: 1,
          });
        } catch {
          // Optional keeper handoff
        }

        void pushBackup();
        const filledUsd = Number(provedOpen.markPrice) / 1e8;
        setStatus({
          kind: "ok",
          text: `${order.triggerPrice ? "Trigger" : "Limit"} filled: ${order.isLong ? "Long" : "Short"} ${meta.label} @ $${filledUsd.toLocaleString(undefined, { maximumFractionDigits: Math.max(2, meta.priceDecimals) })}.`,
        });
        setSuccess({
          kind: "open",
          txHash: hash,
          marketId: order.marketId,
          isLong: order.isLong,
          leverage: order.leverage,
          margin: order.margin,
          size: order.size,
          entryPrice: provedOpen.markPrice.toString(),
        });
        setBottomTab("positions");
      } catch (e) {
        retryAfterRef.current.set(order.id, Date.now() + 10_000);
        updateLimitOrder(order.id, { status: "open" });
        refreshLocal();
        setStatus({
          kind: "err",
          text: `${order.triggerPrice ? "Trigger" : "Limit"} fill retry pending (${meta.label}): ${txError(e)}`,
        });
      } finally {
        fillingOrdersRef.current.delete(order.id);
      }
    },
    [address, publicClient, writeContractAsync, refreshLocal, pushBackup],
  );

  // Watch live marks across all markets and open any resting limit or trigger order they reach.
  useEffect(() => {
    if (!address || !publicClient) return;
    if (fillingOrdersRef.current.size > 0) return;
    const now = Date.now();
    for (const order of limitOrders) {
      if (order.status !== "open") continue;
      const retryAt = retryAfterRef.current.get(order.id) ?? 0;
      if (now < retryAt) continue;
      const liveUsd = liveMarkByMarket[order.marketId];
      if (liveUsd == null || liveUsd <= 0) continue;
      const limitUsd = Number(order.limitPrice) / 1e8;
      const hit =
        order.triggerPrice && order.triggerSide
          ? triggerReached(order.triggerSide, Number(order.triggerPrice) / 1e8, liveUsd)
          : order.isLong
            ? liveUsd <= limitUsd
            : liveUsd >= limitUsd;
      if (hit) {
        void executeLimitOrder(order);
        break;
      }
    }
  }, [address, publicClient, limitOrders, liveMarkByMarket, executeLimitOrder]);

  // Watch live marks across all markets and auto-close any position whose private TP or SL is hit.
  useEffect(() => {
    if (!address || !publicClient) return;
    if (closingTpslRef.current.size > 0) return;
    const now = Date.now();
    for (const pos of positions) {
      const note = notes.find(
        (item) => item.commitment.toLowerCase() === pos.noteCommitment.toLowerCase(),
      );
      if (ownerId && note?.owner && note.owner !== ownerId) continue;
      if (!pos.takeProfitPrice && !pos.stopLossPrice) continue;
      const key = pos.commitment.toLowerCase();
      const retryAt = tpslRetryRef.current.get(key) ?? 0;
      if (now < retryAt) continue;
      const liveUsd = liveMarkByMarket[pos.marketId];
      if (liveUsd == null || liveUsd <= 0) continue;

      const tpUsd = pos.takeProfitPrice ? Number(pos.takeProfitPrice) / 1e8 : null;
      const slUsd = pos.stopLossPrice ? Number(pos.stopLossPrice) / 1e8 : null;
      const tpHit =
        tpUsd != null && tpUsd > 0 && (pos.isLong ? liveUsd >= tpUsd : liveUsd <= tpUsd);
      const slHit =
        slUsd != null && slUsd > 0 && (pos.isLong ? liveUsd <= slUsd : liveUsd >= slUsd);

      if (!tpHit && !slHit) continue;
      const trigger: "tp" | "sl" = tpHit ? "tp" : "sl";
      closingTpslRef.current.add(key);
      void onClosePosition(pos, { trigger })
        .then((closed) => {
          if (!closed) {
            tpslRetryRef.current.set(key, Date.now() + 10_000);
          }
        })
        .catch(() => {
          tpslRetryRef.current.set(key, Date.now() + 10_000);
        })
        .finally(() => {
          closingTpslRef.current.delete(key);
        });
      break;
    }
  }, [address, ownerId, notes, publicClient, positions, liveMarkByMarket, onClosePosition]);

  const onUpdatePositionTpSl = useCallback(
    (
      commitment: `0x${string}`,
      tpRaw: string,
      slRaw: string,
    ): { ok: boolean; error?: string } => {
      const pos = loadStore().positions.find(
        (p) => p.commitment.toLowerCase() === commitment.toLowerCase(),
      );
      if (!pos) return { ok: false, error: "Position not found." };
      const entryUsd = Number(pos.entryPrice) / 1e8;
      const checked = validateTpSl({
        isLong: pos.isLong,
        refPriceUsd: entryUsd,
        tpRaw,
        slRaw,
      });
      if (checked.error) {
        return { ok: false, error: checked.error };
      }
      updatePositionTpSl(commitment, {
        takeProfitPrice: checked.takeProfitPrice,
        stopLossPrice: checked.stopLossPrice,
      });
      tpslRetryRef.current.delete(commitment.toLowerCase());
      refreshLocal();
      void pushBackup();
      const updated = loadStore().positions.find(
        (p) => p.commitment.toLowerCase() === commitment.toLowerCase(),
      );
      const meta = marketById(pos.marketId);
      const label = meta?.label ?? `Market ${pos.marketId}`;
      const hasAny = Boolean(checked.takeProfitPrice || checked.stopLossPrice);
      setStatus({
        kind: "ok",
        text: hasAny
          ? `Private TP/SL updated for ${label}. The server watches it, so this tab can close.`
          : `Cleared TP/SL for ${label}.`,
      });
      if (updated && hasAny) {
        void armRemoteStop(updated).then((result) => {
          if (result !== "local") return;
          setStatus({
            kind: "ok",
            text: `TP/SL saved for ${label}. Keep this tab open — the server did not take the stop.`,
          });
        });
      }
      return { ok: true };
    },
    [refreshLocal, pushBackup, armRemoteStop],
  );

  const onSubmitOrder = useCallback(async () => {
    if (orderType !== "market") {
      await onPlaceLimitOrder();
      return;
    }
    await onOpen();
  }, [orderType, onPlaceLimitOrder, onOpen]);

  /** Why this order would be refused, checked before any money is moved for it. */
  const checkOrder = useCallback((): string | null => {
    if (!market.tradable) return `${market.label} isn't open in Private yet.`;
    const margin = Number(sizeUsd);
    if (!Number.isFinite(margin) || margin <= 0) return "Enter a size greater than 0";
    if (leverage > 1 && margin > USDG_MAX_MARGIN) return `Private orders above 1x are capped at $${USDG_MAX_MARGIN}.`;
    const limit = Number(limitPrice.replace(/,/g, ""));
    if (orderType === "limit" && (!Number.isFinite(limit) || limit <= 0)) return "Enter a valid limit price.";
    const live = liveMarkByMarket[market.id] ?? markUsd;
    const triggerErr = orderType === "trigger" ? triggerProblem(triggerPrice, live) : null;
    if (triggerErr) return triggerErr;
    return (
      validateTpSl({
        isLong,
        refPriceUsd: orderType === "limit" ? limit : orderType === "trigger" ? triggerNumber(triggerPrice) : live,
        tpRaw: takeProfitPrice,
        slRaw: stopLossPrice,
      }).error ?? null
    );
  }, [market, sizeUsd, leverage, limitPrice, triggerPrice, orderType, isLong, liveMarkByMarket, markUsd, takeProfitPrice, stopLossPrice]);

  const dismissSuccess = useCallback(() => setSuccess(null), []);

  const selectMarket = useCallback((key: MarketKey) => {
    setMarketKey(key);
    setSearchParams({ market: key }, { replace: true });
    const max = tradableLeverage(markets[key].maxLeverage);
    if (max > 0) setLeverage(max);
    setLimitPrice("");
    setTriggerPrice("");
    setTakeProfitPrice("");
    setStopLossPrice("");
  }, [setSearchParams]);

  const selectBookPrice = useCallback(
    (price: number) => {
      if (!Number.isFinite(price) || price <= 0) return;
      const decimals = Math.max(2, markets[marketKey].priceDecimals);
      setLimitPrice(price.toFixed(decimals));
      setOrderType("limit");
    },
    [marketKey],
  );

  const desk = {
    address,
    isConnected: isConnected || !!address,
    /** True when a wagmi signer is ready on Robinhood testnet. */
    canSign: Boolean(walletClient || (isConnected && onRobinhood)),
    needsNetworkSwitch,
    ensureNetwork,
    onPrivyAddress,
    marketKey,
    selectMarket,
    selectBookPrice,
    market,
    isLong,
    setIsLong,
    leverage,
    setLeverage,
    orderType,
    setOrderType,
    sizeUsd,
    setSizeUsd,
    limitPrice,
    setLimitPrice,
    triggerPrice,
    setTriggerPrice,
    takeProfitPrice,
    setTakeProfitPrice,
    stopLossPrice,
    setStopLossPrice,
    status,
    success,
    dismissSuccess,
    notes,
    positions: visiblePositions,
    limitOrders,
    openLimitOrders,
    reservedNotes,
    live,
    ethDisplay,
    usdwBal,
    usdwDisplay:
      usdwBal !== undefined
        ? formatUsdw(formatUnits(usdwBal, 6))
        : usdwLoading
          ? "…"
          : "—",
    shieldedBal,
    shieldedDisplay,
    markUsd,
    markPrice,
    bottomTab,
    setBottomTab,
    onOpen: onSubmitOrder,
    checkOrder,
    onPlaceLimitOrder,
    onCancelLimitOrder,
    onClosePosition,
    onUpdatePositionTpSl,
    onWithdraw: () => void onWithdraw(),
    onWithdrawNote: (note: LocalNote) => void onWithdraw(note),
    onDownloadNotes,
    onDownloadNote,
    refetchUsdw,
    /** First USDG read still in flight. A hung mark must not freeze the page. */
    loading: usdwLoading,
    busy: status.kind === "work",
    /** Collateral shown in the order form ("USDC" on Hyperliquid). */
    collateralSymbol: "USDG" as string,
    venue: "private" as "private" | "hyperliquid",
    /** Hyperliquid only: signed in with nothing deposited yet. */
    needsDeposit: false,
    /** The Private side's money and positions, kept in both modes for the one balance. */
    privateSide: {
      usdgBal: usdwBal,
      shieldedBal,
      positions: visiblePositions,
      // Public mode shows its own messages; an unshield started there reports here.
      status,
      success,
      dismissSuccess,
      busy: status.kind === "work",
      notes,
      unshield,
    },
  };
  // `?demo=1` on the dev server swaps in the pretend account (lib/demo-account);
  // otherwise trading goes wherever the Private / Hyperliquid toggle points (lib/venue).
  // The outer layer makes both sides one balance (lib/one-balance).
  return useOneBalance(useHyperliquidDesk(useDemoDesk(desk)));
}

export type TradeDeskState = ReturnType<typeof useTradeDesk>;
