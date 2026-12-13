import { usePrivy, useWallets } from "@privy-io/react-auth";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  encodeFunctionData,
  formatEther,
  formatUnits,
  getAddress,
  isAddress,
  numberToHex,
  parseEther,
  parseUnits,
} from "viem";
import { useAccount, usePublicClient, useSwitchChain, useWriteContract } from "wagmi";
import { allowPrivyModal, blockPrivyModal } from "../../lib/dismiss-privy";
import { chainClient } from "../../lib/hyperliquid/funding";
import { useOperatingAddress } from "../../lib/operating-wallet";
import {
  parseEthInput,
  quoteEthToUsdw,
  USDW_SWAP,
  USDW_SWAP_GAS_ETH,
  usdwSwapAbi,
} from "../../lib/usdw-swap";
import { useLiveMark } from "../../hooks/use-live-mark";
import type { MarketKey } from "../../hooks/useTradeDesk";
import { addresses, ENGINE_MARKETS, markets, robinhoodTestnet } from "../../lib/config";
import {
  embeddedWalletAddress,
  externalWalletAddress,
  isEmbeddedWallet,
  useLinkedWallet,
  useTradingAddress,
} from "../../lib/operating-wallet";
import { demoAccount, demoActive } from "../../lib/demo-account";
import { Popup, PopupRow } from "../Popup";

const transferAbi = [
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ type: "uint256" }],
  },
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;

type Mode = "deposit" | "withdraw" | "swap";

type Eip1193 = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
};

type Injected = Eip1193 & {
  providers?: Injected[];
  selectedAddress?: string;
  isPrivy?: boolean;
};

/** The browser wallet for this address, skipping Privy's embedded provider. */
function injectedProvider(address: string): Eip1193 | undefined {
  const eth = (window as { ethereum?: Injected }).ethereum;
  if (!eth) return undefined;
  const list = eth.providers?.length ? eth.providers : [eth];
  const id = address.toLowerCase();
  return (
    list.find((provider) => provider.selectedAddress?.toLowerCase() === id) ??
    list.find((provider) => !provider.isPrivy) ??
    eth
  );
}

/** Figma writes addresses as 0xed5c...d586. */
const short = (address: string) => `${address.slice(0, 6)}...${address.slice(-4)}`;
const money = (value: number) =>
  value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Figma "Deposit" (910:60868), "Withdraw" (910:60870) and
 * "Swap" (910:60869). Deposit moves USDG or ETH from the linked external
 * wallet into the embedded trading wallet on Robinhood Chain. Withdraw
 * sends USDG from the trading wallet to the connected wallet or another address.
 */

/** Left in the external wallet so the deposit transfer can pay its own gas. */
const ETH_GAS_RESERVE = parseEther("0.00005");

type DepositToken = "USDG" | "ETH";

function ethText(wei: bigint) {
  const n = Number(formatEther(wei));
  if (!Number.isFinite(n)) return "0";
  return n.toLocaleString("en-US", { maximumFractionDigits: 6 });
}

/** Amount field text. No thousands separators, so it parses back to wei. */
function ethInput(wei: bigint) {
  return formatEther(wei).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}
export function PortfolioCashModal({
  mode,
  address,
  unshielded,
  onClose,
  onDone,
}: {
  mode: Mode;
  address: `0x${string}` | undefined;
  unshielded: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const { address: signer } = useAccount();
  const { user } = usePrivy();
  const { wallets } = useWallets();
  const publicClient = usePublicClient({ chainId: robinhoodTestnet.id });
  const { writeContractAsync } = useWriteContract();
  const linked = useLinkedWallet();
  const tradingWallet = useTradingAddress();
  const embedded = user ? embeddedWalletAddress(user) : undefined;
  const external = user ? externalWalletAddress(user) : undefined;
  // A connected wallet is the trading account. Email login deposits into its embedded wallet.
  const depositTo = external ?? embedded ?? tradingWallet ?? address;
  const source =
    mode === "deposit"
      ? [external, linked, signer].find(
          (item): item is `0x${string}` =>
            Boolean(item && depositTo && item.toLowerCase() !== depositTo.toLowerCase()),
        )
      : undefined;
  const [amount, setAmount] = useState("");
  const [depositToken, setDepositToken] = useState<DepositToken>("USDG");
  const [sourceUsdg, setSourceUsdg] = useState<bigint | null>(null);
  const [sourceEth, setSourceEth] = useState<bigint | null>(null);
  const [dest, setDest] = useState<"linked" | "other">(linked ? "linked" : "other");
  const [wallet, setWallet] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const destination = dest === "linked" && linked ? linked : wallet;
  const title = mode === "deposit" ? "Deposit" : mode === "withdraw" ? "Withdraw" : "Swap";
  const parsed = Number(amount.endsWith(".") ? amount.slice(0, -1) : amount) || 0;

  useEffect(() => {
    if (linked) setDest("linked");
  }, [linked]);

  useEffect(() => {
    if (mode !== "deposit" || !source || !publicClient || demoActive()) {
      setSourceUsdg(null);
      setSourceEth(null);
      return;
    }
    let cancelled = false;
    const load = async () => {
      try {
        const [usdg, eth] = await Promise.all([
          publicClient.readContract({
            address: addresses.usdw,
            abi: transferAbi,
            functionName: "balanceOf",
            args: [source],
          }),
          publicClient.getBalance({ address: source }),
        ]);
        if (cancelled) return;
        setSourceUsdg(usdg);
        setSourceEth(eth);
      } catch {
        if (!cancelled) {
          setSourceUsdg(null);
          setSourceEth(null);
        }
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 8_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [mode, source, publicClient]);

  const sourceBalance = depositToken === "ETH" ? sourceEth : sourceUsdg;
  const sourceLabel = source
    ? sourceBalance == null
      ? `External … ${depositToken}`
      : depositToken === "ETH"
        ? `External ${ethText(sourceBalance)} ETH`
        : `External ${money(Number(formatUnits(sourceBalance, 6)))} USDG`
    : "Connect the wallet that holds the funds";

  const fillSource = () => {
    if (sourceBalance == null || sourceBalance <= 0n) return;
    if (depositToken === "ETH") {
      if (sourceBalance <= ETH_GAS_RESERVE) return;
      setAmount(ethInput(sourceBalance - ETH_GAS_RESERVE));
      return;
    }
    const usd = Number(formatUnits(sourceBalance, 6));
    setAmount((Math.floor(usd * 100) / 100).toFixed(2));
  };

  const sendFromSource = async (to: `0x${string}`, token: DepositToken, clean: string) => {
    const from = source;
    if (!from) throw new Error("Connect the wallet that holds the funds.");
    const wallet =
      wallets.find(
        (item) => item.address.toLowerCase() === from.toLowerCase() && !isEmbeddedWallet(item),
      ) ?? wallets.find((item) => item.address.toLowerCase() === from.toLowerCase());
    const injected = injectedProvider(from);
    const provider = (wallet ? await wallet.getEthereumProvider() : injected) as Eip1193 | undefined;
    if (!provider?.request) {
      throw new Error("Open the connected wallet and click Deposit again.");
    }
    allowPrivyModal();
    try {
      // Opens the connected wallet. If it is already unlocked this returns at once
      // and the transfer request below is the confirmation.
      const accounts = (await provider.request({ method: "eth_requestAccounts" }).catch(() => null)) as
        | string[]
        | null;
      if (accounts && !accounts.some((item) => item.toLowerCase() === from.toLowerCase())) {
        throw new Error(`Switch the wallet to ${short(from)}, then click Deposit again.`);
      }
      const current = await provider.request({ method: "eth_chainId" }).catch(() => null);
      const wanted = numberToHex(robinhoodTestnet.id);
      let sameChain = false;
      try {
        sameChain = current != null && BigInt(current as string) === BigInt(wanted);
      } catch {
        sameChain = false;
      }
      if (!sameChain) {
        try {
          await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: wanted }] });
        } catch (e) {
          const code = (e as { code?: number }).code;
          if (code === 4001) throw e;
          if (code === 4902) {
            await provider.request({
              method: "wallet_addEthereumChain",
              params: [
                {
                  chainId: wanted,
                  chainName: robinhoodTestnet.name,
                  nativeCurrency: robinhoodTestnet.nativeCurrency,
                  rpcUrls: [...robinhoodTestnet.rpcUrls.default.http],
                  blockExplorerUrls: [robinhoodTestnet.blockExplorers.default.url],
                },
              ],
            });
          }
        }
      }
      if (token === "ETH") {
        return (await provider.request({
          method: "eth_sendTransaction",
          params: [{ from, to, value: numberToHex(parseEther(clean)) }],
        })) as `0x${string}`;
      }
      const data = encodeFunctionData({
        abi: transferAbi,
        functionName: "transfer",
        args: [to, parseUnits(clean, 6)],
      });
      return (await provider.request({
        method: "eth_sendTransaction",
        params: [{ from, to: addresses.usdw, data }],
      })) as `0x${string}`;
    } finally {
      blockPrivyModal();
    }
  };

  const submit = async () => {
    if (mode !== "deposit" && !address) throw new Error("Connect a wallet first.");
    if (mode === "deposit" && !depositTo) throw new Error("Trading account is not ready yet.");
    const clean = amount.endsWith(".") ? amount.slice(0, -1) : amount;
    if (!Number.isFinite(parsed) || parsed <= 0) throw new Error("Enter an amount.");
    if (mode === "deposit") {
      if (demoActive()) {
        demoAccount.deposit(parsed);
        setDone(`${clean} USDG was added to the demo trading account.`);
        onDone();
        return;
      }
      if (!depositTo) throw new Error("Trading account is not ready yet.");
      if (external && depositTo.toLowerCase() === external.toLowerCase()) {
        setDone("This connected wallet is the trading account. USDG already in it is what the order uses.");
        return;
      }
      if (!source) throw new Error("Connect the wallet that holds the USDG, then click Deposit again.");
      if (!publicClient) throw new Error("RPC not ready. Refresh and try again.");
      if (depositToken === "ETH") {
        const value = parseEther(clean);
        if (sourceEth != null && value + ETH_GAS_RESERVE > sourceEth) {
          throw new Error("That uses the external wallet's ETH. Leave a little for gas.");
        }
      } else {
        const units = parseUnits(clean, 6);
        if (sourceUsdg != null && units > sourceUsdg) {
          throw new Error("Amount is above the external wallet's USDG.");
        }
      }
      const hash = await sendFromSource(depositTo, depositToken, clean);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status === "reverted") throw new Error("Deposit reverted.");
      const sent = depositToken === "ETH" ? `${clean} ETH` : `${formatUnits(parseUnits(clean, 6), 6)} USDG`;
      setDone(`Sent ${sent} to the trading account.`);
      onDone();
      return;
    }
    if (!address) throw new Error("Connect a wallet first.");
    if (!isAddress(destination)) throw new Error("Enter the wallet that should receive the USDG.");
    if (destination.toLowerCase() === address.toLowerCase()) {
      throw new Error("That is already the wallet holding this unshielded balance.");
    }
    if (parsed > unshielded + 1e-6) throw new Error("Amount is above your unshielded balance.");
    if (demoActive()) {
      demoAccount.withdraw(parsed);
      setDone(`Demo account: ${clean} USDG left for ${short(destination)}. Nothing was sent.`);
      onDone();
      return;
    }
    if (!publicClient) throw new Error("RPC not ready. Refresh and try again.");
    const units = parseUnits(clean, 6);
    const hash = await writeContractAsync({
      address: addresses.usdw,
      abi: transferAbi,
      functionName: "transfer",
      args: [destination, units],
      chainId: robinhoodTestnet.id,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status === "reverted") throw new Error("Withdraw reverted.");
    setDone(`Sent ${formatUnits(units, 6)} USDG to ${short(destination)}.`);
    onDone();
  };

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await submit();
    } catch (e) {
      const text = e instanceof Error ? e.message : "Transaction failed";
      setError(
        /user rejected|denied|rejected the request/i.test(text)
          ? "Cancelled in the wallet."
          : text.split("\n")[0].slice(0, 220),
      );
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Popup title={title} soft onClose={onClose}>
        <div className="fig-note">
          <p>{done}</p>
        </div>
        <button type="button" className="fig-btn" onClick={onClose}>
          <span>Done</span>
        </button>
      </Popup>
    );
  }

  if (mode === "swap") {
    return (
      <Popup title={title} soft onClose={onClose}>
        <SwapBody unshielded={unshielded} onClose={onClose} />
      </Popup>
    );
  }

  const trading = depositTo ? getAddress(depositTo) : "";

  return (
    <Popup title={title} busy={busy} soft onClose={onClose}>
      <div className="fig-body">
        <AmountBox
          label={mode === "deposit" ? "You deposit" : "You withdraw"}
          value={amount}
          onChange={setAmount}
          token={mode === "deposit" ? depositToken : "USDG"}
          icon={mode === "deposit" && depositToken === "ETH" ? "/assets/eth.svg" : "/assets/usdg.png"}
          options={mode === "deposit" ? DEPOSIT_OPTIONS : CASH_OPTIONS}
          onToken={
            mode === "deposit"
              ? (token) => {
                  if (token !== "USDG" && token !== "ETH") return;
                  setDepositToken(token);
                  setAmount("");
                }
              : undefined
          }
          hint={mode === "deposit" ? sourceLabel : `Available ${money(unshielded)} USDG`}
          onHint={
            mode === "deposit"
              ? sourceBalance != null && sourceBalance > 0n
                ? fillSource
                : undefined
              : () => setAmount((Math.floor(unshielded * 100) / 100).toFixed(2))
          }
        />
        {mode === "withdraw" && (dest === "other" || !linked) ? (
          <label className="fig-field">
            <span>Wallet</span>
            <input
              value={wallet}
              onChange={(event) => setWallet(event.target.value.trim())}
              placeholder="0x…"
              spellCheck={false}
              aria-label="Wallet that receives the USDG"
            />
          </label>
        ) : null}
        <div className="fig-rows">
          {mode === "deposit" ? (
            <>
              <PopupRow label="Token">{depositToken}</PopupRow>
              <PopupRow label="External USDG">
                {sourceUsdg == null ? "…" : money(Number(formatUnits(sourceUsdg, 6)))}
              </PopupRow>
              <PopupRow label="External ETH">
                {sourceEth == null ? "…" : ethText(sourceEth)}
              </PopupRow>
              <PopupRow label="Deposit from">
                {source ? <span className="fig-addr">{short(source)}</span> : "Connected wallet"}
              </PopupRow>
              <PopupRow label="Deposit to">
                {trading ? (
                  <button
                    type="button"
                    className="fig-row-link"
                    title="Copy the trading account address"
                    onClick={() => {
                      void navigator.clipboard
                        ?.writeText(trading)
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
              <PopupRow label="Network">Robinhood Chain</PopupRow>
            </>
          ) : (
            <>
              <PopupRow label="To wallet">
                {linked ? (
                  <button
                    type="button"
                    className="fig-row-link"
                    onClick={() => setDest((d) => (d === "linked" ? "other" : "linked"))}
                  >
                    {dest === "linked" ? <span className="fig-addr">{short(linked)}</span> : "Another wallet"}
                  </button>
                ) : isAddress(wallet) ? (
                  <span className="fig-addr">{short(wallet)}</span>
                ) : (
                  "—"
                )}
              </PopupRow>
              <PopupRow label="You receive approx.">{`${money(parsed)} USDG`}</PopupRow>
              <PopupRow label="Withdrawal fee">Gas only (ETH)</PopupRow>
            </>
          )}
        </div>
      </div>
      {error ? <p className="fig-error">{error}</p> : null}
      <button
        type="button"
        className="fig-btn"
        disabled={busy || (mode !== "deposit" && !address)}
        onClick={() => void run()}
      >
        <span>{busy ? (mode === "deposit" ? "Depositing…" : "Withdrawing…") : title}</span>
      </button>
    </Popup>
  );
}

const USDG_ICON = "/assets/usdg.png";

export type TokenOption = { token: string; icon: string; soon?: boolean };

const COIN_OPTIONS: TokenOption[] = ENGINE_MARKETS.map((key) => ({
  token: markets[key].label.split("-")[0]!,
  icon: markets[key].icon,
}));

/** Withdraw stays on USDG. Deposit can move USDG or ETH into the trading wallet. */
const CASH_OPTIONS: TokenOption[] = [{ token: "USDG", icon: USDG_ICON }];
const DEPOSIT_OPTIONS: TokenOption[] = [
  { token: "USDG", icon: USDG_ICON },
  { token: "ETH", icon: "/assets/eth.svg" },
];

/**
 * Figma "Token" chip: white 10%, 40px tall, the 24px logo, the symbol and a
 * caret. It opens a token list under it. The list is portalled so the Swap
 * box's overflow and the popup's scroll don't clip it, and sits above the
 * popup (z 80).
 */
function TokenChip({
  token,
  icon,
  label,
  options,
  onSelect,
}: {
  token: string;
  icon: string;
  label: string;
  options: TokenOption[];
  onSelect?: (token: string) => void;
}) {
  const chipRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<{ left: number; top: number; width: number } | null>(null);
  const menuId = useId();
  const single = options.length < 2;

  useEffect(() => {
    if (!open) return;
    const place = () => {
      const box = chipRef.current?.getBoundingClientRect();
      if (box) setRect({ left: box.left, top: box.bottom + 6, width: box.width });
    };
    place();
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (chipRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    // Capture, so Escape closes the list without also closing the popup.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      setOpen(false);
      chipRef.current?.focus();
    };
    const onScroll = (event: Event) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open]);

  if (single) {
    return (
      <span className="fig-token" aria-label={`${label}: ${token}`}>
        <span className="fig-token-name">
          <img src={icon} alt="" width={24} height={24} />
          <span>{token}</span>
        </span>
      </span>
    );
  }

  return (
    <>
      <button
        ref={chipRef}
        type="button"
        className={`fig-token ${open ? "is-open" : ""}`}
        aria-label={`${label}: ${token}. Change token`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="fig-token-name">
          <img src={icon} alt="" width={24} height={24} />
          <span>{token}</span>
        </span>
        <img className="fig-token-caret" src="/icons/caret-down-16.svg" alt="" width={16} height={16} />
      </button>
      {open && rect
        ? createPortal(
            <div
              ref={menuRef}
              id={menuId}
              role="listbox"
              aria-label={`${label} token`}
              className="fig-token-menu"
              style={{ left: rect.left, top: rect.top, minWidth: Math.max(rect.width, 160) }}
            >
              {options.map((option) => {
                const selected = option.token === token;
                return (
                  <button
                    key={option.token}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    disabled={option.soon}
                    className={`fig-token-option ${selected ? "is-selected" : ""}`}
                    onClick={() => {
                      setOpen(false);
                      chipRef.current?.focus();
                      if (!selected) onSelect?.(option.token);
                    }}
                  >
                    <span className="fig-token-name">
                      <img src={option.icon} alt="" width={24} height={24} />
                      <span>{option.token}</span>
                    </span>
                    {option.soon ? (
                      <span className="fig-token-soon">Soon</span>
                    ) : selected ? (
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
                        <path d="M3 8.5l3 3 7-7" stroke="#fff" strokeWidth="1.5" />
                      </svg>
                    ) : null}
                  </button>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/**
 * Figma amount box (Deposit 896:60757): 20px padding, the label and balance
 * on top, then the token chip and the amount 16px below.
 */
export function AmountBox({
  label,
  value,
  onChange,
  token,
  icon,
  options = CASH_OPTIONS,
  onToken,
  hint,
  onHint,
  className = "",
  children,
}: {
  label: string;
  value: string;
  /** Without it the value is read-only (Swap's receive side). */
  onChange?: (value: string) => void;
  token: string;
  icon: string;
  options?: TokenOption[];
  onToken?: (token: string) => void;
  hint: string;
  onHint?: () => void;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div className={`fig-amount ${className}`}>
      {children}
      <div className="fig-amount-head">
        <span className="fig-amount-label">{label}</span>
        {onHint ? (
          <button type="button" className="fig-amount-hint" onClick={onHint}>
            {hint}
          </button>
        ) : (
          <span className="fig-amount-hint">{hint}</span>
        )}
      </div>
      <div className="fig-amount-row">
        <TokenChip token={token} icon={icon} label={label} options={options} onSelect={onToken} />
        <input
          value={value}
          readOnly={!onChange}
          inputMode="decimal"
          placeholder="0.00"
          aria-label={label}
          onChange={(event) => onChange?.(event.target.value.replace(/[^\d.]/g, ""))}
        />
      </div>
    </div>
  );
}

/**
 * Sends USDG or ETH from the email embedded account to the connected wallet.
 * The embedded wallet signs. Trading stays on the connected wallet.
 */
export function EmbeddedSendModal({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: () => void;
}) {
  const { user } = usePrivy();
  const { wallets } = useWallets();
  const publicClient = usePublicClient({ chainId: robinhoodTestnet.id });
  const from = user ? embeddedWalletAddress(user) : undefined;
  const to = user ? externalWalletAddress(user) : undefined;
  const [token, setToken] = useState<DepositToken>("USDG");
  const [amount, setAmount] = useState("");
  const [usdg, setUsdg] = useState<bigint | null>(null);
  const [eth, setEth] = useState<bigint | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const parsed = Number(amount.endsWith(".") ? amount.slice(0, -1) : amount) || 0;
  const balance = token === "ETH" ? eth : usdg;

  useEffect(() => {
    if (!from || !publicClient) return;
    let cancelled = false;
    const load = async () => {
      try {
        const [usdgBal, ethBal] = await Promise.all([
          publicClient.readContract({
            address: addresses.usdw,
            abi: transferAbi,
            functionName: "balanceOf",
            args: [from],
          }),
          publicClient.getBalance({ address: from }),
        ]);
        if (cancelled) return;
        setUsdg(usdgBal);
        setEth(ethBal);
      } catch {
        if (!cancelled) {
          setUsdg(null);
          setEth(null);
        }
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 8_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [from, publicClient]);

  const hint =
    balance == null
      ? "Embedded balance …"
      : token === "ETH"
        ? `Embedded ${ethText(balance)} ETH`
        : `Embedded ${money(Number(formatUnits(balance, 6)))} USDG`;

  const fillMax = () => {
    if (balance == null || balance <= 0n) return;
    if (token === "ETH") {
      if (balance <= ETH_GAS_RESERVE) return;
      setAmount(ethInput(balance - ETH_GAS_RESERVE));
      return;
    }
    const usd = Number(formatUnits(balance, 6));
    setAmount((Math.floor(usd * 100) / 100).toFixed(2));
  };

  const submit = async () => {
    if (!from || !to) throw new Error("Connect the wallet that should receive the funds.");
    const clean = amount.endsWith(".") ? amount.slice(0, -1) : amount;
    if (!Number.isFinite(parsed) || parsed <= 0) throw new Error("Enter an amount.");
    if (!publicClient) throw new Error("RPC not ready. Refresh and try again.");
    if (token === "ETH") {
      const value = parseEther(clean);
      if (eth != null && value + ETH_GAS_RESERVE > eth) {
        throw new Error("Leave a little ETH in the embedded account for gas.");
      }
    } else if (usdg != null && parseUnits(clean, 6) > usdg) {
      throw new Error("Amount is above the embedded account's USDG.");
    }

    const wallet = wallets.find(
      (item) => item.address.toLowerCase() === from.toLowerCase() && isEmbeddedWallet(item),
    );
    const provider = (wallet ? await wallet.getEthereumProvider() : undefined) as Eip1193 | undefined;
    if (!provider?.request) {
      throw new Error("The embedded account is not ready. Refresh and try again.");
    }

    allowPrivyModal();
    try {
      const wanted = numberToHex(robinhoodTestnet.id);
      const current = await provider.request({ method: "eth_chainId" }).catch(() => null);
      let sameChain = false;
      try {
        sameChain = current != null && BigInt(current as string) === BigInt(wanted);
      } catch {
        sameChain = false;
      }
      if (!sameChain) {
        await provider.request({
          method: "wallet_switchEthereumChain",
          params: [{ chainId: wanted }],
        });
      }

      const block = await publicClient.getBlock();
      const base = block.baseFeePerGas ?? 20_000_000n;
      const maxPriorityFeePerGas = 50_000_000n;
      const maxFeePerGas = base * 2n + maxPriorityFeePerGas;
      const gas = token === "ETH" ? 21_000n : 80_000n;
      const tx: Record<string, string> = {
        from,
        to: token === "ETH" ? to : addresses.usdw,
        value: token === "ETH" ? numberToHex(parseEther(clean)) : "0x0",
        gas: numberToHex(gas),
        maxFeePerGas: numberToHex(maxFeePerGas),
        maxPriorityFeePerGas: numberToHex(maxPriorityFeePerGas),
      };
      if (token === "USDG") {
        tx.data = encodeFunctionData({
          abi: transferAbi,
          functionName: "transfer",
          args: [to, parseUnits(clean, 6)],
        });
      }
      const hash = (await provider.request({
        method: "eth_sendTransaction",
        params: [tx],
      })) as `0x${string}`;
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status === "reverted") throw new Error("Send reverted.");
      const sent = token === "ETH" ? `${clean} ETH` : `${formatUnits(parseUnits(clean, 6), 6)} USDG`;
      setDone(`Sent ${sent} from the embedded account to ${short(to)}.`);
      onDone();
    } finally {
      blockPrivyModal();
    }
  };

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await submit();
    } catch (e) {
      const text = e instanceof Error ? e.message : "Transaction failed";
      setError(
        /user rejected|denied|rejected the request/i.test(text)
          ? "Cancelled in the wallet."
          : text.split("\n")[0].slice(0, 220),
      );
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Popup title="Send" soft onClose={onClose}>
        <div className="fig-note">
          <p>{done}</p>
        </div>
        <button type="button" className="fig-btn" onClick={onClose}>
          <span>Done</span>
        </button>
      </Popup>
    );
  }

  return (
    <Popup title="Send" busy={busy} soft onClose={onClose}>
      <div className="fig-body">
        <AmountBox
          label="You send"
          value={amount}
          onChange={setAmount}
          token={token}
          icon={token === "ETH" ? "/assets/eth.svg" : "/assets/usdg.png"}
          options={DEPOSIT_OPTIONS}
          onToken={(next) => {
            if (next !== "USDG" && next !== "ETH") return;
            setToken(next);
            setAmount("");
          }}
          hint={hint}
          onHint={balance != null && balance > 0n ? fillMax : undefined}
        />
        <div className="fig-rows">
          <PopupRow label="From">
            {from ? <span className="fig-addr">{short(from)}</span> : "Embedded account"}
          </PopupRow>
          <PopupRow label="To">
            {to ? <span className="fig-addr">{short(to)}</span> : "Connected wallet"}
          </PopupRow>
          <PopupRow label="Embedded USDG">
            {usdg == null ? "…" : money(Number(formatUnits(usdg, 6)))}
          </PopupRow>
          <PopupRow label="Embedded ETH">{eth == null ? "…" : ethText(eth)}</PopupRow>
          <PopupRow label="Network">Robinhood Chain</PopupRow>
        </div>
      </div>
      {error ? <p className="fig-error">{error}</p> : null}
      <button type="button" className="fig-btn" disabled={busy || !from || !to} onClick={() => void run()}>
        <span>{busy ? "Sending…" : "Send"}</span>
      </button>
    </Popup>
  );
}

/** How long the swap button's flip animation runs (ms). */
const SWAP_MS = 480;

/**
 * Figma "Swap" (894:62136): You pay and You receive in one box, split by two
 * dividers around the round flip button, with a lavender glow under it.
 * Private side, centred on USDG: ETH → USDG is the Winx pool. Other pairs
 * have no venue yet, so the button says Coming soon.
 */
/**
 * The swap popups' flip motion. Toggle `flipped` on each swap of the two
 * sides; `midSwap` stays true until the boxes cross halfway, so each box can
 * keep the text it started with until then. Put `swapRef` on `.fig-swap` and
 * `flipIcon` on the flip button's icon.
 */
export function useSwapMotion(flipped: boolean) {
  const [shownFlipped, setShownFlipped] = useState(flipped);
  useEffect(() => {
    if (shownFlipped === flipped) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => setShownFlipped(flipped), reduce ? 0 : SWAP_MS / 2);
    return () => window.clearTimeout(timer);
  }, [flipped, shownFlipped]);

  // When the sides swap, each box's contents slide from the other box's
  // place to their own, blurring on the way, so the two visibly trade places.
  // Meanwhile the track holding both is masked as in Figma's "Gradient Mask"
  // (911:161070): solid at the top and bottom, see-through at the seam.
  const swapRef = useRef<HTMLDivElement>(null);
  const flipIcon = useRef<HTMLImageElement>(null);
  const lastFlipped = useRef(flipped);
  useLayoutEffect(() => {
    if (lastFlipped.current === flipped) return;
    lastFlipped.current = flipped;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const track = swapRef.current?.querySelector<HTMLElement>(".fig-swap-track");
    const boxes = track?.querySelectorAll<HTMLElement>(":scope > .fig-amount");
    if (!track || !boxes || boxes.length !== 2) return;
    const [top, bottom] = boxes;
    const distance = bottom.offsetTop - top.offsetTop;
    const timing = { duration: SWAP_MS, easing: "cubic-bezier(0.65, 0, 0.35, 1)" };
    const slide = (el: HTMLElement, from: number) =>
      el.animate(
        [
          { transform: `translateY(${from}px)`, filter: "blur(0px)" },
          { filter: "blur(6px)", offset: 0.5 },
          { transform: "translateY(0)", filter: "blur(0px)" },
        ],
        timing,
      );
    slide(top, distance);
    slide(bottom, -distance);
    // The mask eases in, holds while the boxes cross the seam, and eases out,
    // and is taken off at rest so it never clips the token menus.
    track.classList.add("is-swapping");
    const mask = track.animate(
      [
        { "--swap-mask": 0 },
        { "--swap-mask": 1, offset: 0.3 },
        { "--swap-mask": 1, offset: 0.7 },
        { "--swap-mask": 0 },
      ],
      { duration: timing.duration },
    );
    const unmask = () => {
      if (!track.getAnimations().some((a) => a !== mask && a.playState === "running")) {
        track.classList.remove("is-swapping");
      }
    };
    mask.onfinish = unmask;
    mask.oncancel = unmask;
    flipIcon.current?.animate([{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }], {
      duration: SWAP_MS,
      easing: "cubic-bezier(0.65, 0, 0.35, 1)",
    });
  }, [flipped]);

  return { swapRef, flipIcon, midSwap: shownFlipped !== flipped };
}

function SwapBody({ unshielded, onClose }: { unshielded: number; onClose: () => void }) {
  const user = useOperatingAddress();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const publicClient = usePublicClient({ chainId: robinhoodTestnet.id });
  const [amount, setAmount] = useState("");
  const [ethBal, setEthBal] = useState(0);
  const [quoted, setQuoted] = useState(0n);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  type Pair = { pay: string; get: string };
  const [pair, setPair] = useState<Pair>({ pay: "ETH", get: "USDG" });
  /** Toggles on each animated swap of the two sides (the flip button, or
   * picking the token the other box already has). */
  const [flipped, setFlipped] = useState(false);
  const [shownPair, setShownPair] = useState<Pair>(pair);
  const btcPx = useLiveMark(markets.btc.extendedMarket);
  const ethPx = useLiveMark(markets.eth.extendedMarket);
  const marks: Partial<Record<MarketKey, number | null>> = { btc: btcPx, eth: ethPx };
  const pay = Number(amount) || 0;
  const keys = [...ENGINE_MARKETS];
  const keyOf = (token: string) => keys.find((key) => markets[key].label.startsWith(`${token}-`));
  const priceOf = (token: string) => {
    const key = keyOf(token);
    return key ? marks[key] : 1;
  };
  const options: TokenOption[] = [{ token: "USDG", icon: USDG_ICON }, ...COIN_OPTIONS];
  const iconOf = (token: string) => options.find((o) => o.token === token)?.icon ?? USDG_ICON;

  const swapSides = () => {
    // What the boxes show until they cross halfway through the slide.
    setShownPair(pair);
    setPair((p) => ({ pay: p.get, get: p.pay }));
    setFlipped((f) => !f);
  };
  // Picking the token the other box already has trades the two sides, with
  // the swap animation. Any other token just replaces this side, in place.
  const pick = (side: keyof Pair) => (token: string) => {
    const other = side === "pay" ? pair.get : pair.pay;
    if (token === other) swapSides();
    else setPair((p) => ({ ...p, [side]: token }));
  };
  const paySide = { token: pair.pay, icon: iconOf(pair.pay), options, onToken: pick("pay") };
  const getSide = { token: pair.get, icon: iconOf(pair.get), options, onToken: pick("get") };

  // The words and numbers in each box (label, balance, amount) and the
  // You receive approx. row switch halfway through the swap, when the boxes
  // cross; until then each box keeps the text it had where it started.
  const { swapRef, flipIcon, midSwap } = useSwapMotion(flipped);
  const ethToUsdg = pair.pay === "ETH" && pair.get === "USDG";
  const hintFor = (token: string) =>
    token === "USDG"
      ? `Balance ${money(unshielded)} USDG`
      : token === "ETH"
        ? `Balance ${ethBal.toFixed(6)} ETH`
        : `Balance 0.0000 ${token}`;
  const textFor = (side: "pay" | "receive", p: Pair) => {
    const payPx = priceOf(p.pay);
    const getPx = priceOf(p.get);
    const pool = p.pay === "ETH" && p.get === "USDG";
    const got = pool ? Number(quoted) / 1e6 : payPx && getPx ? (pay * payPx) / getPx : 0;
    return side === "pay"
      ? { label: "You pay", value: amount, hint: hintFor(p.pay) }
      : {
          label: "You receive",
          value: got ? (p.get === "USDG" ? money(got) : got.toFixed(6)) : "0",
          hint: hintFor(p.get),
        };
  };
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const load = () =>
      chainClient(robinhoodTestnet)
        .getBalance({ address: user })
        .then((bal) => {
          if (!cancelled) setEthBal(Number(formatEther(bal)));
        })
        .catch(() => undefined);
    void load();
    const timer = window.setInterval(() => void load(), 8_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [user]);
  useEffect(() => {
    if (!ethToUsdg) return;
    const wei = parseEthInput(amount);
    if (!wei || wei <= 0n) {
      setQuoted(0n);
      return;
    }
    let cancelled = false;
    quoteEthToUsdw(wei)
      .then((out) => {
        if (!cancelled) setQuoted(out);
      })
      .catch(() => {
        if (!cancelled) setQuoted(0n);
      });
    return () => {
      cancelled = true;
    };
  }, [ethToUsdg, amount]);
  const wei = parseEthInput(amount);
  const problem = !ethToUsdg
    ? null
    : !user
      ? "Connect your wallet first."
      : !wei || wei <= 0n
        ? null
        : pay + USDW_SWAP_GAS_ETH > ethBal + 1e-12
          ? `Not enough ETH on ${robinhoodTestnet.name}. Leave a little for gas.`
          : quoted === 0n
            ? "Amount is too small."
            : null;
  const run = async () => {
    if (!user || !ethToUsdg || !wei || wei <= 0n || problem) return;
    setBusy(true);
    setError(null);
    allowPrivyModal();
    try {
      await switchChainAsync({ chainId: robinhoodTestnet.id });
      const fresh = await quoteEthToUsdw(wei);
      if (fresh <= 0n) throw new Error("Amount is too small.");
      const hash = await writeContractAsync({
        address: USDW_SWAP,
        abi: usdwSwapAbi,
        functionName: "swap",
        value: wei,
        chainId: robinhoodTestnet.id,
      });
      if (publicClient) {
        const receipt = await publicClient.waitForTransactionReceipt({ hash });
        if (receipt.status === "reverted") throw new Error("Swap reverted. Nothing was taken.");
      }
      setDone(`Swapped ${amount} ETH for ${money(Number(fresh) / 1e6)} USDG.`);
    } catch (e) {
      const text = e instanceof Error ? e.message : "Swap failed";
      setError(/user rejected|denied|rejected the request/i.test(text) ? "Cancelled in the wallet." : text.split("\n")[0].slice(0, 220));
    } finally {
      blockPrivyModal();
      setBusy(false);
    }
  };
  // Before the halfway point the boxes still show the sides they started as.
  const before: Pair = midSwap ? shownPair : pair;
  const topText = midSwap ? textFor("receive", before) : textFor("pay", pair);
  const bottomText = midSwap ? textFor("pay", before) : textFor("receive", pair);
  const shownGot = textFor("receive", before);
  const shownGetToken = before.get;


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

  return (
    <>
      <div className="fig-body">
        <div ref={swapRef} className="fig-swap">
          <div className="fig-swap-track">
            <AmountBox
              {...paySide}
              label={topText.label}
              value={topText.value}
              onChange={midSwap || busy ? undefined : setAmount}
              hint={topText.hint}
              onHint={
                !midSwap && ethToUsdg && ethBal > USDW_SWAP_GAS_ETH && !busy
                  ? () => setAmount((Math.floor((ethBal - USDW_SWAP_GAS_ETH) * 1e6) / 1e6).toFixed(6))
                  : undefined
              }
            />
            <div className="fig-swap-divider" aria-hidden>
              <span />
              <span />
            </div>
            <AmountBox
              className="is-receive"
              {...getSide}
              label={bottomText.label}
              value={bottomText.value}
              hint={bottomText.hint}
            />
          </div>
          {/* The glow belongs to the box, not to a side: it stays put while
              the two amount boxes slide past each other. */}
          <span className="fig-swap-glow" aria-hidden />
          <button
            type="button"
            className="fig-swap-flip"
            aria-label="Swap pay and receive"
            onClick={swapSides}
            disabled={busy}
          >
            <img ref={flipIcon} src="/icons/arrows-clockwise-16.svg" alt="" width={16} height={16} />
          </button>
        </div>
        <div className="fig-rows">
          <PopupRow label="You receive approx.">
            {shownGot.value !== "0" ? `${shownGot.value} ${shownGetToken}` : "—"}
          </PopupRow>
          <PopupRow label="Order routing">{ethToUsdg ? `Winx pool · ${robinhoodTestnet.name}` : "—"}</PopupRow>
          <PopupRow label="Estimated fee">{ethToUsdg ? "Gas only" : "—"}</PopupRow>
          <PopupRow label="Slippage">{ethToUsdg ? "None — pool price" : "—"}</PopupRow>
        </div>
      </div>
      {error || (ethToUsdg && problem) ? <p className="fig-error">{error ?? problem}</p> : null}
      <button
        type="button"
        className="fig-btn"
        disabled={!ethToUsdg || busy || !wei || Boolean(problem)}
        onClick={() => void run()}
      >
        <span>{busy ? "Swapping…" : ethToUsdg ? (pay > 0 ? `Swap ${amount} ETH for USDG` : "Enter an amount") : "Coming soon"}</span>
      </button>
    </>
  );
}
