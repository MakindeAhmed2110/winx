import { ExchangeClient } from "@nktkas/hyperliquid";
import { useEffect, useMemo, useRef, useState } from "react";
import { erc20Abi, isAddress, parseUnits, type Address } from "viem";
import { useSwitchChain, useWalletClient, useWriteContract } from "wagmi";
import { moveErrorText, useCoinMover, withWallet } from "../../hooks/useCoinMover";
import { ONE_BALANCE, readCash, useWalletMoney } from "../../hooks/useOneBalance";
import { COINS, robinhoodBalances } from "../../lib/coin-swap";
import { refreshHlAccount } from "../../lib/hyperliquid/account";
import { hlTransport } from "../../lib/hyperliquid/client";
import { chainClient, WITHDRAW_FEE_USD } from "../../lib/hyperliquid/funding";
import { costTooHigh, maxMargin, placeWithOneBalance, planOrder, sideName, totalUsd, type Side } from "../../lib/one-balance";
import { useLinkedWallet } from "../../lib/operating-wallet";
import { robinhoodChain } from "../../lib/venue";
import { AmountBox } from "../portfolio/PortfolioCashModal";
import { AddressField, PopupRow } from "../Popup";

type SendCoin = "USDC" | "USDG";
const NETWORK: Record<SendCoin, string> = { USDC: "Arbitrum", USDG: "Robinhood Chain" };
const SIDE: Record<SendCoin, Side> = { USDC: "public", USDG: "private" };
const same = (a?: string | null, b?: string | null) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());
const short = (address: string) => `${address.slice(0, 6)}...${address.slice(-4)}`;
const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Send from the one balance: USDC to any wallet on Arbitrum, or USDG to any
 * wallet on Robinhood Chain. What's missing on that side is moved over first.
 * Both the Private and Public funds windows show this screen.
 */
export function SendMoney({
  initial,
  onBusy,
  onClose,
  onDone,
}: {
  initial: SendCoin;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
  onDone?: () => void;
}) {
  const { user, money, refresh } = useWalletMoney();
  const linked = useLinkedWallet();
  const { data: walletClient } = useWalletClient();
  const client = useRef(walletClient);
  client.current = walletClient;
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const move = useCoinMover();

  const [coin, setCoin] = useState<SendCoin>(initial);
  const [amount, setAmount] = useState("");
  const [dest, setDest] = useState<"mine" | "other">("mine");
  const [wallet, setWallet] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => setError(null), [amount, wallet, dest, coin]);

  const side = SIDE[coin];
  const from: Side = side === "public" ? "private" : "public";
  // USDG is already in the trading wallet, so "mine" only means another linked one.
  const mine = coin === "USDC" ? user : linked && !same(linked, user) ? linked : undefined;
  const destination = mine && dest === "mine" ? mine : wallet;
  const value = Number(amount) || 0;
  const fee = coin === "USDC" ? WITHDRAW_FEE_USD : 0;

  const own = Math.floor(((side === "public" ? money.publicUsd : money.privateUsd) ?? 0) * 100) / 100;
  const most = ONE_BALANCE ? Math.max(own, maxMargin(money, side, 0)) : own;
  const plan = useMemo(
    () =>
      ONE_BALANCE
        ? planOrder(money, side, { margin: value, leverage: 0 })
        : value > own
          ? ({ kind: "short", text: "More than you can send." } as const)
          : ({ kind: "none" } as const),
    [money, side, value, own],
  );

  const problem = !user
    ? "Connect your wallet first."
    : value === 0
      ? null
      : plan.kind === "short"
        ? value > most && most > 0
          ? `You can send up to ${usd(most)}.`
          : plan.text
        : value <= fee
          ? `Send more than the ${usd(fee)} fee.`
          : !isAddress(destination)
            ? `Enter the wallet that should receive the ${coin}.`
            : coin === "USDG" && same(destination, user)
              ? "That is already the wallet holding this money."
              : null;

  async function send(text: string) {
    if (!user) return;
    setWorking(text);
    if (coin === "USDC") {
      if (!client.current) throw new Error("Wallet not ready. Reconnect and try again.");
      const exchange = new ExchangeClient({ transport: hlTransport, wallet: client.current });
      // Floor to cents: Hyperliquid rejects long decimals.
      const cents = (Math.floor(value * 100 + 1e-6) / 100).toFixed(2);
      await withWallet(() => exchange.withdraw3({ destination: destination as Address, amount: cents }));
      return;
    }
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
            if (coin === "USDG" && eth < 0.00002) {
              throw new Error("Sending needs a little ETH on Robinhood Chain for gas. Nothing was sent.");
            }
          },
          move: async (gross) => {
            await move({
              from: plan.from === "private" ? "USDG" : "USDC",
              to: plan.from === "private" ? "USDC" : "USDG",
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
          funds: async () => (side === "private" ? (await robinhoodBalances(user)).USDG : (await readCash(user, true)).available),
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
      setDone(
        coin === "USDC"
          ? `${usd(value - fee)} in USDC arrives at ${short(destination)} on Arbitrum in about 5 minutes.`
          : `Sent ${usd(value)} in USDG to ${short(destination)}.`,
      );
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

  const coins: SendCoin[] = ONE_BALANCE ? ["USDG", "USDC"] : [initial];
  const loaded = money.privateUsd != null && money.publicUsd != null;
  return (
    <>
      <div className="fig-body">
        {coins.length > 1 ? (
          <div className="fig-ask">
            <p>How would you like to receive the funds?</p>
            <div className="fig-tabs" role="radiogroup" aria-label="How would you like to receive the funds?">
              {coins.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={coin === c}
                  className={coin === c ? "is-active" : ""}
                  disabled={Boolean(working)}
                  onClick={() => {
                    setCoin(c);
                    setDest("mine");
                  }}
                >
                  {c}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <AmountBox
          label="You send"
          value={amount}
          onChange={working ? undefined : setAmount}
          token={coin}
          icon={COINS[coin].icon}
          options={[{ token: coin, icon: COINS[coin].icon }]}
          hint={user && !loaded ? "Balance …" : `Balance ${usd(ONE_BALANCE ? totalUsd(money) : own)}`}
          onHint={most > 0 && !working ? () => setAmount(most.toFixed(2)) : undefined}
        />
        {!mine || dest === "other" ? (
          <AddressField value={wallet} onChange={setWallet} network={NETWORK[coin]} readOnly={Boolean(working)} />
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
          <PopupRow label="Wallet receives">{`${Math.max(0, value - fee).toFixed(2)} ${coin}`}</PopupRow>
          <PopupRow label="Network fee">{fee ? usd(fee) : "Gas only (ETH)"}</PopupRow>
          <PopupRow label="Network">{NETWORK[coin]}</PopupRow>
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
