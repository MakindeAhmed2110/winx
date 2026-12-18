import { useEffect, useMemo, useState } from "react";
import { erc20Abi, isAddress, parseUnits, type Address } from "viem";
import { useSwitchChain, useWriteContract } from "wagmi";
import { moveErrorText, useCoinMover, withWallet } from "../../hooks/useCoinMover";
import { ONE_BALANCE, useWalletMoney } from "../../hooks/useOneBalance";
import { COINS, robinhoodBalances } from "../../lib/coin-swap";
import { refreshHlAccount } from "../../lib/hyperliquid/account";
import { chainClient } from "../../lib/hyperliquid/funding";
import { costTooHigh, maxMargin, placeWithOneBalance, planOrder, sideName, totalUsd, type Side } from "../../lib/one-balance";
import { useLinkedWallet } from "../../lib/operating-wallet";
import { robinhoodChain } from "../../lib/venue";
import { AmountBox } from "../portfolio/PortfolioCashModal";
import { AddressField, PopupRow } from "../Popup";

const same = (a?: string | null, b?: string | null) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());
const short = (address: string) => `${address.slice(0, 6)}...${address.slice(-4)}`;
const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Send USDG on Robinhood Chain. What's missing in the wallet is moved over
 * from Public first. Both the Private and Public funds windows show this screen.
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
  const move = useCoinMover();

  const [amount, setAmount] = useState("");
  const [dest, setDest] = useState<"mine" | "other">("mine");
  const [wallet, setWallet] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => setError(null), [amount, wallet, dest]);

  const side: Side = "private";
  const from: Side = "public";
  // USDG is already in the trading wallet, so "mine" only means another linked one.
  const mine = linked && !same(linked, user) ? linked : undefined;
  const destination = mine && dest === "mine" ? mine : wallet;
  const value = Number(amount) || 0;

  const own = Math.floor((money.privateUsd ?? 0) * 100) / 100;
  const most = ONE_BALANCE ? Math.max(own, maxMargin(money, side, 0)) : own;
  const plan = useMemo(
    () =>
      ONE_BALANCE
        ? planOrder(money, side, { margin: value, leverage: 0 })
        : value > own
          ? ({ kind: "short", text: "More than you can send." } as const)
          : ({ kind: "none" } as const),
    [money, value, own],
  );

  const problem = !user
    ? "Connect your wallet first."
    : value === 0
      ? null
      : plan.kind === "short"
        ? value > most && most > 0
          ? `You can send up to ${usd(most)}.`
          : plan.text
        : !isAddress(destination)
          ? "Enter the wallet that should receive the USDG."
          : same(destination, user)
            ? "That is already the wallet holding this money."
            : null;

  async function send(text: string) {
    if (!user) return;
    setWorking(text);
    await withWallet(() => switchChainAsync({ chainId: robinhoodChain.id }));
    const hash = await withWallet(() =>
      writeContractAsync({
        address: COINS.USDG.token as Address,
        abi: erc20Abi,
        functionName: "transfer",
        args: [destination as Address, parseUnits(amount, 6)],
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
      if (plan.kind === "move") {
        const result = await placeWithOneBalance({
          plan,
          side,
          margin: value,
          snapshot: () => "",
          check: () => null,
          preflight: async () => {
            const held = await robinhoodBalances(user);
            if (held.ETH == null) throw new Error("Robinhood Chain isn't answering. Try again in a moment.");
            eth = held.ETH;
            if (eth < 0.00002) {
              throw new Error("Sending needs a little ETH on Robinhood Chain for gas. Nothing was sent.");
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
                if (costTooHigh(plan.cost, gross - quote.receive)) {
                  throw new Error(`Moving the money costs ${usd(gross - quote.receive)} right now, more than usual. Nothing was moved.`);
                }
                if (quote.kind === "tx" && Number(quote.nativeNeeded) / 1e18 > eth) {
                  throw new Error("Sending needs a little ETH on Robinhood Chain for gas. Nothing was sent.");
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
          throw new Error(result.moved && !/the money reached/i.test(result.error) ? `${moveErrorText(new Error(result.error))} Your money is in ${sideName(side)}.` : result.error);
        }
      } else {
        await send(asking);
      }
      void refreshHlAccount(user);
      setDone(`Sent ${usd(value)} in USDG to ${short(destination)}.`);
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

  const loaded = money.privateUsd != null && money.publicUsd != null;
  return (
    <>
      <div className="fig-body">
        <AmountBox
          label="You send"
          value={amount}
          onChange={working ? undefined : setAmount}
          token="USDG"
          icon={COINS.USDG.icon}
          options={[{ token: "USDG", icon: COINS.USDG.icon }]}
          hint={user && !loaded ? "Balance …" : `Balance ${usd(ONE_BALANCE ? totalUsd(money) : own)}`}
          onHint={most > 0 && !working ? () => setAmount(most.toFixed(2)) : undefined}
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
          <PopupRow label="Wallet receives">{`${Math.max(0, value).toFixed(2)} USDG`}</PopupRow>
          <PopupRow label="Network fee">Gas only (ETH)</PopupRow>
          <PopupRow label="Network">Robinhood Chain</PopupRow>
          {plan.kind === "move" ? (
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
