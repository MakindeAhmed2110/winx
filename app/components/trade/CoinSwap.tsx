import { useCallback, useEffect, useState } from "react";
import { erc20Abi, type Address } from "viem";
import { useAccount, useSendTransaction, useSwitchChain, useWriteContract } from "wagmi";
import {
  COIN_LIST,
  COINS,
  MIN_INTO_HL_USD,
  messagesToSign,
  quoteSwap,
  relaySigned,
  robinhoodBalances,
  swapStatus,
  type Coin,
  type SwapQuote,
} from "../../lib/coin-swap";
import { allowPrivyModal, blockPrivyModal } from "../../lib/dismiss-privy";
import { hlBalances, refreshHlAccount, useHlAccount } from "../../lib/hyperliquid/account";
import { chainClient, toRaw } from "../../lib/hyperliquid/funding";
import { robinhoodChain } from "../../lib/venue";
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
  if (/insufficient funds/i.test(text)) return "Not enough ETH on Robinhood Chain for the network fee.";
  return text.split("\n")[0].slice(0, 220);
}

const chainName = (id: number) =>
  ({ 1: "Ethereum", 42161: "Arbitrum", 4663: "Robinhood Chain", 56: "BNB Chain" } as Record<number, string>)[id] ?? `network ${id}`;

type Eip1193 = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> };

/**
 * Signs one EIP-712 message straight through the wallet: switch it to the
 * message's network, check it really moved (wallets refuse typed data for
 * another network with "Invalid parameters"), then eth_signTypedData_v4.
 */
async function signOnChain(
  provider: Eip1193,
  address: Address,
  chainId: number | null,
  typed: { domain: Record<string, unknown>; types: Record<string, { name: string; type: string }[]>; primaryType: string; message: Record<string, unknown> },
  domainTypes: { name: string; type: string }[] | undefined,
): Promise<`0x${string}`> {
  const current = async () => Number(await provider.request({ method: "eth_chainId" }));
  if (chainId && (await current()) !== chainId) {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: `0x${chainId.toString(16)}` }] });
    const now = await current();
    if (now !== chainId) {
      throw new Error(`Your wallet stayed on ${chainName(now)}. Switch it to ${chainName(chainId)} and try again.`);
    }
  }
  const EIP712Domain =
    domainTypes ??
    [
      ["name", "string"],
      ["version", "string"],
      ["chainId", "uint256"],
      ["verifyingContract", "address"],
      ["salt", "bytes32"],
    ]
      .filter(([name]) => typed.domain[name] !== undefined)
      .map(([name, type]) => ({ name, type }));
  const payload = JSON.stringify({ ...typed, types: { EIP712Domain, ...typed.types } });
  return (await provider.request({ method: "eth_signTypedData_v4", params: [address, payload] })) as `0x${string}`;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function CoinSwap({
  initial,
  onBusy,
  onClose,
}: {
  initial: { pay: Coin; get: Coin };
  onBusy?: (busy: boolean) => void;
  onClose: () => void;
}) {
  const { address, connector } = useAccount();
  const user = address as Address | undefined;
  const account = useHlAccount(user);
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();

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
        .catch((e) => !ctrl.signal.aborted && setQuoteError(userText(e)))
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

  async function waitForLanding(q: SwapQuote, ref: { txHash?: string; taskId?: string }) {
    const started = Date.now();
    let delay = 3_000;
    while (Date.now() - started < 15 * 60_000) {
      await wait(delay);
      delay = Math.min(delay + 2_000, 15_000);
      const { status, message } = await swapStatus(q, ref).catch(() => ({ status: "NOT_FOUND" as const, message: "" }));
      if (status === "DONE") return;
      if (status === "FAILED" || status === "INVALID") {
        throw new Error(message || "The transfer failed. Anything not sent stays where it was.");
      }
    }
    throw new Error("Still on its way. It usually lands within minutes; check back shortly.");
  }

  async function run() {
    if (!user || !raw || raw <= 0n || problem) return;
    onBusy?.(true);
    setError(null);
    try {
      setWorking("Getting a fresh quote…");
      const q = await quoteSwap(side.pay, side.get, raw, user);

      if (q.kind === "message") {
        // Leaving Hyperliquid: sign each message on its own network, then LI.FI relays them.
        const signatures: `0x${string}`[] = [];
        const list = messagesToSign(q);
        const provider = (await connector?.getProvider()) as Eip1193 | undefined;
        if (!provider?.request) throw new Error("Wallet not ready. Reconnect and try again.");
        for (const [i, { entry, typed, chainId }] of list.entries()) {
          setWorking(
            chainId
              ? `Message ${i + 1} of ${list.length}: approve the switch to ${chainName(chainId)}, then sign…`
              : `Sign message ${i + 1} of ${list.length} in your wallet…`,
          );
          try {
            const signature = await withWallet(() =>
              signOnChain(provider, user, chainId, typed, entry.types.EIP712Domain),
            );
            signatures.push(signature);
          } catch (err) {
            if (/user rejected|denied|rejected the request/i.test(String((err as Error)?.message ?? err))) throw err;
            throw new Error(`Your wallet couldn't sign message ${i + 1} of ${list.length} (${typed.primaryType}). ${userText(err)}`);
          }
        }
        setWorking("Sending from Hyperliquid…");
        const taskId = await relaySigned(q, signatures);
        setWorking(`On its way to ${COINS[side.get].where}…`);
        await waitForLanding(q, { taskId });
      } else {
        if (!q.tx) throw new Error("Couldn't build the transaction. Try again.");
        const client = chainClient(robinhoodChain);
        setWorking("Switching to Robinhood Chain…");
        await withWallet(() => switchChainAsync({ chainId: robinhoodChain.id }));
        if (q.approvalAddress) {
          const allowance = await client.readContract({
            address: COINS.USDG.token as Address,
            abi: erc20Abi,
            functionName: "allowance",
            args: [user, q.approvalAddress],
          });
          if (allowance < raw) {
            setWorking("Approve USDG in your wallet…");
            const approval = await withWallet(() =>
              writeContractAsync({
                address: COINS.USDG.token as Address,
                abi: erc20Abi,
                functionName: "approve",
                args: [q.approvalAddress!, raw],
                chainId: robinhoodChain.id,
              }),
            );
            await client.waitForTransactionReceipt({ hash: approval });
          }
        }
        setWorking("Confirm the swap in your wallet…");
        const hash = await withWallet(() =>
          sendTransactionAsync({
            to: q.tx!.to,
            data: q.tx!.data,
            value: q.tx!.value,
            gas: q.tx!.gas,
            chainId: robinhoodChain.id,
          }),
        );
        setWorking("Sent. Waiting for Robinhood Chain…");
        const receipt = await client.waitForTransactionReceipt({ hash });
        if (receipt.status === "reverted") throw new Error("The transaction reverted. Nothing was taken.");
        setWorking(`On its way to ${COINS[side.get].where}…`);
        await waitForLanding(q, { txHash: hash });
      }

      refreshHlAccount(user);
      void loadWallet().catch(() => undefined);
      setDone(`Swapped ${amount} ${side.pay} for about ${fmt(side.get, q.receive)} ${side.get} on ${COINS[side.get].where}.`);
    } catch (err) {
      setError(userText(err));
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
