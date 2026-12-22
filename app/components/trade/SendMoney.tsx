import { useEffect, useMemo, useState } from "react";
import { erc20Abi, isAddress, parseEther, parseUnits, type Address } from "viem";
import { useSendTransaction, useSwitchChain, useWriteContract } from "wagmi";
import { moveErrorText, useCoinMover, withWallet } from "../../hooks/useCoinMover";
import { ONE_BALANCE, useWalletMoney } from "../../hooks/useOneBalance";
import { COINS, robinhoodBalances } from "../../lib/coin-swap";
import { refreshHlAccount } from "../../lib/hyperliquid/account";
import { chainClient } from "../../lib/hyperliquid/funding";
import { useAutoUnshield } from "../../lib/auto-unshield";
import { owedGuess } from "../../lib/fee-tab";
import { costTooHigh, maxMarginAll, placeWithOneBalance, planAll, planOrder, sideName, totalUsd, type FullPlan, type NoteBit, type Side } from "../../lib/one-balance";
import { useLinkedWallet } from "../../lib/operating-wallet";
import { robinhoodChain } from "../../lib/venue";
import { AmountBox } from "../portfolio/PortfolioCashModal";
import { AddressField, PopupRow } from "../Popup";

const same = (a?: string | null, b?: string | null) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());
const short = (address: string) => `${address.slice(0, 6)}...${address.slice(-4)}`;
const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** Left in the wallet so an ETH send can still pay its own gas. */
const ETH_GAS = 0.00005;
const ethText = (n: number) => n.toFixed(6).replace(/\.?0+$/, "") || "0";

type SendCoin = "USDG" | "ETH";
const NO_NOTES: NoteBit[] = [];

/**
 * Send USDW on Robinhood Chain. Under that name it is USDG. What's missing
 * is moved over from Public first. Both funds windows show this screen.
 */
export function SendMoney({
  onBusy,
  onClose,
  onDone,
}: {
  onBusy: (busy: boolean) => void;
  onClose: () => void;
  onDone?: () => void;
}) {
  const { user, money, refresh } = useWalletMoney();
  const linked = useLinkedWallet();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();
  const move = useCoinMover();

  const [coin] = useState<SendCoin>("USDG");
  const [amount, setAmount] = useState("");
  const [dest, setDest] = useState<"mine" | "other">("mine");
  const [wallet, setWallet] = useState("");
  const [ethHeld, setEthHeld] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => setError(null), [amount, wallet, dest, coin]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const load = () =>
      robinhoodBalances(user).then((b) => {
        if (!cancelled && b.ETH != null) setEthHeld(b.ETH);
      });
    void load();
    const timer = window.setInterval(() => void load(), 8_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [user]);

  const side: Side = "private";
  const from: Side = "public";
  // USDG is already in the trading wallet, so "mine" only means another linked one.
  const mine = linked && !same(linked, user) ? linked : undefined;
  const destination = mine && dest === "mine" ? mine : wallet;
  const value = Number(amount) || 0;

  // Shielded money is part of the balance: what a send needs is unshielded first.
  const auto = useAutoUnshield(user);
  const notes = auto?.notes ?? NO_NOTES;
  const shielded = notes.reduce((sum, n) => sum + n.usd, 0);
  const own = Math.floor((money.privateUsd ?? 0) * 100) / 100;
  const ethMost = ethHeld == null ? 0 : Math.max(0, Math.floor((ethHeld - ETH_GAS) * 1e6) / 1e6);
  const most = coin === "ETH" ? ethMost : ONE_BALANCE ? Math.max(own, maxMarginAll(money, side, 0, 0, notes, owedGuess(user))) : own;
  const { plan, unshield } = useMemo<Pick<FullPlan, "plan" | "unshield">>(
    () =>
      coin === "ETH"
        ? { plan: { kind: "none" }, unshield: [] }
        : ONE_BALANCE
          ? planAll(money, side, { margin: value, leverage: 0 }, false, notes, owedGuess(user))
          : { plan: value > own ? { kind: "short", text: "More than you can send." } : { kind: "none" }, unshield: [] },
    [coin, money, value, own, notes, user],
  );

  const problem = !user
    ? "Connect your wallet first."
    : value === 0
      ? null
      : coin === "ETH" && ethHeld != null && value > ethHeld - ETH_GAS
        ? ethHeld <= ETH_GAS
          ? "Nothing was sent."
          : `You can send up to ${ethText(ethMost)} ETH.`
        : plan.kind === "short"
          ? value > most && most > 0
            ? `You can send up to ${usd(most)}.`
            : plan.text
          : !isAddress(destination)
            ? "Enter the wallet that should receive the USDW."
            : same(destination, user)
              ? "That is already the wallet holding this money."
              : null;

  async function send(text: string) {
    if (!user) return;
    setWorking(text);
    await withWallet(() => switchChainAsync({ chainId: robinhoodChain.id }));
    const clean = amount.endsWith(".") ? amount.slice(0, -1) : amount;
    const hash =
      coin === "ETH"
        ? await withWallet(() =>
            sendTransactionAsync({
              to: destination as Address,
              value: parseEther(clean),
              chainId: robinhoodChain.id,
            }),
          )
        : await withWallet(() =>
            writeContractAsync({
              address: COINS.USDG.token as Address,
              abi: erc20Abi,
              functionName: "transfer",
              args: [destination as Address, parseUnits(clean, 6)],
              chainId: robinhoodChain.id,
            }),
          );
    setWorking("Waiting for Robinhood Chain to confirm…");
    const receipt = await chainClient(robinhoodChain).waitForTransactionReceipt({ hash });
    if (receipt.status === "reverted") throw new Error("The transfer failed. Nothing was sent.");
  }

  async function run() {
    if (!user || problem || value <= 0) return;
    onBusy(true);
    setError(null);
    const asking = "Confirm in your wallet…";
    let eth = 0;
    try {
      let now = plan;
      if (unshield.length && auto) {
        setWorking("Unshielding your money…");
        await auto.run(unshield.map((n) => n.id), setWorking);
        const { USDG } = await robinhoodBalances(user);
        if (USDG == null) throw new Error("Robinhood Chain isn't answering. Nothing was sent.");
        now = planOrder({ ...money, privateUsd: USDG }, side, { margin: value, leverage: 0 });
        if (now.kind === "short") throw new Error("Nothing was sent.");
      }
      if (coin === "USDG" && now.kind === "move") {
        const { cost } = now;
        const result = await placeWithOneBalance({
          plan: now,
          side,
          margin: value,
          snapshot: () => "",
          check: () => null,
          preflight: async () => {
            const held = await robinhoodBalances(user);
            if (held.ETH == null) throw new Error("Robinhood Chain isn't answering. Nothing was sent.");
            eth = held.ETH;
            if (eth < 0.00002) {
              throw new Error("Nothing was sent.");
            }
          },
          move: async (gross) => {
            await move({
              from: "USDC",
              to: "USDG",
              raw: BigInt(Math.round(gross * 1e6)),
              user,
              onStep: setWorking,
              check: (quote) => {
                if (costTooHigh(cost, gross - quote.receive)) {
                  throw new Error(`Moving the money costs ${usd(gross - quote.receive)} right now, more than usual. Nothing was moved.`);
                }
                if (quote.kind === "tx" && Number(quote.nativeNeeded) / 1e18 > eth) {
                  throw new Error("Nothing was sent.");
                }
              },
            });
          },
          funds: async () => (await robinhoodBalances(user)).USDG,
          ready: async () => undefined,
          place: () => send(asking),
          step: setWorking,
          pause: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        });
        if (result.error) {
          throw new Error(result.error.replace("The order was not placed.", "Nothing was sent."));
        }
      } else {
        await send(asking);
      }
      void refreshHlAccount(user);
      setEthHeld(null);
      setDone(coin === "ETH" ? `Sent ${ethText(value)} ETH to ${short(destination)}.` : `Sent ${usd(value)} USDW to ${short(destination)}.`);
      onDone?.();
    } catch (err) {
      setError(moveErrorText(err));
    } finally {
      refresh();
      setWorking(null);
      onBusy(false);
    }
  }

  if (done) {
    return (
      <>
        <div className="fig-body">
          <div className="fig-note">
            <p className="is-up">Crypto sent</p>
            <span>{done}</span>
          </div>
        </div>
        <button type="button" className="fig-btn" onClick={onClose}>
          <span>Done</span>
        </button>
      </>
    );
  }

  const loaded = coin === "ETH" ? ethHeld != null : money.privateUsd != null && money.publicUsd != null;
  const hint = !user || !loaded
    ? user
      ? "Balance …"
      : "Log in to see your balance"
    : coin === "ETH"
      ? `Balance ${ethText(ethHeld ?? 0)} ETH`
      : `Balance ${usd(ONE_BALANCE ? totalUsd(money) + shielded : own)}`;
  return (
    <>
      <div className="fig-body">
        <AmountBox
          label="You send"
          value={amount}
          onChange={working ? undefined : setAmount}
          token="USDG"
          icon="/assets/usdg.png"
          options={[{ token: "USDG", icon: "/assets/usdg.png" }]}
          hint={hint}
          onHint={most > 0 && !working ? () => setAmount(coin === "ETH" ? ethText(most) : most.toFixed(2)) : undefined}
        />
        {!mine || dest === "other" ? (
          <AddressField value={wallet} onChange={setWallet} network="Robinhood Chain" readOnly={Boolean(working)} />
        ) : null}
        <div className="fig-rows">
          <PopupRow label="To wallet">
            {mine ? (
              <button
                type="button"
                className="fig-row-link"
                disabled={Boolean(working)}
                onClick={() => setDest((d) => (d === "mine" ? "other" : "mine"))}
              >
                {dest === "mine" ? <span className="fig-addr">{short(mine)}</span> : "Another wallet"}
              </button>
            ) : isAddress(wallet) ? (
              <span className="fig-addr">{short(wallet)}</span>
            ) : (
              "—"
            )}
          </PopupRow>
          <PopupRow label="Wallet receives">{coin === "ETH" ? `${ethText(value)} ETH` : `${Math.max(0, value).toFixed(2)} USDG`}</PopupRow>
          <PopupRow label="Winx fee">Included</PopupRow>
          <PopupRow label="Network">Robinhood Chain</PopupRow>
          {unshield.length ? (
            <PopupRow label="Unshields first">{`${usd(unshield.reduce((sum, n) => sum + n.usd, 0))}, shown on the blockchain`}</PopupRow>
          ) : null}
          {coin === "USDG" && plan.kind === "move" ? (
            <PopupRow label={`Moved from ${sideName(from)}`}>{`${usd(plan.gross)}, costs about ${usd(plan.cost)}`}</PopupRow>
          ) : null}
        </div>
        {working ? <p className="fig-progress">{working}</p> : null}
      </div>
      {error || (user && problem) ? <p className="fig-error">{error ?? problem}</p> : null}
      <button
        type="button"
        className="fig-btn"
        disabled={Boolean(working) || !user}
        onClick={() => {
          if (problem) setError(problem);
          else if (value <= 0) setError("Enter an amount.");
          else void run();
        }}
      >
        <span>{working ? "Sending…" : "Send"}</span>
      </button>
    </>
  );
}
