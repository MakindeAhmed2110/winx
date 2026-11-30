import { useEffect, useState } from "react";
import { formatUnits, getAddress, isAddress, parseUnits } from "viem";
import { usePublicClient, useWriteContract } from "wagmi";
import { useLiveMark } from "../../hooks/use-live-mark";
import type { MarketKey } from "../../hooks/useTradeDesk";
import { addresses, markets, robinhoodTestnet } from "../../lib/config";
import { useLinkedWallet } from "../../lib/operating-wallet";
import { demoAccount, demoActive } from "../../lib/demo-account";
import { Popup, PopupRow } from "../Popup";

const transferAbi = [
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

/** Figma writes addresses as 0xed5c...d586. */
const short = (address: string) => `${address.slice(0, 6)}...${address.slice(-4)}`;
const money = (value: number) =>
  value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Figma "Deposit popup" (469:28817), "Withdraw popup" (469:28894) and
 * "Swap popup" (469:28691). Deposit asks the testnet faucet for USDW to the
 * trading wallet; Withdraw sends USDW from the trading wallet to the
 * connected wallet or another address. Swap shows its Figma layout and a
 * live quote, but there is no swap venue yet, so its button stays disabled.
 */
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
  const publicClient = usePublicClient({ chainId: robinhoodTestnet.id });
  const { writeContractAsync } = useWriteContract();
  const linked = useLinkedWallet();
  const [amount, setAmount] = useState(mode === "withdraw" ? "" : "1000");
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

  const submit = async () => {
    if (!address) throw new Error("Connect a wallet first.");
    const clean = amount.endsWith(".") ? amount.slice(0, -1) : amount;
    if (!Number.isFinite(parsed) || parsed <= 0) throw new Error("Enter an amount.");
    if (mode === "deposit") {
      if (demoActive()) {
        demoAccount.deposit(parsed);
        setDone(`${clean} USDW was added to the demo trading account.`);
        onDone();
        return;
      }
      const res = await fetch("/api/faucet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address, amount: clean }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; amount?: string };
      if (!res.ok || !json.ok) throw new Error(json.error || "Deposit failed");
      setDone(`${json.amount ?? amount} USDW is on its way to your trading account.`);
      onDone();
      return;
    }
    if (!isAddress(destination)) throw new Error("Enter the wallet that should receive the USDW.");
    if (destination.toLowerCase() === address.toLowerCase()) {
      throw new Error("That is already the wallet holding this unshielded balance.");
    }
    if (parsed > unshielded + 1e-6) throw new Error("Amount is above your unshielded balance.");
    if (demoActive()) {
      demoAccount.withdraw(parsed);
      setDone(`Demo account: ${clean} USDW left for ${short(destination)}. Nothing was sent.`);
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
    setDone(`Sent ${formatUnits(units, 6)} USDW to ${short(destination)}.`);
    onDone();
  };

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await submit();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Transaction failed");
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Popup title={title} onClose={onClose}>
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
        <SwapBody unshielded={unshielded} />
      </Popup>
    );
  }

  const trading = address ? getAddress(address) : "";

  return (
    <Popup title={title} busy={busy} onClose={onClose}>
      <div className="fig-body">
        <AmountBox
          label="Amount"
          value={amount}
          onChange={setAmount}
          token="USDW"
          hint={
            mode === "deposit"
              ? `Wallet balance ${money(unshielded)} USDW`
              : `Available ${money(unshielded)} USDW`
          }
          onHint={
            mode === "withdraw"
              ? () => setAmount((Math.floor(unshielded * 100) / 100).toFixed(2))
              : undefined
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
              aria-label="Wallet that receives the USDW"
            />
          </label>
        ) : null}
        <div className="fig-rows">
          {mode === "deposit" ? (
            <>
              <PopupRow label="From">Testnet faucet</PopupRow>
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
                    {copied ? (
                      "Copied"
                    ) : (
                      <>
                        Trading account <span className="fig-addr">{short(trading)}</span>
                      </>
                    )}
                  </button>
                ) : (
                  "Trading account"
                )}
              </PopupRow>
              <PopupRow label="Network fee">Free</PopupRow>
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
              <PopupRow label="You receive approx.">{`${money(parsed)} USDW`}</PopupRow>
              <PopupRow label="Withdrawal fee">Gas only (ETH)</PopupRow>
            </>
          )}
        </div>
      </div>
      {error ? <p className="fig-error">{error}</p> : null}
      <button type="button" className="fig-btn" disabled={!address || busy} onClick={() => void run()}>
        <span>{busy ? (mode === "deposit" ? "Depositing…" : "Withdrawing…") : title}</span>
      </button>
    </Popup>
  );
}

/** Figma "Amount input": 84px box, label, value with the token, then a hint. */
function AmountBox({
  label,
  value,
  onChange,
  token,
  onToken,
  hint,
  onHint,
}: {
  label: string;
  value: string;
  /** Without it the value is read-only (Swap's Buy side). */
  onChange?: (value: string) => void;
  token: string;
  onToken?: () => void;
  hint: string;
  onHint?: () => void;
}) {
  const chip = (
    <>
      <span>{token}</span>
      <img src="/icons/caret-down-16.svg" alt="" width={16} height={16} />
    </>
  );
  return (
    <div className="fig-amount">
      <span className="fig-amount-label">{label}</span>
      <div className="fig-amount-row">
        <input
          value={value}
          readOnly={!onChange}
          inputMode="decimal"
          placeholder="0.00"
          aria-label={label}
          onChange={(event) => onChange?.(event.target.value.replace(/[^\d.]/g, ""))}
        />
        {onToken ? (
          <button type="button" className="fig-token" aria-label={`Change ${label.toLowerCase()} token`} onClick={onToken}>
            {chip}
          </button>
        ) : (
          <span className="fig-token">{chip}</span>
        )}
      </div>
      {onHint ? (
        <button type="button" className="fig-amount-hint" onClick={onHint}>
          {hint}
        </button>
      ) : (
        <span className="fig-amount-hint">{hint}</span>
      )}
    </div>
  );
}

/** Figma "Swap popup": Sell USDW, Buy a listed market's coin at the live mark. */
function SwapBody({ unshielded }: { unshielded: number }) {
  const [amount, setAmount] = useState("1000");
  const [buy, setBuy] = useState<MarketKey>("btc");
  const market = markets[buy];
  const px = useLiveMark(market.extendedMarket);
  const base = market.label.split("-")[0];
  const sell = Number(amount) || 0;
  const qty = px ? sell / px : 0;
  const keys = Object.keys(markets) as MarketKey[];

  return (
    <>
      <div className="fig-body">
        <div className="fig-swap">
          <AmountBox
            label="Sell"
            value={amount}
            onChange={setAmount}
            token="USDW"
            hint={`Balance ${money(unshielded)} USDW`}
          />
          <img className="fig-swap-icon" src="/icons/arrows-down-up-16.svg" alt="" width={16} height={16} />
          <AmountBox
            label="Buy"
            value={qty ? qty.toFixed(6) : "0"}
            token={base}
            onToken={() => setBuy((key) => keys[(keys.indexOf(key) + 1) % keys.length]!)}
            hint={`≈ ${money(sell)} USDW`}
          />
        </div>
        <div className="fig-rows">
          <PopupRow label="You receive approx.">{qty ? `${qty.toFixed(6)} ${base}` : "—"}</PopupRow>
          <PopupRow label="Estimated fee">—</PopupRow>
        </div>
      </div>
      <button type="button" className="fig-btn" disabled>
        <span>Coming soon</span>
      </button>
    </>
  );
}
