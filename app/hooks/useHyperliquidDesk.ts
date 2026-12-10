import { useCallback, useEffect, useMemo, useState } from "react";
import { toHex } from "viem";
import { useWalletClient } from "wagmi";
import type { TradeSuccess } from "../components/trade/TradeSuccessModal";
import { marketById, markets } from "../lib/config";
import { formatUsdw } from "../lib/format";
import { refreshHlAccount, useHlAccount, hlBalances } from "../lib/hyperliquid/account";
import {
  HL_APP_URL,
  HL_TRADE_TESTNET,
  VENUE,
  agentExchange,
  approveTradingKey,
  formatHlPrice,
  formatHlSize,
  hlCoinFor,
  hlErrorText,
  loadHlAssets,
  storedAgent,
  type HlAsset,
} from "../lib/hyperliquid/client";
import { demoActive } from "../lib/demo-account";
import type { LocalLimitOrder, LocalPosition } from "../lib/privacy/notes";
import { validateTpSl } from "./useTradeDesk";

type Status = { kind: "idle" | "work" | "ok" | "err"; text: string };
type Tab = "positions" | "balances" | "notes" | "orders" | "history" | "orderHistory";

/** The parts of the real desk this one reads. */
type DeskInput = {
  address?: `0x${string}`;
  market: { id: number; label: string; pair: string; category: string; maxLeverage: number; tradable: boolean };
  isLong: boolean;
  leverage: number;
  setLeverage: (n: number) => void;
  orderType: string;
  sizeUsd: string;
  limitPrice: string;
  takeProfitPrice: string;
  stopLossPrice: string;
  setBottomTab: (tab: Tab) => void;
};

/** Market orders cross the book by up to this much (Hyperliquid has no true market order). */
const SLIPPAGE = 0.03;
const usd6 = (usd: number) => BigInt(Math.round(usd * 1e6)).toString();
const usd8 = (usd: number) => BigInt(Math.round(usd * 1e8)).toString();
/** Stable id for a Hyperliquid position, in the shape the panels expect. */
const positionId = (coin: string) => toHex(`hl:${coin}`) as `0x${string}`;

/** Our market for a Hyperliquid coin (crypto only). */
function marketForCoin(coin: string) {
  return Object.values(markets).find((m) => hlCoinFor(m) === coin);
}

/** Leverage picked when an order was placed, for showing on resting orders. */
const ORDER_LEV_KEY = "winx.hl.orderLeverage";
function rememberLeverage(oid: number, leverage: number) {
  try {
    const map = JSON.parse(localStorage.getItem(ORDER_LEV_KEY) || "{}") as Record<string, number>;
    map[oid] = leverage;
    localStorage.setItem(ORDER_LEV_KEY, JSON.stringify(map));
  } catch {
    // Only cosmetic.
  }
}
function leverageFor(oid: number): number | undefined {
  try {
    return (JSON.parse(localStorage.getItem(ORDER_LEV_KEY) || "{}") as Record<string, number>)[oid];
  } catch {
    return undefined;
  }
}

/**
 * Trading on Hyperliquid (the default venue; VITE_VENUE=private brings back
 * the private engine). Replaces the desk's account and actions with the
 * user's Hyperliquid account, in the same shapes, so the order form,
 * positions panel and portfolio work unchanged. Demo mode wins over this.
 */
export function useHyperliquidDesk<T extends DeskInput>(real: T): T {
  const on = VENUE === "hyperliquid" && !demoActive();
  const user = on ? real.address : undefined;
  const account = useHlAccount(user);
  const { data: walletClient } = useWalletClient();
  const [assets, setAssets] = useState<Map<string, HlAsset> | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle", text: "Ready." });
  const [success, setSuccess] = useState<TradeSuccess | null>(null);
  const { market, isLong, leverage, setLeverage, orderType, sizeUsd, limitPrice, setBottomTab } = real;

  useEffect(() => {
    if (!on) return;
    let cancelled = false;
    loadHlAssets()
      .then((map) => !cancelled && setAssets(map))
      .catch(() => !cancelled && setStatus({ kind: "err", text: "Hyperliquid is unreachable. Try again shortly." }));
    return () => {
      cancelled = true;
    };
  }, [on]);

  const coin = hlCoinFor(market);
  const asset = coin ? assets?.get(coin) : undefined;
  const maxLeverage = asset ? Math.min(asset.maxLeverage, market.maxLeverage || asset.maxLeverage) : 0;

  // Keep the chosen leverage inside what Hyperliquid allows for this coin.
  useEffect(() => {
    if (on && maxLeverage > 0 && leverage > maxLeverage) setLeverage(maxLeverage);
  }, [on, maxLeverage, leverage, setLeverage]);

  const mids = account?.mids ?? {};
  const midOf = useCallback((c: string) => {
    const v = Number(mids[c]);
    return Number.isFinite(v) && v > 0 ? v : null;
  }, [mids]);

  // ── Account, in the desk's shapes ──────────────────────────────────────
  const orders = useMemo(() => account?.orders ?? [], [account?.orders]);

  const positions: LocalPosition[] = useMemo(() => {
    const list = account?.state?.assetPositions ?? [];
    const out: LocalPosition[] = [];
    for (const { position: p } of list) {
      const meta = marketForCoin(p.coin);
      const szi = Number(p.szi);
      if (!meta || !szi) continue;
      const entry = Number(p.entryPx);
      const tpsl = orders.filter((o) => o.coin === p.coin && o.isTrigger && o.reduceOnly);
      const tp = tpsl.find((o) => /take profit/i.test(o.orderType));
      const sl = tpsl.find((o) => /stop/i.test(o.orderType));
      out.push({
        commitment: positionId(p.coin),
        noteCommitment: "0x",
        marketId: meta.id,
        isLong: szi > 0,
        leverage: p.leverage.value,
        size: usd6(Math.abs(szi) * entry),
        margin: usd6(Number(p.marginUsed)),
        entryPrice: usd8(entry),
        posBlinding: "0",
        openedAt: "0",
        takeProfitPrice: tp ? usd8(Number(tp.triggerPx)) : undefined,
        stopLossPrice: sl ? usd8(Number(sl.triggerPx)) : undefined,
        createdAt: 0,
      });
    }
    return out;
  }, [account?.state, orders]);

  const openLimitOrders: LocalLimitOrder[] = useMemo(() => {
    const out: LocalLimitOrder[] = [];
    for (const o of orders) {
      if (o.isTrigger || o.reduceOnly) continue;
      const meta = marketForCoin(o.coin);
      if (!meta) continue;
      const px = Number(o.limitPx);
      const notional = Number(o.sz) * px;
      const lev = leverageFor(o.oid) ?? 1;
      out.push({
        id: `${o.coin}:${o.oid}`,
        noteCommitment: "0x",
        marketId: meta.id,
        isLong: o.side === "B",
        leverage: lev,
        margin: usd6(notional / lev),
        size: usd6(notional),
        limitPrice: usd8(px),
        status: "open",
        createdAt: o.timestamp,
      });
    }
    return out;
  }, [orders]);

  // Perps balance plus spot USDC: unified accounts keep their USDC in spot.
  const { available: withdrawable, value: accountValue } = hlBalances(account);
  const usdcBal = BigInt(Math.max(0, Math.floor(withdrawable * 1e6)));
  const valueBal = BigInt(Math.max(0, Math.floor(accountValue * 1e6)));

  // ── Actions ────────────────────────────────────────────────────────────
  /** The trading key's exchange client, approving one first if needed. */
  const exchangeFor = useCallback(async () => {
    if (!user) throw new Error("Connect your wallet first.");
    let exchange = agentExchange(user);
    if (exchange) return exchange;
    if (!walletClient) throw new Error("Wallet not ready. Reconnect and try again.");
    setStatus({ kind: "work", text: "Approve trading on Hyperliquid in your wallet (one time)…" });
    await approveTradingKey(user, walletClient);
    exchange = agentExchange(user);
    if (!exchange) throw new Error("Could not store the trading key.");
    return exchange;
  }, [user, walletClient]);

  const needAsset = useCallback(() => {
    if (!asset) {
      throw new Error(
        coin
          ? `${market.label} is not listed on Hyperliquid${HL_TRADE_TESTNET ? " testnet" : ""}.`
          : `${market.label} can't be traded on Hyperliquid yet.`,
      );
    }
    return asset;
  }, [asset, coin, market.label]);

  const onOpen = useCallback(async () => {
    try {
      const a = needAsset();
      const margin = Number(sizeUsd);
      if (!Number.isFinite(margin) || margin <= 0) throw new Error("Enter a margin amount.");
      const isLimit = orderType === "limit";
      const mid = midOf(a.coin);
      const refPx = isLimit ? Number(limitPrice.replace(/,/g, "")) : mid;
      if (!refPx || !Number.isFinite(refPx) || refPx <= 0) {
        throw new Error(isLimit ? "Enter a limit price." : "No Hyperliquid price yet. Try again in a moment.");
      }
      const size = formatHlSize((margin * leverage) / refPx, a.szDecimals);
      if (Number(size) <= 0) throw new Error("Order is smaller than this market's minimum size.");
      if (margin * leverage < 10) throw new Error("Hyperliquid's minimum order value is $10.");

      const tpsl = validateTpSl({
        isLong,
        refPriceUsd: refPx,
        tpRaw: real.takeProfitPrice,
        slRaw: real.stopLossPrice,
      });
      if (tpsl.error) throw new Error(tpsl.error);

      const exchange = await exchangeFor();
      setStatus({ kind: "work", text: `Placing ${isLimit ? "limit" : "market"} order on Hyperliquid…` });
      await exchange.updateLeverage({ asset: a.asset, isCross: false, leverage });

      const px = isLimit ? refPx : refPx * (isLong ? 1 + SLIPPAGE : 1 - SLIPPAGE);
      const trigger = (usd8Price: string | undefined, kind: "tp" | "sl") => {
        if (!usd8Price) return null;
        const t = Number(usd8Price) / 1e8;
        // Trigger orders execute as market orders; the price is their worst fill.
        const worst = t * (isLong ? 1 - SLIPPAGE * 3 : 1 + SLIPPAGE * 3);
        return {
          a: a.asset,
          b: !isLong,
          p: formatHlPrice(worst, a.szDecimals),
          s: size,
          r: true,
          t: { trigger: { isMarket: true, triggerPx: formatHlPrice(t, a.szDecimals), tpsl: kind } },
        };
      };
      const extra = [trigger(tpsl.takeProfitPrice, "tp"), trigger(tpsl.stopLossPrice, "sl")].filter(
        (o): o is NonNullable<typeof o> => o != null,
      );
      const result = await exchange.order({
        orders: [
          {
            a: a.asset,
            b: isLong,
            p: formatHlPrice(px, a.szDecimals),
            s: size,
            r: false,
            t: { limit: { tif: isLimit ? "Gtc" : "Ioc" } },
          },
          ...extra,
        ],
        grouping: extra.length ? "normalTpsl" : "na",
      });

      const first = result.response.data.statuses[0];
      const meta = marketForCoin(a.coin) ?? market;
      if (first && typeof first === "object" && "resting" in first) {
        rememberLeverage(first.resting.oid, leverage);
        setSuccess({
          kind: "limit",
          marketId: meta.id,
          isLong,
          leverage,
          margin: usd6(margin),
          size: usd6(margin * leverage),
          limitPrice: usd8(refPx),
        });
        setStatus({ kind: "ok", text: `Limit order resting on Hyperliquid for ${market.label}.` });
        setBottomTab("orders");
      } else if (first && typeof first === "object" && "filled" in first) {
        const avg = Number(first.filled.avgPx);
        const filled = Number(first.filled.totalSz) * avg;
        setSuccess({
          kind: "open",
          txHash: "",
          marketId: meta.id,
          isLong,
          leverage,
          margin: usd6(filled / leverage),
          size: usd6(filled),
          entryPrice: usd8(avg),
        });
        setStatus({ kind: "ok", text: `${isLong ? "Long" : "Short"} ${market.label} @ ${leverage}x filled on Hyperliquid.` });
        setBottomTab("positions");
      } else {
        throw new Error("The order didn't fill. The price moved; try again.");
      }
      void refreshHlAccount(user);
    } catch (e) {
      setStatus({ kind: "err", text: hlErrorText(e) });
    }
  }, [needAsset, sizeUsd, orderType, midOf, limitPrice, leverage, isLong, real.takeProfitPrice, real.stopLossPrice, exchangeFor, market, setBottomTab, user]);

  const onClosePosition = useCallback(
    async (pos: LocalPosition, opts?: { quiet?: boolean }) => {
      try {
        const meta = marketById(pos.marketId);
        const c = meta ? hlCoinFor(meta) : "";
        const a = c ? (assets ?? (await loadHlAssets())).get(c) : undefined;
        const live = account?.state?.assetPositions.find((x) => x.position.coin === c)?.position;
        if (!a || !live) throw new Error("Position not found on Hyperliquid.");
        const szi = Number(live.szi);
        const mid = midOf(c);
        if (!mid) throw new Error("No Hyperliquid price yet. Try again in a moment.");
        const exchange = await exchangeFor();
        setStatus({ kind: "work", text: `Closing ${meta!.label} on Hyperliquid…` });
        const result = await exchange.order({
          orders: [
            {
              a: a.asset,
              b: szi < 0,
              p: formatHlPrice(mid * (szi < 0 ? 1 + SLIPPAGE : 1 - SLIPPAGE), a.szDecimals),
              s: formatHlSize(Math.abs(szi), a.szDecimals),
              r: true,
              t: { limit: { tif: "Ioc" } },
            },
          ],
          grouping: "na",
        });
        const first = result.response.data.statuses[0];
        if (!(first && typeof first === "object" && "filled" in first)) {
          throw new Error("The close didn't fill. The price moved; try again.");
        }
        const exit = Number(first.filled.avgPx);
        const entry = Number(pos.entryPrice) / 1e8;
        const notional = Number(pos.size) / 1e6;
        const marginUsd = Number(pos.margin) / 1e6;
        const pnl = entry > 0 ? (pos.isLong ? 1 : -1) * ((exit - entry) / entry) * notional : 0;
        if (!opts?.quiet) {
          setSuccess({
            kind: "close",
            txHash: "",
            marketId: pos.marketId,
            isLong: pos.isLong,
            leverage: pos.leverage,
            margin: pos.margin,
            size: pos.size,
            entryPrice: pos.entryPrice,
            exitPrice: usd8(exit),
            leftover: usd6(Math.max(0, marginUsd + pnl)),
            protocolFee: "0",
          });
        }
        setStatus({ kind: "ok", text: `${meta!.label} closed on Hyperliquid.` });
        void refreshHlAccount(user);
        return true;
      } catch (e) {
        setStatus({ kind: "err", text: hlErrorText(e) });
        return false;
      }
    },
    [assets, account?.state, midOf, exchangeFor, user],
  );

  const onCancelLimitOrder = useCallback(
    (id: string) => {
      void (async () => {
        try {
          const [c, oid] = id.split(":");
          const a = (assets ?? (await loadHlAssets())).get(c);
          if (!a) throw new Error("Order not found.");
          const exchange = await exchangeFor();
          setStatus({ kind: "work", text: "Cancelling on Hyperliquid…" });
          await exchange.cancel({ cancels: [{ a: a.asset, o: Number(oid) }] });
          setStatus({ kind: "ok", text: "Order cancelled." });
          void refreshHlAccount(user);
        } catch (e) {
          setStatus({ kind: "err", text: hlErrorText(e) });
        }
      })();
    },
    [assets, exchangeFor, user],
  );

  const onUpdatePositionTpSl = useCallback(
    (commitment: `0x${string}`, tpRaw: string, slRaw: string): { ok: boolean; error?: string } => {
      const pos = positions.find((p) => p.commitment === commitment);
      if (!pos) return { ok: false, error: "Position not found." };
      const checked = validateTpSl({ isLong: pos.isLong, refPriceUsd: Number(pos.entryPrice) / 1e8, tpRaw, slRaw });
      if (checked.error) return { ok: false, error: checked.error };
      void (async () => {
        try {
          const meta = marketById(pos.marketId);
          const c = meta ? hlCoinFor(meta) : "";
          const a = (assets ?? (await loadHlAssets())).get(c);
          const live = account?.state?.assetPositions.find((x) => x.position.coin === c)?.position;
          if (!a || !live) throw new Error("Position not found on Hyperliquid.");
          const exchange = await exchangeFor();
          setStatus({ kind: "work", text: "Updating TP/SL on Hyperliquid…" });
          const old = orders.filter((o) => o.coin === c && o.isTrigger && o.reduceOnly);
          if (old.length) await exchange.cancel({ cancels: old.map((o) => ({ a: a.asset, o: o.oid })) });
          const size = formatHlSize(Math.abs(Number(live.szi)), a.szDecimals);
          const make = (raw: string | undefined, kind: "tp" | "sl") => {
            if (!raw) return null;
            const t = Number(raw) / 1e8;
            return {
              a: a.asset,
              b: !pos.isLong,
              p: formatHlPrice(t * (pos.isLong ? 1 - SLIPPAGE * 3 : 1 + SLIPPAGE * 3), a.szDecimals),
              s: size,
              r: true,
              t: { trigger: { isMarket: true, triggerPx: formatHlPrice(t, a.szDecimals), tpsl: kind } },
            };
          };
          const next = [make(checked.takeProfitPrice, "tp"), make(checked.stopLossPrice, "sl")].filter(
            (o): o is NonNullable<typeof o> => o != null,
          );
          if (next.length) await exchange.order({ orders: next, grouping: "positionTpsl" });
          setStatus({ kind: "ok", text: next.length ? "TP/SL set on Hyperliquid." : "TP/SL cleared." });
          void refreshHlAccount(user);
        } catch (e) {
          setStatus({ kind: "err", text: hlErrorText(e) });
        }
      })();
      return { ok: true };
    },
    [positions, assets, account?.state, exchangeFor, orders, user],
  );

  const dismissSuccess = useCallback(() => setSuccess(null), []);

  if (!on) return real;

  const noAccount = Boolean(account?.loaded && !account.error && accountValue === 0 && positions.length === 0);
  const shownStatus: Status =
    status.kind === "idle" && user && noAccount
      ? { kind: "idle", text: `No USDC on Hyperliquid${HL_TRADE_TESTNET ? " testnet" : ""} yet. Use Deposit (top right) to add funds from any network.` }
      : status.kind === "idle" && user && !storedAgent(user)
        ? { kind: "idle", text: "Your first order asks your wallet to approve trading on Hyperliquid once." }
        : status;

  return {
    ...real,
    market: { ...market, tradable: Boolean(asset), maxLeverage: maxLeverage || market.maxLeverage },
    /** Collateral shown in the order form and panels. */
    collateralSymbol: "USDC",
    venue: "hyperliquid" as const,
    markUsd: (coin && midOf(coin)) ?? (real as { markUsd?: number | null }).markUsd ?? null,
    status: shownStatus,
    success,
    dismissSuccess,
    notes: [],
    positions,
    limitOrders: openLimitOrders,
    openLimitOrders,
    usdwBal: usdcBal,
    usdwDisplay: user ? (account?.loaded ? formatUsdw(withdrawable) : "…") : "—",
    shieldedBal: valueBal,
    shieldedDisplay: user ? (account?.loaded ? formatUsdw(accountValue) : "…") : "—",
    onOpen,
    onPlaceLimitOrder: onOpen,
    onClosePosition,
    onCancelLimitOrder,
    onUpdatePositionTpSl,
    loading: Boolean(user && !account?.loaded),
    busy: status.kind === "work",
  } as T;
}
