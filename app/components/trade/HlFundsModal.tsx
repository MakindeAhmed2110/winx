import { ExchangeClient } from "@nktkas/hyperliquid";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { erc20Abi, formatEther, formatUnits, type Address } from "viem";
import { mainnet } from "viem/chains";
import { useAccount, usePublicClient, useSendTransaction, useSwitchChain, useWalletClient, useWriteContract } from "wagmi";
import { allowPrivyModal, blockPrivyModal } from "../../lib/dismiss-privy";
import { hlBalances, refreshHlAccount, useHlAccount } from "../../lib/hyperliquid/account";
import { agentExchange, approveTradingKey, hlErrorText, hlInfo, hlTransport } from "../../lib/hyperliquid/client";
import {
  chainClient,
  depositStatus,
  FUNDING_SOURCES,
  fromRaw,
  isNative,
  loadSourceBalances,
  MIN_DEPOSIT_USD,
  quoteDeposit,
  toRaw,
  WITHDRAW_FEE_USD,
  type DepositQuote,
  type SourceBalance,
} from "../../lib/hyperliquid/funding";
import { addresses, robinhoodTestnet } from "../../lib/config";
import { useOperatingAddress } from "../../lib/operating-wallet";
import {
  parseEthInput,
  quoteEthToUsdw,
  USDW_ICON,
  USDW_SWAP,
  USDW_SWAP_GAS_ETH,
  usdwSwapAbi,
} from "../../lib/usdw-swap";
import { AmountBox, useSwapMotion } from "../portfolio/PortfolioCashModal";
import { Popup, PopupRow } from "../Popup";

export type FundsTab = "deposit" | "withdraw" | "swap";
type Tab = FundsTab;
const TABS: { id: Tab; label: string }[] = [
  { id: "deposit", label: "Deposit" },
  { id: "withdraw", label: "Withdraw" },
  { id: "swap", label: "Swap" },
];

/** Opens the funds window from anywhere, on a tab (the header owns it). */
const OPEN_EVENT = "winx:open-funds";
export function openHlFunds(tab: Tab = "deposit") {
  window.dispatchEvent(new CustomEvent<Tab>(OPEN_EVENT, { detail: tab }));
}
export function onOpenHlFunds(open: (tab: Tab) => void) {
  const handler = (event: Event) => open((event as CustomEvent<Tab>).detail ?? "deposit");
  window.addEventListener(OPEN_EVENT, handler);
  return () => window.removeEventListener(OPEN_EVENT, handler);
}

const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const usdc = (n: number) => `${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDC`;
const label = (s: { symbol: string; chainName: string }) => `${s.symbol} · ${s.chainName}`;
const duration = (seconds: number) => (seconds < 90 ? "Under a minute" : `About ${Math.round(seconds / 60)} min`);

/** Wallet pop-ups from Privy's embedded wallet (email logins) are hidden by default. */
async function withWallet<T>(run: () => Promise<T>): Promise<T> {
  allowPrivyModal();
  try {
    return await run();
  } finally {
    blockPrivyModal();
  }
}

function userText(err: unknown) {
  const text = err instanceof Error ? err.message : String(err);
  if (/user rejected|denied|rejected the request/i.test(text)) return "Cancelled in the wallet.";
  if (/insufficient funds/i.test(text)) return "Not enough for the network fee.";
  return hlErrorText(err).split("\n")[0].slice(0, 220);
}

/**
 * Hyperliquid deposit and withdraw. Deposit takes USDC, USDT or the native
 * coin from any supported network and lands it as trading USDC in the
 * connected wallet's Hyperliquid account. Withdraw sends USDC back to the
 * same wallet on Arbitrum.
 */
export function HlFundsModal({
  open,
  initialTab = "deposit",
  tabs = false,
  onClose,
}: {
  open: boolean;
  initialTab?: Tab;
  /** Show the Deposit / Withdraw / Swap tab row (the navbar's Deposit). */
  tabs?: boolean;
  onClose: () => void;
}) {
  // Portfolio's buttons open one window per action, like the USDW cash
  // popups; only the navbar's Deposit adds the tab row to switch between them.
  const [tab, setTab] = useState<Tab>(initialTab);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);
  if (!open) return null;
  return (
    <Popup title={TABS.find((t) => t.id === tab)!.label} busy={busy} soft onClose={onClose}>
      {tabs ? (
        <div className="fig-tabs" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={tab === t.id ? "is-active" : ""}
              disabled={busy}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
      ) : null}
      {tab === "deposit" ? (
        <DepositBody onBusy={setBusy} onClose={onClose} />
      ) : tab === "withdraw" ? (
        <WithdrawBody onBusy={setBusy} onClose={onClose} />
      ) : (
        <SwapBody onBusy={setBusy} onClose={onClose} />
      )}
    </Popup>
  );
}

type Phase =
  | { kind: "idle" }
  | { kind: "work"; text: string }
  | { kind: "bridging"; text: string }
  | { kind: "done"; text: string };

function DepositBody({ onBusy, onClose }: { onBusy: (busy: boolean) => void; onClose: () => void }) {
  const user = useOperatingAddress();
  const { chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();

  const account = useHlAccount(user);
  // Hyperliquid charges $1 for the first transfer into an account that has never been funded.
  const newAccount = Boolean(account?.loaded && !account.error && hlBalances(account).value === 0);
  const [balances, setBalances] = useState<SourceBalance[] | null>(null);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState<DepositQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const stopped = useRef(false);

  useEffect(() => {
    stopped.current = false;
    return () => {
      stopped.current = true;
    };
  }, []);

  useEffect(() => {
    if (!user) {
      // Not signed in: still list the networks, starting with Robinhood Chain.
      setBalances(FUNDING_SOURCES.map((s) => ({ ...s, raw: null, amount: 0, usd: 0 })));
      setSourceId((id) => id ?? FUNDING_SOURCES[0].id);
      return;
    }
    let cancelled = false;
    loadSourceBalances(user).then((list) => {
      if (cancelled) return;
      setBalances(list);
      // Start on whatever the wallet holds most of.
      const best = [...list].sort((a, b) => b.usd - a.usd)[0];
      setSourceId((id) => id ?? (best && best.usd > 0 ? best.id : list[0].id));
    });
    return () => {
      cancelled = true;
    };
  }, [user]);

  const source = balances?.find((s) => s.id === sourceId) ?? null;
  const native = source ? balances?.find((s) => s.chain.id === source.chain.id && isNative(s)) : undefined;
  const raw = source ? toRaw(amount, source.decimals) : null;

  // Quote after typing settles.
  useEffect(() => {
    setQuote(null);
    setError(null);
    if (!user || !source || raw == null || raw === 0n) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setQuoting(true);
      quoteDeposit(source, raw, user, controller.signal)
        .then(setQuote)
        .catch((err) => {
          if (!controller.signal.aborted) setError(userText(err));
        })
        .finally(() => !controller.signal.aborted && setQuoting(false));
    }, 600);
    return () => {
      controller.abort();
      clearTimeout(timer);
      setQuoting(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, sourceId, amount]);

  const options = useMemo(
    () =>
      (balances ?? []).map((s) => ({
        token: label(s),
        icon: s.icon,
      })),
    [balances],
  );

  const problem = (() => {
    if (!user) return "Connect your wallet first.";
    if (!source || raw == null || raw === 0n) return null;
    if (source.raw != null && raw > source.raw) return `Not enough ${source.symbol} on ${source.chainName}.`;
    if (!quote) return null;
    if (quote.receive - (newAccount ? 1 : 0) < MIN_DEPOSIT_USD - 0.5) return `Deposit at least about ${usd(MIN_DEPOSIT_USD)}. Hyperliquid loses deposits under 5 USDC.`;
    // Gas, plus the amount itself when sending the native coin.
    if ((native?.raw ?? 0n) < quote.nativeNeeded) {
      return `You need a little ${native?.symbol ?? "gas"} on ${source.chainName} to pay the network fee.`;
    }
    return null;
  })();

  async function run() {
    if (!user || !source || raw == null || !quote || problem) return;
    onBusy(true);
    setError(null);
    try {
      if (chainId !== source.chain.id) {
        setPhase({ kind: "work", text: `Switch your wallet to ${source.chainName}…` });
        await withWallet(() => switchChainAsync({ chainId: source.chain.id }));
      }
      // Quotes go stale; get a fresh one for the transaction.
      setPhase({ kind: "work", text: "Getting the latest price…" });
      const fresh = await quoteDeposit(source, raw, user);
      const client = chainClient(source.chain);

      if (fresh.approvalAddress) {
        const allowance = await client.readContract({
          address: source.token,
          abi: erc20Abi,
          functionName: "allowance",
          args: [user, fresh.approvalAddress],
        });
        if (allowance < raw) {
          // Ethereum USDT refuses to change a non-zero allowance directly.
          if (allowance > 0n && source.chain.id === mainnet.id && source.symbol === "USDT") {
            setPhase({ kind: "work", text: "Reset the USDT allowance in your wallet…" });
            const reset = await withWallet(() =>
              writeContractAsync({
                chainId: source.chain.id,
                address: source.token,
                abi: erc20Abi,
                functionName: "approve",
                args: [fresh.approvalAddress as Address, 0n],
              }),
            );
            await client.waitForTransactionReceipt({ hash: reset });
          }
          setPhase({ kind: "work", text: `Allow ${source.symbol} to be sent, in your wallet…` });
          const approval = await withWallet(() =>
            writeContractAsync({
              chainId: source.chain.id,
              address: source.token,
              abi: erc20Abi,
              functionName: "approve",
              args: [fresh.approvalAddress as Address, raw],
            }),
          );
          setPhase({ kind: "work", text: "Waiting for the approval to confirm…" });
          await client.waitForTransactionReceipt({ hash: approval });
        }
      }

      setPhase({ kind: "work", text: "Confirm the deposit in your wallet…" });
      const hash = await withWallet(() =>
        sendTransactionAsync({
          chainId: source.chain.id,
          to: fresh.tx.to,
          data: fresh.tx.data,
          value: fresh.tx.value,
          gas: fresh.tx.gas,
        }),
      );
      setPhase({ kind: "work", text: `Waiting for ${source.chainName} to confirm…` });
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") throw new Error("The deposit transaction failed. Nothing was sent.");

      // The bridge picks it up from here; this can take seconds or minutes.
      const started = Date.now();
      for (;;) {
        if (stopped.current) return;
        setPhase({
          kind: "bridging",
          text: `On its way to Hyperliquid (${fresh.route}). ${duration(fresh.seconds)}; you can close this window.`,
        });
        const { status, message } = await depositStatus(source, hash).catch(() => ({
          status: "PENDING" as const,
          message: "",
        }));
        if (status === "DONE") break;
        if (status === "FAILED") throw new Error(message || "The bridge couldn't complete it. Funds are refunded to your wallet.");
        if (Date.now() - started > 45 * 60_000) {
          setPhase({ kind: "done", text: "Still on its way. It will show up in your balance when it lands." });
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 5_000));
      }
      refreshHlAccount(user);
      setPhase({ kind: "done", text: `≈ ${usdc(fresh.receive)} added to your Hyperliquid account.` });
    } catch (err) {
      setError(userText(err));
      setPhase({ kind: "idle" });
    } finally {
      onBusy(false);
    }
  }

  if (phase.kind === "done") {
    return (
      <>
        <div className="fig-body">
          <div className="fig-note">
            <p className="is-up">Deposit complete</p>
            <span>{phase.text}</span>
          </div>
        </div>
        <button type="button" className="fig-btn" onClick={onClose}>
          <span>Done</span>
        </button>
      </>
    );
  }

  const working = phase.kind !== "idle";
  return (
    <>
      <div className="fig-body">
        <div className="fig-note">
          <p>Add funds from Robinhood Chain, Ethereum, Arbitrum or BNB Chain. They arrive as USDC in your Hyperliquid account.</p>
          <span>
            {newAccount
              ? "First deposit: Hyperliquid charges $1 to open your account. "
              : ""}
            Bridging by LI.FI. Funds go straight to your own Hyperliquid account; Winx never holds them.
          </span>
        </div>
        <AmountBox
          label="You send"
          value={amount}
          onChange={working ? undefined : setAmount}
          token={source ? label(source) : "Loading…"}
          icon={source?.icon ?? ""}
          options={options}
          onToken={(name) => {
            const next = balances?.find((s) => label(s) === name);
            if (next) {
              setSourceId(next.id);
              setAmount("");
            }
          }}
          hint={
            source
              ? source.raw == null
                ? "Balance unavailable"
                : `Balance: ${fromRaw(source.raw, source.decimals, isNative(source) ? 5 : 2)}`
              : balances
                ? ""
                : "Checking balances…"
          }
          onHint={
            source?.raw && !working
              ? () => {
                  // Leave some of the native coin for the network fee.
                  const max = isNative(source) ? (source.raw! * 95n) / 100n : source.raw!;
                  setAmount(fromRaw(max, source.decimals, isNative(source) ? 6 : 2));
                }
              : undefined
          }
        />
        <div className="fig-rows">
          <PopupRow label="You receive approx.">
            {quote ? usdc(quote.receive - (newAccount && quote.route !== "Hyperliquid bridge" ? 1 : 0)) : quoting ? "…" : "—"}
          </PopupRow>
          <PopupRow label="Fees">
            {quote ? usd(quote.feesUsd + (newAccount && quote.route !== "Hyperliquid bridge" ? 1 : 0)) : "—"}
          </PopupRow>
          <PopupRow label="Network fee">
            {quote ? `${usd(quote.gasUsd)} in ${native?.symbol ?? "gas"}` : "—"}
          </PopupRow>
          <PopupRow label="Time">{quote ? duration(quote.seconds) : "—"}</PopupRow>
          <PopupRow label="To">
            {user ? <span className="fig-addr">{`${user.slice(0, 6)}…${user.slice(-4)}`}</span> : "Not connected"}
            {" on Hyperliquid"}
          </PopupRow>
        </div>
        {working ? <p className="fig-progress">{phase.text}</p> : null}
      </div>
      {error || problem ? <p className="fig-error">{error ?? problem}</p> : null}
      <button
        type="button"
        className="fig-btn"
        disabled={!quote || Boolean(problem) || working || quoting}
        onClick={() => void run()}
      >
        <span>
          {working
            ? "Depositing…"
            : quote
              ? `Deposit ${amount} ${source?.symbol ?? ""}`
              : "Enter an amount"}
        </span>
      </button>
    </>
  );
}

function WithdrawBody({ onBusy, onClose }: { onBusy: (busy: boolean) => void; onClose: () => void }) {
  const user = useOperatingAddress();
  const account = useHlAccount(user);
  const { data: walletClient } = useWalletClient();
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [done, setDone] = useState<number | null>(null);

  const { available } = hlBalances(account);
  const value = Number(amount) || 0;
  const problem = !user
    ? "Connect your wallet first."
    : value === 0
      ? null
      : value > available
        ? "More than you can withdraw. Open positions keep some USDC as margin."
        : value <= WITHDRAW_FEE_USD
          ? `Withdraw more than the ${usd(WITHDRAW_FEE_USD)} fee.`
          : null;

  async function run() {
    if (!user || !walletClient || problem || value <= 0) return;
    onBusy(true);
    setWorking(true);
    setError(null);
    try {
      const exchange = new ExchangeClient({ transport: hlTransport, wallet: walletClient });
      // Floor to cents: Hyperliquid rejects long decimals.
      const send = (Math.floor(value * 100) / 100).toFixed(2);
      await withWallet(() => exchange.withdraw3({ destination: user, amount: send }));
      refreshHlAccount(user);
      setDone(Number(send) - WITHDRAW_FEE_USD);
    } catch (err) {
      setError(userText(err));
    } finally {
      setWorking(false);
      onBusy(false);
    }
  }

  if (done != null) {
    return (
      <>
        <div className="fig-body">
          <div className="fig-note">
            <p className="is-up">Withdrawal sent</p>
            <span>{`${usdc(done)} arrives in your wallet on Arbitrum in about 5 minutes.`}</span>
          </div>
        </div>
        <button type="button" className="fig-btn" onClick={onClose}>
          <span>Done</span>
        </button>
      </>
    );
  }

  return (
    <>
      <div className="fig-body">
        <div className="fig-note">
          <p>Send USDC from Hyperliquid back to your wallet.</p>
          <span>It arrives as USDC on Arbitrum. Hyperliquid charges a flat {usd(WITHDRAW_FEE_USD)}.</span>
        </div>
        <AmountBox
          label="You withdraw"
          value={amount}
          onChange={working ? undefined : setAmount}
          token="USDC"
          icon="https://raw.githubusercontent.com/lifinance/types/main/src/assets/icons/chains/arbitrum.svg"
          options={[{ token: "USDC", icon: "https://raw.githubusercontent.com/lifinance/types/main/src/assets/icons/chains/arbitrum.svg" }]}
          hint={`Available: ${available.toFixed(2)}`}
          onHint={available > 0 && !working ? () => setAmount((Math.floor(available * 100) / 100).toFixed(2)) : undefined}
        />
        <div className="fig-rows">
          <PopupRow label="You receive approx.">{value > WITHDRAW_FEE_USD ? usdc(value - WITHDRAW_FEE_USD) : "—"}</PopupRow>
          <PopupRow label="Fee">{usd(WITHDRAW_FEE_USD)}</PopupRow>
          <PopupRow label="To">
            {user ? <span className="fig-addr">{`${user.slice(0, 6)}…${user.slice(-4)}`}</span> : "Not connected"}
            {" on Arbitrum"}
          </PopupRow>
          <PopupRow label="Time">About 5 min</PopupRow>
        </div>
      </div>
      {error || problem ? <p className="fig-error">{error ?? problem}</p> : null}
      <button
        type="button"
        className="fig-btn"
        disabled={!walletClient || value <= 0 || Boolean(problem) || working}
        onClick={() => void run()}
      >
        <span>{working ? "Sign in your wallet…" : value > 0 ? `Withdraw ${usdc(value)}` : "Enter an amount"}</span>
      </button>
    </>
  );
}

// ── Swap ─────────────────────────────────────────────────────────────────────
// Spot swaps run on Hyperliquid, inside the same account, as a market order
// (IOC with a small price limit). One side of those is always USDC.
// USDW is the Winx pool on Robinhood testnet: ETH in, USDW out. It is not a
// Hyperliquid market, so picking USDW leaves the USDC pair.

const SWAP_COINS = [
  { symbol: "HYPE", hl: "HYPE", icon: "/assets/hype.png" },
  { symbol: "BTC", hl: "UBTC", icon: "/assets/btc.svg" },
  { symbol: "ETH", hl: "UETH", icon: "/assets/eth.svg" },
  { symbol: "SOL", hl: "USOL", icon: "/assets/sol.png" },
] as const;
const USDC_ICON = "/assets/usdc.svg";
const SWAP_SLIPPAGE = 0.01;
const SWAP_MIN_USD = 10;
/** Hyperliquid's base spot taker fee. */
const SPOT_FEE = 0.0007;

type SpotPair = { asset: number; szDecimals: number; mid: number };

async function loadSpotPairs(): Promise<Map<string, SpotPair>> {
  const [meta, ctxs] = await hlInfo.spotMetaAndAssetCtxs();
  const tokens = new Map(meta.tokens.map((t) => [t.index, t]));
  const map = new Map<string, SpotPair>();
  for (const u of meta.universe) {
    const base = tokens.get(u.tokens[0]);
    const quote = tokens.get(u.tokens[1]);
    if (!base || quote?.name !== "USDC") continue;
    const coin = SWAP_COINS.find((c) => c.hl === base.name);
    if (!coin || map.has(coin.symbol)) continue;
    const ctx = ctxs[u.index];
    const mid = Number(ctx?.midPx ?? ctx?.markPx ?? 0);
    if (mid > 0) map.set(coin.symbol, { asset: 10_000 + u.index, szDecimals: base.szDecimals, mid });
  }
  return map;
}

/** Spot prices allow 5 significant figures and at most (8 - szDecimals) decimals. */
function spotPrice(price: number, szDecimals: number) {
  const sig = Number(price.toPrecision(5));
  const decimals = Math.max(0, Math.min(8 - szDecimals, 5 - Math.floor(Math.log10(sig)) - 1));
  const text = sig.toFixed(decimals);
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

function floorTo(value: number, decimals: number) {
  const step = 10 ** decimals;
  const text = (Math.floor(value * step + 1e-9) / step).toFixed(decimals);
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

function SwapBody({ onBusy, onClose }: { onBusy: (busy: boolean) => void; onClose: () => void }) {
  const user = useOperatingAddress();
  const account = useHlAccount(user);
  const { data: walletClient } = useWalletClient();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const publicClient = usePublicClient({ chainId: robinhoodTestnet.id });
  const [pairs, setPairs] = useState<Map<string, SpotPair> | null>(null);
  const [held, setHeld] = useState<Map<string, number>>(new Map());
  const [side, setSide] = useState<{ pay: string; get: string }>({ pay: "USDC", get: "HYPE" });
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [testnetEth, setTestnetEth] = useState(0);
  const [usdwBal, setUsdwBal] = useState(0);
  const [quoted, setQuoted] = useState(0n);
  const [ethRate, setEthRate] = useState<number | null>(null);

  // Prices every few seconds while open.
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      loadSpotPairs()
        .then((map) => !cancelled && setPairs(map))
        .catch(() => !cancelled && setPairs((p) => p ?? new Map()));
    void load();
    const timer = setInterval(load, 5_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  // Spot coins held (USDC comes from the account poll, which knows margin).
  const loadHeld = useMemo(
    () => async () => {
      if (!user) return;
      const spot = await hlInfo.spotClearinghouseState({ user: user as `0x${string}` });
      const map = new Map<string, number>();
      for (const b of spot.balances) {
        const coin = SWAP_COINS.find((c) => c.hl === b.coin);
        if (coin) map.set(coin.symbol, Number(b.total) - Number(b.hold));
      }
      setHeld(map);
    },
    [user],
  );
  useEffect(() => {
    void loadHeld().catch(() => undefined);
  }, [loadHeld]);

  const loadWallet = useCallback(async () => {
    if (!user) return;
    const client = chainClient(robinhoodTestnet);
    const [eth, usdw] = await Promise.all([
      client.getBalance({ address: user }),
      client.readContract({
        address: addresses.usdw,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [user],
      }),
    ]);
    setTestnetEth(Number(formatEther(eth)));
    setUsdwBal(Number(usdw) / 1e6);
  }, [user]);
  useEffect(() => {
    void loadWallet().catch(() => undefined);
    const timer = setInterval(() => void loadWallet().catch(() => undefined), 8_000);
    return () => clearInterval(timer);
  }, [loadWallet]);
  useEffect(() => {
    let cancelled = false;
    quoteEthToUsdw(10n ** 18n)
      .then((out) => !cancelled && setEthRate(Number(out) / 1e6))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const usdcFree = hlBalances(account).available;
  const toUsdw = side.pay === "ETH" && side.get === "USDW";
  const usdwLeg = side.pay === "USDW" || side.get === "USDW";
  const balanceOf = (symbol: string) => {
    if (symbol === "USDW") return usdwBal;
    if (usdwLeg && symbol === "ETH") return testnetEth;
    if (symbol === "USDC") return usdcFree;
    return held.get(symbol) ?? 0;
  };
  const coin = side.pay === "USDC" ? side.get : side.pay;
  const isBuy = side.pay === "USDC";
  const pair = usdwLeg ? null : (pairs?.get(coin) ?? null);
  const pay = Number(amount) || 0;
  const usdValue = pair ? (isBuy ? pay : pay * pair.mid) : 0;
  const receive = pair && pay > 0 ? (isBuy ? pay / pair.mid : pay * pair.mid) * (1 - SPOT_FEE) : 0;

  const options = [
    { token: "USDC", icon: USDC_ICON },
    { token: "USDW", icon: USDW_ICON },
    ...SWAP_COINS.map((c) => ({ token: c.symbol, icon: c.icon })),
  ];
  const iconOf = (symbol: string) => options.find((o) => o.token === symbol)?.icon ?? USDC_ICON;
  // What each box showed when the sides last swapped: the boxes keep it
  // until they cross halfway through the slide (useSwapMotion).
  type BoxText = { label: string; value: string; token: string; hint: string };
  const [flipped, setFlipped] = useState(false);
  const [before, setBefore] = useState<{ top: BoxText; bottom: BoxText } | null>(null);
  const { swapRef, flipIcon, midSwap } = useSwapMotion(flipped);
  const flip = () => {
    setBefore({ top: payText, bottom: getText });
    setSide((s) => ({ pay: s.get, get: s.pay }));
    setAmount("");
    setFlipped((f) => !f);
  };
  // Spot: one side is always USDC. USDW is the testnet pool (ETH in only).
  const pick = (which: "pay" | "get") => (token: string) => {
    if (token === "USDW") {
      setSide({ pay: "ETH", get: "USDW" });
      setAmount("");
      return;
    }
    if (side.pay === "USDW" || side.get === "USDW") {
      if (token === "USDC" || token === "ETH") setSide(which === "pay" ? { pay: token === "ETH" ? "ETH" : "USDC", get: token === "ETH" ? "USDC" : "HYPE" } : { pay: token === "ETH" ? "USDC" : "HYPE", get: token === "ETH" ? "ETH" : "USDC" });
      else setSide(which === "pay" ? { pay: token, get: "USDC" } : { pay: "USDC", get: token });
      setAmount("");
      return;
    }
    const other = which === "pay" ? side.get : side.pay;
    if (token === other) return flip();
    if (token === "USDC") setSide(which === "pay" ? { pay: "USDC", get: other === "USDC" ? "HYPE" : other } : { pay: other === "USDC" ? "HYPE" : other, get: "USDC" });
    else setSide(which === "pay" ? { pay: token, get: "USDC" } : { pay: "USDC", get: token });
    setAmount("");
  };

  useEffect(() => {
    if (!toUsdw) return;
    const wei = parseEthInput(amount);
    if (!wei || wei <= 0n) {
      setQuoted(0n);
      return;
    }
    let cancelled = false;
    quoteEthToUsdw(wei)
      .then((out) => !cancelled && setQuoted(out))
      .catch(() => !cancelled && setQuoted(0n));
    return () => {
      cancelled = true;
    };
  }, [toUsdw, amount]);

  const spotProblem = !user
    ? "Connect your wallet first."
    : pairs && !pair
      ? `${coin} can't be swapped right now.`
      : pay === 0
        ? null
        : pay > balanceOf(side.pay) + 1e-9
          ? `Not enough ${side.pay} on Hyperliquid.`
          : usdValue < SWAP_MIN_USD
            ? `Hyperliquid's smallest swap is ${usd(SWAP_MIN_USD)}.`
            : null;
  const usdwProblem = !user
    ? "Connect your wallet first."
    : side.pay !== "ETH" || side.get !== "USDW"
      ? "This pool only swaps ETH into USDW."
      : pay === 0
        ? null
        : pay + USDW_SWAP_GAS_ETH > testnetEth + 1e-12
          ? "Not enough ETH on Robinhood testnet. Leave a little for gas."
          : quoted === 0n
            ? "Amount is too small."
            : null;
  const problem = usdwLeg ? usdwProblem : spotProblem;

  async function runUsdw() {
    if (!user || problem || pay <= 0) return;
    const wei = parseEthInput(amount);
    if (!wei || wei <= 0n) return;
    onBusy(true);
    setError(null);
    try {
      setWorking("Switching to Robinhood testnet…");
      await withWallet(() => switchChainAsync({ chainId: robinhoodTestnet.id }));
      const fresh = await quoteEthToUsdw(wei);
      if (fresh <= 0n) throw new Error("Amount is too small.");
      setWorking("Confirm the swap in your wallet…");
      const hash = await withWallet(() =>
        writeContractAsync({
          address: USDW_SWAP,
          abi: usdwSwapAbi,
          functionName: "swap",
          value: wei,
          chainId: robinhoodTestnet.id,
        }),
      );
      setWorking("ETH sent. Waiting for USDW…");
      if (publicClient) {
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status === "reverted") throw new Error("Swap reverted. Nothing was taken.");
      }
      const got = Number(formatUnits(fresh, 6));
      setDone(`Swapped ${amount} ETH for ${got.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDW.`);
      void loadWallet().catch(() => undefined);
    } catch (err) {
      setError(userText(err));
    } finally {
      setWorking(null);
      onBusy(false);
    }
  }

  async function run() {
    if (usdwLeg) {
      await runUsdw();
      return;
    }
    if (!user || !pair || problem || pay <= 0) return;
    onBusy(true);
    setError(null);
    try {
      let exchange = agentExchange(user);
      if (!exchange) {
        if (!walletClient) throw new Error("Wallet not ready. Reconnect and try again.");
        setWorking("Approve trading on Hyperliquid in your wallet (one time)…");
        await withWallet(() => approveTradingKey(user, walletClient));
        exchange = agentExchange(user);
        if (!exchange) throw new Error("Could not store the trading key.");
      }
      setWorking("Swapping on Hyperliquid…");
      const fresh = (await loadSpotPairs()).get(coin) ?? pair;
      const limit = fresh.mid * (isBuy ? 1 + SWAP_SLIPPAGE : 1 - SWAP_SLIPPAGE);
      // Buying: spend at most the USDC entered, even at the limit price.
      const size = floorTo(isBuy ? pay / limit : pay, fresh.szDecimals);
      if (Number(size) <= 0) throw new Error("Amount is too small.");
      const result = await exchange.order({
        orders: [
          {
            a: fresh.asset,
            b: isBuy,
            p: spotPrice(limit, fresh.szDecimals),
            s: size,
            r: false,
            t: { limit: { tif: "Ioc" } },
          },
        ],
        grouping: "na",
      });
      const status = result.response.data.statuses[0];
      if (status && typeof status === "object" && "filled" in status) {
        const got = Number(status.filled.totalSz);
        const px = Number(status.filled.avgPx);
        setDone(
          isBuy
            ? `Bought ${got} ${coin} for ≈ ${usdc(got * px)}.`
            : `Sold ${got} ${coin} for ≈ ${usdc(got * px)}.`,
        );
      } else if (status && typeof status === "object" && "error" in status) {
        throw new Error(String(status.error));
      } else {
        throw new Error("The swap didn't fill. Nothing changed; try again.");
      }
      refreshHlAccount(user);
      void loadHeld().catch(() => undefined);
    } catch (err) {
      setError(userText(err));
    } finally {
      setWorking(null);
      onBusy(false);
    }
  }

  if (done) {
    return (
      <>
        <div className="fig-body">
          <div className="fig-note">
            <p className="is-up">Swap complete</p>
            <span>{done}</span>
          </div>
        </div>
        <button type="button" className="fig-btn" onClick={onClose}>
          <span>Done</span>
        </button>
      </>
    );
  }

  const fmt = (symbol: string, n: number) =>
    symbol === "USDC" || symbol === "USDW" ? n.toFixed(2) : n.toFixed(6).replace(/\.?0+$/, "") || "0";
  const receiveText = toUsdw ? (quoted > 0n ? (Number(quoted) / 1e6).toFixed(2) : "0") : receive ? fmt(side.get, receive) : "0";
  const payText: BoxText = {
    label: "You pay",
    value: amount,
    token: side.pay,
    hint: `Balance ${fmt(side.pay, balanceOf(side.pay))} ${side.pay}`,
  };
  const getText: BoxText = {
    label: "You receive",
    value: receiveText,
    token: side.get,
    hint: `Balance ${fmt(side.get, balanceOf(side.get))} ${side.get}`,
  };
  // Mid-swap, the top box still shows what the bottom one had, and back.
  const top = midSwap && before ? before.bottom : payText;
  const bottom = midSwap && before ? before.top : getText;
  return (
    <>
      <div className="fig-body">
        <div ref={swapRef} className="fig-swap">
          <div className="fig-swap-track">
            <AmountBox
              label={top.label}
              value={top.value}
              onChange={working || midSwap ? undefined : setAmount}
              token={top.token}
              icon={iconOf(top.token)}
              options={options}
              onToken={pick("pay")}
              hint={top.hint}
              onHint={
                balanceOf(side.pay) > 0 && !working && !midSwap
                  ? () =>
                      setAmount(
                        toUsdw
                          ? floorTo(Math.max(0, testnetEth - USDW_SWAP_GAS_ETH), 6)
                          : side.pay === "USDC"
                            ? floorTo(balanceOf("USDC"), 2)
                            : floorTo(balanceOf(side.pay), pair?.szDecimals ?? 6),
                      )
                  : undefined
              }
            />
            <div className="fig-swap-divider" aria-hidden>
              <span />
              <span />
            </div>
            <AmountBox
              className="is-receive"
              label={bottom.label}
              value={bottom.value}
              token={bottom.token}
              icon={iconOf(bottom.token)}
              options={options}
              onToken={pick("get")}
              hint={bottom.hint}
            />
          </div>
          <span className="fig-swap-glow" aria-hidden />
          <button type="button" className="fig-swap-flip" aria-label="Swap pay and receive" onClick={flip} disabled={Boolean(working)}>
            <img ref={flipIcon} src="/icons/arrows-clockwise-16.svg" alt="" width={16} height={16} />
          </button>
        </div>
        <div className="fig-rows">
          <PopupRow label="Price">
            {usdwLeg
              ? ethRate
                ? `1 ETH ≈ ${ethRate.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDW`
                : "…"
              : pair
                ? `1 ${coin} ≈ ${usd(pair.mid)}`
                : pairs
                  ? "—"
                  : "…"}
          </PopupRow>
          <PopupRow label="Order routing">{usdwLeg ? "Winx pool · Robinhood testnet" : "Hyperliquid spot"}</PopupRow>
          <PopupRow label="Estimated fee">{usdwLeg ? "Gas only" : usdValue > 0 ? usd(usdValue * SPOT_FEE) : "—"}</PopupRow>
          <PopupRow label="Max slippage">{usdwLeg ? "None — pool price" : `${SWAP_SLIPPAGE * 100}%`}</PopupRow>
        </div>
        {working ? <p className="fig-progress">{working}</p> : null}
      </div>
      {error || problem ? <p className="fig-error">{error ?? problem}</p> : null}
      <button
        type="button"
        className="fig-btn"
        disabled={(usdwLeg ? pay <= 0 : !pair || pay <= 0) || Boolean(problem) || Boolean(working)}
        onClick={() => void run()}
      >
        <span>{working ? "Swapping…" : pay > 0 ? `Swap ${amount} ${side.pay} for ${side.get}` : "Enter an amount"}</span>
      </button>
    </>
  );
}
