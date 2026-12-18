import { useEffect, useMemo, useRef, useState } from "react";
import { erc20Abi, type Address } from "viem";
import { mainnet } from "viem/chains";
import { useAccount, useSendTransaction, useSwitchChain, useWriteContract } from "wagmi";
import { allowPrivyModal, blockPrivyModal } from "../../lib/dismiss-privy";
import { hlBalances, refreshHlAccount, useHlAccount } from "../../lib/hyperliquid/account";
import { hlErrorText } from "../../lib/hyperliquid/client";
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
  type DepositQuote,
  type SourceBalance,
} from "../../lib/hyperliquid/funding";
import { useOperatingAddress } from "../../lib/operating-wallet";
import { AmountBox } from "../portfolio/PortfolioCashModal";
import { CoinSwap } from "./CoinSwap";
import { SendMoney } from "./SendMoney";
import { ONE_BALANCE } from "../../hooks/useOneBalance";
import { Popup, PopupRow } from "../Popup";

export type FundsTab = "deposit" | "withdraw" | "swap";
type Tab = FundsTab;
const TABS: { id: Tab; label: string; title: string }[] = [
  { id: "deposit", label: "Receive", title: "Receive crypto" },
  { id: "withdraw", label: "Send", title: "Send crypto" },
  { id: "swap", label: "Swap", title: "Swap" },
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

/** Token logos on the amount chips, as in the Private windows. */
const TOKEN_ICONS: Record<string, string> = { USDG: "/assets/usdg.png", ETH: "/assets/eth.svg", USDC: "/assets/usdc.svg" };
const short = (address: string) => `${address.slice(0, 6)}...${address.slice(-4)}`;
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
 * Hyperliquid funds, in the three Winx currencies. Deposit takes USDG or ETH
 * on Robinhood Chain, or USDC from Ethereum, Arbitrum or BNB Chain, and lands
 * it as trading USDC in the connected wallet's Hyperliquid account. Withdraw
 * (SendMoney) sends USDC on Arbitrum or USDG on Robinhood Chain. Swap (CoinSwap) moves
 * between Hyperliquid USDC and Robinhood USDG or ETH.
 */
export function HlFundsModal({
  open,
  initialTab = "deposit",
  tabs = false,
  onClose,
}: {
  open: boolean;
  initialTab?: Tab;
  /** Show the Receive / Send / Swap tab row (the navbar's Receive). */
  tabs?: boolean;
  onClose: () => void;
}) {
  // Portfolio's buttons open one window per action, like the Private (USDG) cash
  // popups; only the navbar's Deposit adds the tab row to switch between them.
  const [tab, setTab] = useState<Tab>(initialTab);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);
  if (!open) return null;
  return (
    <Popup title={TABS.find((t) => t.id === tab)!.title} busy={busy} soft onClose={onClose}>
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
        <SendMoney initial="USDC" onBusy={setBusy} onClose={onClose} />
      ) : (
        <CoinSwap initial={{ pay: "USDG", get: "USDC" }} onBusy={setBusy} onClose={onClose} />
      )}
    </Popup>
  );
}

type Phase =
  | { kind: "idle" }
  | { kind: "work"; text: string }
  | { kind: "bridging"; text: string }
  | { kind: "done"; text: string };

/** Also the Private side's Receive when the connected wallet is the trading account. */
export function DepositBody({ onBusy, onClose }: { onBusy: (busy: boolean) => void; onClose: () => void }) {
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
      setBalances(FUNDING_SOURCES.map((s) => ({ ...s, raw: null, nativeRaw: null, amount: 0, usd: 0 })));
      setSourceId((id) => id ?? FUNDING_SOURCES[0].id);
      return;
    }
    let cancelled = false;
    const load = () =>
      loadSourceBalances(user).then((list) => {
        if (cancelled) return;
        // A network that didn't answer this time keeps its last known balance.
        setBalances((old) =>
          list.map((s) => {
            const last = old?.find((o) => o.id === s.id);
            return { ...s, raw: s.raw ?? last?.raw ?? null, nativeRaw: s.nativeRaw ?? last?.nativeRaw ?? null };
          }),
        );
        // Start on whatever the wallet holds most of.
        // With one balance, Robinhood USDG already counts as received.
        const fresh = ONE_BALANCE ? list.filter((s) => s.symbol !== "USDG" && s.usd >= 1) : [];
        const best = [...(fresh.length ? fresh : list)].sort((a, b) => b.usd - a.usd)[0];
        setSourceId((id) => id ?? (best && best.usd > 0 ? best.id : list[0].id));
      });
    setBalances(null);
    void load();
    const timer = window.setInterval(() => void load(), 8_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [user]);

  const source = balances?.find((s) => s.id === sourceId) ?? null;
  /** The dollar token of the same network, for the External rows. */
  const stable = source ? balances?.find((s) => s.chain.id === source.chain.id && !isNative(s)) : undefined;
  const gasSymbol = source?.chain.nativeCurrency.symbol ?? "ETH";
  const [copied, setCopied] = useState(false);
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
        .then((q) => {
          setQuote(q);
          setError(null);
        })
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

  // Three choices: USDG, USDC and ETH (Robinhood). Robinhood Chain has no
  // USDC, so USDC comes from whichever network the wallet holds most on.
  const options = useMemo(() => {
    const list = balances ?? [];
    const usdg = list.find((s) => s.symbol === "USDG");
    const eth = list.find((s) => s.symbol === "ETH" && s.chainName === "Robinhood");
    const usdcs = list.filter((s) => s.symbol === "USDC");
    const chosen = usdcs.find((s) => s.id === sourceId);
    const usdc =
      chosen ??
      [...usdcs].sort((a, b) => b.usd - a.usd).find((s) => s.usd > 0) ??
      usdcs.find((s) => s.chainName === "Arbitrum") ??
      usdcs[0];
    return [usdg, usdc, eth]
      .filter((s): s is SourceBalance => Boolean(s))
      .map((s) => ({
        token: label(s),
        text: s.symbol === "ETH" ? "ETH (Robinhood)" : s.symbol,
        icon: TOKEN_ICONS[s.symbol] ?? s.icon,
        note: s.symbol === "USDC" ? s.chainName : undefined,
      }));
  }, [balances, sourceId]);

  const problem = (() => {
    if (!user) return "Connect your wallet first.";
    if (!source || raw == null || raw === 0n) return null;
    if (source.raw != null && raw > source.raw) return `Not enough ${source.symbol} on ${source.chainName}.`;
    if (!quote) return null;
    if (quote.receive - (newAccount ? 1 : 0) < MIN_DEPOSIT_USD - 0.5) return `Add at least about ${usd(MIN_DEPOSIT_USD)}. Hyperliquid loses transfers under 5 USDC.`;
    // Gas, plus the amount itself when sending the native coin.
    if (source.nativeRaw != null && source.nativeRaw < quote.nativeNeeded) {
      return `You need a little ${gasSymbol} on ${source.chainName} to pay the network fee.`;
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

      setPhase({ kind: "work", text: "Confirm the transfer in your wallet…" });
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
      if (receipt.status !== "success") throw new Error("The transfer failed. Nothing was sent.");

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
      setPhase({ kind: "done", text: `≈ ${usdc(fresh.receive)} added to your ${ONE_BALANCE ? "balance" : "Hyperliquid account"}.` });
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
            <p className="is-up">Crypto received</p>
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
  const openFee = quote && newAccount && quote.route !== "Hyperliquid bridge" ? 1 : 0;
  return (
    <>
      <div className="fig-body">
        <AmountBox
          label="You receive"
          value={amount}
          onChange={working ? undefined : setAmount}
          token={source ? label(source) : "USDG"}
          tokenText={source ? (source.symbol === "ETH" ? "ETH (Robinhood)" : source.symbol) : "USDG"}
          icon={TOKEN_ICONS[source?.symbol ?? "USDG"]}
          options={options}
          onToken={(name) => {
            const next = balances?.find((s) => label(s) === name);
            if (next) {
              setSourceId(next.id);
              setAmount("");
            }
          }}
          hint={
            !user
              ? "Connect the wallet that holds the funds"
              : source?.raw != null
                ? `External ${fromRaw(source.raw, source.decimals, isNative(source) ? 6 : 2)} ${source.symbol}`
                : `External … ${source?.symbol ?? "USDG"}`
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
        {/* The same rows as the Private window; the price joins them once an
            amount is typed. */}
        <div className="fig-rows">
          <PopupRow label="Token">{source?.symbol ?? "USDG"}</PopupRow>
          <PopupRow label={`External ${stable?.symbol ?? "USDG"}`}>
            {stable?.raw == null ? "…" : fromRaw(stable.raw, stable.decimals, 2)}
          </PopupRow>
          <PopupRow label={`External ${gasSymbol}`}>
            {source?.nativeRaw == null ? "…" : fromRaw(source.nativeRaw, 18, 6)}
          </PopupRow>
          <PopupRow label="From">{user ? <span className="fig-addr">{short(user)}</span> : "Connected wallet"}</PopupRow>
          <PopupRow label="To">
            {user ? (
              <button
                type="button"
                className="fig-row-link"
                title="Copy the trading account address"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(user)
                    .then(() => setCopied(true))
                    .catch(() => undefined);
                }}
              >
                {copied ? "Copied" : "Trading account"}
              </button>
            ) : (
              "Trading account"
            )}
          </PopupRow>
          <PopupRow label="Network">
            {!source || source.chainName === "Robinhood" ? "Robinhood Chain" : source.chainName}
          </PopupRow>
          {quote ? (
            <>
              <PopupRow label="You receive approx.">{usdc(quote.receive - openFee)}</PopupRow>
              <PopupRow label={openFee ? "Fees, with $1 to open account" : "Fees"}>
                {usd(quote.feesUsd + quote.gasUsd + openFee)}
              </PopupRow>
              <PopupRow label="Time">{duration(quote.seconds)}</PopupRow>
            </>
          ) : null}
        </div>
        {working ? <p className="fig-progress">{phase.text}</p> : null}
      </div>
      {error || (user && problem) ? <p className="fig-error">{error ?? problem}</p> : null}
      <button
        type="button"
        className="fig-btn"
        disabled={working || quoting}
        onClick={() => {
          if (problem) setError(problem);
          else if (raw == null || raw === 0n) setError("Enter an amount.");
          else if (!quote) setError("Still getting the price. Try again in a moment.");
          else void run();
        }}
      >
        <span>{working ? "Receiving…" : "Receive"}</span>
      </button>
    </>
  );
}
