import { useCallback, useEffect, useState } from "react";
import type { Address } from "viem";
import { useAccount } from "wagmi";
import { moveErrorText, useCoinMover } from "../../hooks/useCoinMover";
import {
  COIN_LIST,
  COINS,
  MIN_INTO_HL_USD,
  messagesToSign,
  quoteSwap,
  robinhoodBalances,
  type Coin,
  type SwapQuote,
} from "../../lib/coin-swap";
import { hlBalances, useHlAccount } from "../../lib/hyperliquid/account";
import { toRaw } from "../../lib/hyperliquid/funding";
import { AmountBox, useSwapMotion } from "../portfolio/PortfolioCashModal";
import { PopupRow } from "../Popup";

/**
 * Swap between the three Winx currencies: ETH and USDG on Robinhood Chain
 * (USDG is what Private trades with) and USDC in the Hyperliquid account
 * (what Hyperliquid trades with). Routed by LI.FI; see lib/coin-swap.
 * The same screen serves the Private and Hyperliquid funds windows.
 */

const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const duration = (seconds: number) => (seconds < 90 ? "Under a minute" : `About ${Math.round(seconds / 60)} min`);
const fmt = (coin: Coin, n: number) =>
  coin === "ETH" ? n.toFixed(6).replace(/\.?0+$/, "") || "0" : n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const OPTIONS = COIN_LIST.map((coin) => ({ token: coin, icon: COINS[coin].icon }));
/** Leave this much Robinhood ETH for gas when swapping "max" ETH. */
const ETH_GAS_RESERVE = 0.0005;

export function CoinSwap({
  initial,
  onBusy,
  onClose,
}: {
  initial: { pay: Coin; get: Coin };
  onBusy?: (busy: boolean) => void;
  onClose: () => void;
}) {
  const { address } = useAccount();
  const move = useCoinMover();
  const user = address as Address | undefined;
  const account = useHlAccount(user);

  const [side, setSide] = useState(initial);
  const [amount, setAmount] = useState("");
  const [wallet, setWallet] = useState<{ ETH: number | null; USDG: number | null }>({ ETH: null, USDG: null });
  const [quote, setQuote] = useState<SwapQuote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const loadWallet = useCallback(async () => {
    if (!user) return;
    setWallet(await robinhoodBalances(user));
  }, [user]);
  useEffect(() => {
    void loadWallet().catch(() => undefined);
    const timer = setInterval(() => void loadWallet().catch(() => undefined), 8_000);
    return () => clearInterval(timer);
  }, [loadWallet]);

  const balanceOf = (coin: Coin): number | null =>
    coin === "USDC" ? (account?.loaded ? hlBalances(account).available : null) : wallet[coin];
  const pay = Number(amount) || 0;
  const raw = toRaw(amount, COINS[side.pay].decimals);

  // Fresh quote shortly after the amount or pair stops changing.
  useEffect(() => {
    setQuote(null);
    setQuoteError(null);
    if (!user || !raw || raw <= 0n) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setQuoting(true);
      quoteSwap(side.pay, side.get, raw, user, ctrl.signal)
        .then((q) => setQuote(q))
        .catch((e) => !ctrl.signal.aborted && setQuoteError(moveErrorText(e)))
        .finally(() => !ctrl.signal.aborted && setQuoting(false));
    }, 500);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
    // raw is derived from amount and the pay coin.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, amount, side.pay, side.get]);

  // The two boxes trade places with the swap motion; text swaps halfway.
  type BoxText = { label: string; value: string; token: Coin; hint: string };
  const [flipped, setFlipped] = useState(false);
  const [before, setBefore] = useState<{ top: BoxText; bottom: BoxText } | null>(null);
  const { swapRef, flipIcon, midSwap } = useSwapMotion(flipped);
  const hintFor = (coin: Coin) => {
    const bal = balanceOf(coin);
    return `${COINS[coin].where} · ${bal == null ? "…" : fmt(coin, bal)} ${coin}`;
  };
  const payText: BoxText = { label: "You pay", value: amount, token: side.pay, hint: hintFor(side.pay) };
  const getText: BoxText = {
    label: "You receive",
    value: quote ? fmt(side.get, quote.receive) : "0",
    token: side.get,
    hint: hintFor(side.get),
  };
  const flip = () => {
    setBefore({ top: payText, bottom: getText });
    setSide((s) => ({ pay: s.get, get: s.pay }));
    setAmount("");
    setFlipped((f) => !f);
  };
  const pick = (which: "pay" | "get") => (token: string) => {
    const coin = token as Coin;
    const other = which === "pay" ? side.get : side.pay;
    if (coin === other) return flip();
    setSide((s) => ({ ...s, [which]: coin }));
    setAmount("");
  };

  const payBal = balanceOf(side.pay);
  const ethBal = wallet.ETH ?? 0;
  const problem = !user
    ? "Connect your wallet first."
    : pay === 0
      ? null
      : payBal != null && pay > payBal + 1e-9
        ? `Not enough ${side.pay} on ${COINS[side.pay].where}.`
        : quoteError
          ? quoteError
          : !quote
            ? null
            : side.get === "USDC" && quote.receive < MIN_INTO_HL_USD
              ? `Hyperliquid needs at least about ${usd(MIN_INTO_HL_USD)} per transfer.`
              : quote.kind === "tx" &&
                  Number(quote.nativeNeeded) / 1e18 > ethBal + 1e-12
                ? "Not enough ETH on Robinhood Chain for the network fee."
                : null;

  async function run() {
    if (!user || !raw || raw <= 0n || problem) return;
    onBusy?.(true);
    setError(null);
    try {
      const q = await move({ from: side.pay, to: side.get, raw, user, onStep: setWorking });
      void loadWallet().catch(() => undefined);
      setDone(`Swapped ${amount} ${side.pay} for about ${fmt(side.get, q.receive)} ${side.get} on ${COINS[side.get].where}.`);
    } catch (err) {
      setError(moveErrorText(err));
    } finally {
      setWorking(null);
      onBusy?.(false);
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

  const top = midSwap && before ? before.bottom : payText;
  const bottom = midSwap && before ? before.top : getText;
  const maxPay = () => {
    if (payBal == null || payBal <= 0) return;
    const max = side.pay === "ETH" ? Math.max(0, payBal - ETH_GAS_RESERVE) : payBal;
    const places = side.pay === "ETH" ? 6 : 2;
    setAmount((Math.floor(max * 10 ** places) / 10 ** places).toFixed(places));
  };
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
              icon={COINS[top.token].icon}
              options={OPTIONS}
              onToken={pick("pay")}
              hint={top.hint}
              onHint={!working && !midSwap && (payBal ?? 0) > 0 ? maxPay : undefined}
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
              icon={COINS[bottom.token].icon}
              options={OPTIONS}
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
          <PopupRow label="You receive approx.">
            {quote ? `${fmt(side.get, quote.receive)} ${side.get}` : quoting ? "…" : "—"}
          </PopupRow>
          <PopupRow label="From → to">{`${COINS[side.pay].where} → ${COINS[side.get].where}`}</PopupRow>
          <PopupRow label="Route">{quote ? `${quote.route} · LI.FI` : "—"}</PopupRow>
          <PopupRow label="Fees">{quote ? usd(quote.feesUsd + quote.gasUsd) : "—"}</PopupRow>
          <PopupRow label="Wallet steps">
            {quote ? (quote.kind === "message" ? `Sign ${messagesToSign(quote).length} messages, no gas` : quote.approvalAddress ? "Approve, then confirm" : "Confirm 1 transaction") : "—"}
          </PopupRow>
          <PopupRow label="Time">{quote ? duration(quote.seconds) : "—"}</PopupRow>
        </div>
        {working ? <p className="fig-progress">{working}</p> : null}
      </div>
      {error || problem ? <p className="fig-error">{error ?? problem}</p> : null}
      <button
        type="button"
        className="fig-btn"
        disabled={!quote || pay <= 0 || Boolean(problem) || Boolean(working)}
        onClick={() => void run()}
      >
        <span>{working ? "Swapping…" : pay > 0 ? `Swap ${amount} ${side.pay} for ${side.get}` : "Enter an amount"}</span>
      </button>
    </>
  );
}
