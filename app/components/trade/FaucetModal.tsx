/** RETIRED (2026-12-15): Winx runs on mainnet only and no longer uses the faucet. Kept for reference; do not add it back to a screen. */
import { useCallback, useEffect, useState } from "react";
import { Popup, PopupRow } from "../Popup";
import { explorerTx } from "../../lib/config";
import { DEMO_ADDRESS, demoAccount, demoActive } from "../../lib/demo-account";
import { useOperatingAddress } from "../../lib/operating-wallet";

type FaucetStatus = {
  available: boolean;
  amount?: string;
  ethAmount?: string;
  nextClaimAt?: number | null;
  retryInMs?: number;
  gasOnly?: boolean;
  error?: string;
};

type ClaimResult = {
  ok?: boolean;
  amount?: string;
  ethAmount?: string;
  txHash?: string;
  ethTxHash?: string;
  nextClaimAt?: number;
  error?: string;
  retryInMs?: number;
};

function formatCountdown(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${m.toString().padStart(2, "0")}m ${s.toString().padStart(2, "0")}s`;
  return `${m}m ${s.toString().padStart(2, "0")}s`;
}

function shortAddr(addr: string) {
  return `${addr.slice(0, 6)}…${addr.slice(-4)}`;
}

export function FaucetModal({
  open,
  onClose,
  onClaimed,
}: {
  open: boolean;
  onClose: () => void;
  onClaimed?: () => void;
}) {
  const operating = useOperatingAddress();
  // Demo account (?demo=1): claims top up the pretend account; nothing is sent.
  const demoOn = demoActive();
  const address = demoOn ? DEMO_ADDRESS : operating;
  const [status, setStatus] = useState<FaucetStatus | null>(null);
  const [now, setNow] = useState(Date.now());
  const [busy, setBusy] = useState(false);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [ethTxHash, setEthTxHash] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async (addr: string | undefined) => {
    if (!addr) {
      setStatus({ available: false });
      return;
    }
    if (demoActive()) {
      setStatus({ available: true });
      return;
    }
    try {
      const res = await fetch(`/api/faucet?address=${addr}`);
      const json = (await res.json()) as FaucetStatus;
      setStatus(json);
    } catch {
      setStatus({ available: true });
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setTxHash(null);
    setEthTxHash(null);
    setError(null);
    void loadStatus(address);
  }, [open, address, loadStatus]);

  useEffect(() => {
    if (!open) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [open]);

  if (!open) return null;

  const retryMs =
    status?.nextClaimAt != null
      ? Math.max(0, status.nextClaimAt - now)
      : status?.retryInMs ?? 0;
  const sent = Boolean(txHash || ethTxHash);
  const gasOnly = Boolean(status?.gasOnly) && !sent;
  const locked = Boolean(address) && !sent && retryMs > 0 && !gasOnly;

  async function claim() {
    if (!address || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (demoOn) {
        await new Promise((resolve) => setTimeout(resolve, 900));
        demoAccount.faucet();
        setTxHash("demo");
        setEthTxHash("demo");
        setStatus({ available: false, amount: "1000", ethAmount: "0.025", nextClaimAt: Date.now() });
        onClaimed?.();
        return;
      }
      const res = await fetch("/api/faucet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address }),
      });
      const json = (await res.json()) as ClaimResult;
      if (!res.ok || !json.ok) {
        setError(json.error || "Claim failed");
        if (json.nextClaimAt) {
          setStatus((s) => ({
            available: false,
            amount: s?.amount ?? "1000",
            ethAmount: s?.ethAmount ?? "0.025",
            nextClaimAt: json.nextClaimAt,
            retryInMs: json.retryInMs,
          }));
        }
        return;
      }
      setTxHash(json.txHash || null);
      setEthTxHash(json.ethTxHash || null);
      setStatus({
        available: false,
        amount: json.amount,
        ethAmount: json.ethAmount ?? "0.025",
        nextClaimAt: json.nextClaimAt ?? Date.now() + 24 * 60 * 60 * 1000,
      });
      try {
        onClaimed?.();
      } catch {
        // Tokens already arrived — don't surface a balance-refresh failure as a claim error.
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Claim failed");
    } finally {
      setBusy(false);
    }
  }

  // The shared popup frame (Deposit, Withdraw, Swap): the note, info rows,
  // then the white button.
  const sentLabel = txHash && ethTxHash ? "1,000 USDW + 0.025 ETH sent" : ethTxHash ? "0.025 ETH sent" : "1,000 USDW sent";
  return (
    <Popup title="Faucet" busy={busy} soft onClose={onClose}>
      <div className="fig-body">
        <div className="fig-note">
          {sent ? (
            <>
              <p className="is-up">{sentLabel}</p>
              <span>{demoOn ? "Demo account: nothing was sent." : "It can take a few seconds to show."}</span>
            </>
          ) : (
            <>
              <p>Claim 1,000 USDW and 0.025 ETH to the connected wallet.</p>
              <span>Testnet only. One drop per address every 24 hours.</span>
            </>
          )}
        </div>
        <div className="fig-rows">
          <PopupRow label="Amount">1,000 USDW + 0.025 ETH</PopupRow>
          <PopupRow label="Recipient">
            {address ? <span className="fig-addr">{shortAddr(address)}</span> : "Not connected"}
          </PopupRow>
          <PopupRow label="Cooldown">{sent || locked ? formatCountdown(retryMs) : "Ready"}</PopupRow>
          {sent && !demoOn ? (
            <PopupRow label="Transactions">
              <span className="fig-row-links">
                {txHash ? (
                  <a className="fig-row-link" href={explorerTx(txHash)} target="_blank" rel="noreferrer">
                    USDW
                  </a>
                ) : null}
                {ethTxHash ? (
                  <a className="fig-row-link" href={explorerTx(ethTxHash)} target="_blank" rel="noreferrer">
                    ETH
                  </a>
                ) : null}
              </span>
            </PopupRow>
          ) : null}
        </div>
      </div>
      {error ? <p className="fig-error">{error}</p> : null}
      {sent ? (
        <button type="button" className="fig-btn" onClick={onClose}>
          <span>Done</span>
        </button>
      ) : (
        <button
          type="button"
          className="fig-btn"
          disabled={!address || busy || locked}
          onClick={() => void claim()}
        >
          <span>
            {!address
              ? "Connect wallet"
              : busy
                ? "Sending…"
                : locked
                  ? `Available in ${formatCountdown(retryMs)}`
                  : gasOnly
                    ? "Claim 0.025 ETH"
                    : "Claim 1,000 USDW + 0.025 ETH"}
          </span>
        </button>
      )}
    </Popup>
  );
}
