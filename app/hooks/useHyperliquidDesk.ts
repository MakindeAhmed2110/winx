import { useCallback, useEffect, useMemo, useState } from "react";
import { toHex } from "viem";
import { useWalletClient } from "wagmi";
import type { TradeSuccess } from "../components/trade/TradeSuccessModal";
import { marketById, markets } from "../lib/config";
import { SHOW_CURRENCY } from "../lib/currency-display";
import { formatUsdw } from "../lib/format";
import { useVenue } from "../lib/venue";
import { refreshHlAccount, useHlAccount, hlBalances } from "../lib/hyperliquid/account";
import {
  HL_APP_URL,
  HL_TRADE_TESTNET,
  agentExchange,
  approveTradingKey,
  forgetTradingKey,
  renewingExchange,
  formatHlPrice,
  formatHlSize,
  hlCoinFor,
  hlCoinsFor,
  hlErrorText,
  loadHlAssets,
  storedAgent,
  type HlAsset,
} from "../lib/hyperliquid/client";
import { demoActive } from "../lib/demo-account";
import { withWallet } from "./useCoinMover";
import { leverageIsSet, watchLeverage } from "../lib/hyperliquid/saved-leverage";
import { lotCloid, lotsForCoin, newLotId, readCloid, type Lot } from "../lib/hyperliquid/lots";
import type { LocalLimitOrder, LocalPosition } from "../lib/privacy/notes";
import {
  hlTriggerKind,
  hlTriggerSide,
  triggerNumber,
  triggerProblem,
  triggerSide,
  triggerWorst,
} from "../lib/trigger-order";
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
  triggerPrice: string;
  takeProfitPrice: string;
  stopLossPrice: string;
  setBottomTab: (tab: Tab) => void;
};

/** Market orders cross the book by up to this much (Hyperliquid has no true market order). */
const SLIPPAGE = 0.03;
const usd6 = (usd: number) => BigInt(Math.round(usd * 1e6)).toString();
const usd8 = (usd: number) => BigInt(Math.round(usd * 1e8)).toString();
/** Stable id for one trade on Hyperliquid, in the shape the panels expect. */
const positionId = (coin: string, lotId: string) => toHex(`hl:${coin}:${lotId}`) as `0x${string}`;
/** Size in Hyperliquid's format, rounded (not floored): trade sizes add up from fills. */
const lotSize = (size: number, szDecimals: number) => formatHlSize(size + 0.5 / 10 ** szDecimals, szDecimals);

/** Which trade a resting trigger order protects; untagged ones go to the first trade. */
function triggerLot(o: { cloid?: string | null }, lots: Lot[]) {
  const tag = readCloid(o.cloid);
  return tag && tag.kind !== "open" ? tag.lotId : (lots[0]?.id ?? "");
}

/** Orders left resting by a request that Hyperliquid partly refused (the client reports it as an error). */
function restingIds(err: unknown): number[] {
  const response = (err as { response?: { response?: { data?: { statuses?: unknown } } } } | null)?.response;
  const statuses = response?.response?.data?.statuses;
  if (!Array.isArray(statuses)) return [];
  return statuses.flatMap((s) => {
    const oid = (s as { resting?: { oid?: number } } | null)?.resting?.oid;
    return typeof oid === "number" ? [oid] : [];
  });
}

/** Our market for a Hyperliquid coin (crypto only). */
function marketForCoin(coin: string) {
  return Object.values(markets).find((m) => hlCoinsFor(m).includes(coin));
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
  const on = useVenue() === "hyperliquid" && !demoActive();
  const user = on ? real.address : undefined;
  const account = useHlAccount(user);
  const { data: walletClient } = useWalletClient();
  const [assets, setAssets] = useState<Map<string, HlAsset> | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle", text: "Ready." });
  const [success, setSuccess] = useState<TradeSuccess | null>(null);
  const { market, isLong, leverage, setLeverage, orderType, sizeUsd, limitPrice, triggerPrice, setBottomTab } = real;

  useEffect(() => {
    if (!on) return;
    let cancelled = false;
    loadHlAssets()
      .then((map) => !cancelled && setAssets(map))
      .catch(() => !cancelled && setStatus({ kind: "err", text: "Hyperliquid isn't answering." }));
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

  // The leverage saved on Hyperliquid for this coin, kept current for onOpen.
  useEffect(() => (on && user && coin ? watchLeverage(user, coin) : undefined), [on, user, coin]);

  // ── Account, in the desk's shapes ──────────────────────────────────────
  const orders = useMemo(() => account?.orders ?? [], [account?.orders]);

  /**
   * Hyperliquid holds one position per coin; Winx shows each trade on its
   * own row, rebuilt from the fill history (see lib/hyperliquid/lots).
   */
  const lotRows = useMemo(() => {
    const out: { pos: LocalPosition; lot: Lot; coin: string; isLast: boolean }[] = [];
    const fills = account?.fills ?? [];
    for (const { position: p } of account?.state?.assetPositions ?? []) {
      const meta = marketForCoin(p.coin);
      const szi = Number(p.szi);
      if (!meta || !szi) continue;
      const lots = lotsForCoin(p.coin, fills, szi, Number(p.entryPx));
      const triggers = orders.filter((o) => o.coin === p.coin && o.isTrigger && o.reduceOnly);
      lots.forEach((lot, i) => {
        const mine = triggers.filter((o) => triggerLot(o, lots) === lot.id);
        const tp = mine.find((o) => /take profit/i.test(o.orderType));
        const sl = mine.find((o) => /stop/i.test(o.orderType));
        const share = lot.size / Math.abs(szi);
        out.push({
          coin: p.coin,
          lot,
          isLast: lots.length === 1 || i === lots.length - 1,
          pos: {
            commitment: positionId(p.coin, lot.id),
            noteCommitment: "0x",
            marketId: meta.id,
            isLong: lot.isLong,
            // Hyperliquid has one leverage per coin, shared by its trades.
            leverage: p.leverage.value,
            size: usd6(lot.size * lot.entry),
            margin: usd6(Number(p.marginUsed) * share),
            entryPrice: usd8(lot.entry),
            posBlinding: "0",
            openedAt: String(Math.floor(lot.openedAt / 1000)),
            takeProfitPrice: tp ? usd8(Number(tp.triggerPx)) : undefined,
            stopLossPrice: sl ? usd8(Number(sl.triggerPx)) : undefined,
            createdAt: lot.openedAt,
          },
        });
      });
    }
    // Newest first, like the private engine's list.
    return out.sort((a, b) => b.lot.openedAt - a.lot.openedAt);
  }, [account?.state, account?.fills, orders]);

  const positions: LocalPosition[] = useMemo(() => lotRows.map((r) => r.pos), [lotRows]);

  const openLimitOrders: LocalLimitOrder[] = useMemo(() => {
    const out: LocalLimitOrder[] = [];
    for (const o of orders) {
      if (o.reduceOnly) continue;
      const meta = marketForCoin(o.coin);
      if (!meta) continue;
      const px = Number(o.isTrigger ? o.triggerPx : o.limitPx);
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
        ...(o.isTrigger ? { triggerPrice: usd8(px), triggerSide: hlTriggerSide(o.side === "B", o.orderType) } : {}),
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
    const approve = async (text: string) => {
      if (!walletClient) throw new Error("Your wallet isn't ready. Nothing was sent.");
      setStatus({ kind: "work", text });
      await withWallet(() => approveTradingKey(user, walletClient));
      const exchange = agentExchange(user);
      if (!exchange) throw new Error("Could not store the trading key.");
      return exchange;
    };
    const saved = agentExchange(user);
    if (!saved) return approve("Approve trading on Hyperliquid in your wallet (one time)…");
    return renewingExchange(saved, async () => {
      forgetTradingKey(user);
      const exchange = await approve("Your Hyperliquid trading approval ended. Approve it again in your wallet…");
      setStatus({ kind: "work", text: "Approved. Sending it again…" });
      return exchange;
    });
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

  /** Everything that can refuse an order, checked before any money or signature. */
  const readOrder = useCallback(() => {
    const a = needAsset();
    const margin = Number(sizeUsd);
    if (!Number.isFinite(margin) || margin <= 0) throw new Error("Enter a margin amount.");
    const isLimit = orderType === "limit";
    const mid = midOf(a.coin);
    const triggerErr = orderType === "trigger" ? triggerProblem(triggerPrice, mid) : null;
    if (triggerErr) throw new Error(triggerErr);
    /** Which way the price has to go; null unless it's a trigger order. */
    const waitsFor = orderType === "trigger" ? triggerSide(triggerNumber(triggerPrice), mid) : null;
    const refPx = isLimit ? Number(limitPrice.replace(/,/g, "")) : waitsFor ? triggerNumber(triggerPrice) : mid;
    if (!refPx || !Number.isFinite(refPx) || refPx <= 0) {
      throw new Error(isLimit ? "Enter a limit price." : "No price from Hyperliquid yet.");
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

    // Hyperliquid nets trades per coin: an opposite trade would close this
    // one, and leverage is shared. Say so instead of surprising the user.
    const held = account?.state?.assetPositions.find((x) => x.position.coin === a.coin)?.position;
    if (held && Number(held.szi) !== 0) {
      const heldLong = Number(held.szi) > 0;
      if (heldLong !== isLong) {
        throw new Error(
          `You have a ${heldLong ? "long" : "short"} on ${market.label}. Hyperliquid can't hold a ${isLong ? "long" : "short"} at the same time.`,
        );
      }
      if (held.leverage.value !== leverage) {
        throw new Error(
          `Your open ${market.label} trades use ${held.leverage.value}x. Hyperliquid uses one leverage per coin, so set ${held.leverage.value}x for this trade too.`,
        );
      }
    }
    return { a, margin, isLimit, waitsFor, refPx, size, tpsl, held };
  }, [needAsset, sizeUsd, orderType, midOf, limitPrice, triggerPrice, leverage, isLong, real.takeProfitPrice, real.stopLossPrice, market.label, account?.state]);

  const checkOrder = useCallback((): string | null => {
    try {
      readOrder();
      return null;
    } catch (e) {
      return hlErrorText(e);
    }
  }, [readOrder]);

  const onOpen = useCallback(async () => {
    try {
      const { a, margin, isLimit, waitsFor, refPx, size, tpsl, held } = readOrder();

      const lotId = newLotId();
      const exchange = await exchangeFor();
      setStatus({ kind: "work", text: `Placing ${isLimit ? "limit" : waitsFor ? "trigger" : "market"} order on Hyperliquid…` });
      // Hyperliquid keeps the leverage per coin. Setting it again is a second
      // round trip, so it is skipped when it is known to be right already.
      const flat = !held || Number(held.szi) === 0;
      if (flat && !leverageIsSet(user, a.coin, leverage)) {
        await exchange.updateLeverage({ asset: a.asset, isCross: false, leverage });
      }

      const px = isLimit
        ? refPx
        : waitsFor
          ? triggerWorst(refPx, isLong)
          : refPx * (isLong ? 1 + SLIPPAGE : 1 - SLIPPAGE);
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
          c: lotCloid(kind, lotId),
        };
      };
      const extra = [trigger(tpsl.takeProfitPrice, "tp"), trigger(tpsl.stopLossPrice, "sl")].filter(
        (o): o is NonNullable<typeof o> => o != null,
      );
      const placing = exchange.order({
        orders: [
          {
            a: a.asset,
            b: isLong,
            p: formatHlPrice(px, a.szDecimals),
            s: size,
            r: false,
            t: waitsFor
              ? {
                  trigger: {
                    isMarket: true,
                    triggerPx: formatHlPrice(refPx, a.szDecimals),
                    tpsl: hlTriggerKind(isLong, waitsFor),
                  },
                }
              : { limit: { tif: isLimit ? "Gtc" : "Ioc" } },
            c: lotCloid("open", lotId),
          },
          ...extra,
        ],
        grouping: extra.length ? "normalTpsl" : "na",
      });
      const result = await placing.catch(async (err: unknown) => {
        // The trigger order was taken but its TP/SL refused: never leave it
        // waiting without the stop that was asked for.
        const left = waitsFor ? restingIds(err) : [];
        if (left.length) {
          try {
            await exchange.cancel({ cancels: left.map((o) => ({ a: a.asset, o })) });
          } catch {
            void refreshHlAccount(user);
            setBottomTab("orders");
            throw new Error(`Hyperliquid refused the TP/SL, but the trigger order is still open. ${hlErrorText(err)}`);
          }
          throw new Error(`Hyperliquid refused the TP/SL, so the order was not placed. ${hlErrorText(err)}`);
        }
        throw err;
      });

      const first = result.response.data.statuses[0];
      const meta = marketForCoin(a.coin) ?? market;
      const resting = first && typeof first === "object" && "resting" in first ? first.resting.oid : null;
      if (resting != null || (waitsFor && first === "waitingForTrigger")) {
        if (resting != null) rememberLeverage(resting, leverage);
        setSuccess({
          kind: "limit",
          marketId: meta.id,
          isLong,
          leverage,
          margin: usd6(margin),
          size: usd6(margin * leverage),
          limitPrice: usd8(refPx),
          trigger: waitsFor != null,
        });
        setStatus({ kind: "ok", text: `${waitsFor ? "Trigger" : "Limit"} order resting on Hyperliquid for ${market.label}.` });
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
        throw new Error("The price moved, so the order didn't fill.");
      }
      void refreshHlAccount(user);
    } catch (e) {
      setStatus({ kind: "err", text: hlErrorText(e) });
    }
  }, [readOrder, leverage, isLong, exchangeFor, market, setBottomTab, user]);

  const onClosePosition = useCallback(
    async (pos: LocalPosition, opts?: { quiet?: boolean }) => {
      try {
        const row = lotRows.find((r) => r.pos.commitment === pos.commitment);
        // The trade's own coin: a market can have trades on more than one
        // exchange (e.g. NVDA on io and an older one on xyz).
        const meta = marketById(pos.marketId);
        const c = row?.coin ?? (meta ? hlCoinFor(meta) : "");
        const a = c ? (assets ?? (await loadHlAssets())).get(c) : undefined;
        const live = account?.state?.assetPositions.find((x) => x.position.coin === c)?.position;
        if (!a || !live || !row) throw new Error("Trade not found on Hyperliquid.");
        const szi = Number(live.szi);
        const mid = midOf(c);
        if (!mid) throw new Error("No price from Hyperliquid yet.");
        // Only this trade's size; the coin's only trade closes everything (no dust).
        const onlyOne = lotRows.filter((r) => r.coin === c).length === 1;
        const size = onlyOne
          ? formatHlSize(Math.abs(szi), a.szDecimals)
          : lotSize(Math.min(row.lot.size, Math.abs(szi)), a.szDecimals);
        const exchange = await exchangeFor();
        setStatus({ kind: "work", text: `Closing ${meta!.label} on Hyperliquid…` });
        const result = await exchange.order({
          orders: [
            {
              a: a.asset,
              b: szi < 0,
              p: formatHlPrice(mid * (szi < 0 ? 1 + SLIPPAGE : 1 - SLIPPAGE), a.szDecimals),
              s: size,
              r: true,
              t: { limit: { tif: "Ioc" } },
              c: lotCloid("close", row.lot.id === "untracked" || row.lot.id.startsWith("oid:") ? newLotId() : row.lot.id),
            },
          ],
          grouping: "na",
        });
        const first = result.response.data.statuses[0];
        if (!(first && typeof first === "object" && "filled" in first)) {
          throw new Error("The price moved, so the close didn't fill. Your trade is still open.");
        }
        // This trade's TP/SL would otherwise close another trade later.
        const lotsHere = lotRows.filter((r) => r.coin === c).map((r) => r.lot);
        const stale = orders.filter(
          (o) => o.coin === c && o.isTrigger && o.reduceOnly && (onlyOne || triggerLot(o, lotsHere) === row.lot.id),
        );
        if (stale.length) {
          await exchange.cancel({ cancels: stale.map((o) => ({ a: a.asset, o: o.oid })) }).catch(() => undefined);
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
    [assets, account?.state, lotRows, orders, midOf, exchangeFor, user],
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
          const row = lotRows.find((r) => r.pos.commitment === commitment);
          const meta = marketById(pos.marketId);
          const c = row?.coin ?? (meta ? hlCoinFor(meta) : "");
          const a = (assets ?? (await loadHlAssets())).get(c);
          const live = account?.state?.assetPositions.find((x) => x.position.coin === c)?.position;
          if (!a || !live || !row) throw new Error("Trade not found on Hyperliquid.");
          const exchange = await exchangeFor();
          setStatus({ kind: "work", text: "Updating TP/SL on Hyperliquid…" });
          // Only this trade's TP/SL, sized to this trade.
          const lotsHere = lotRows.filter((r) => r.coin === c).map((r) => r.lot);
          const old = orders.filter(
            (o) => o.coin === c && o.isTrigger && o.reduceOnly && triggerLot(o, lotsHere) === row.lot.id,
          );
          if (old.length) await exchange.cancel({ cancels: old.map((o) => ({ a: a.asset, o: o.oid })) });
          const size = lotSize(Math.min(row.lot.size, Math.abs(Number(live.szi))), a.szDecimals);
          const tagId = row.lot.id === "untracked" || row.lot.id.startsWith("oid:") ? null : row.lot.id;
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
              ...(tagId ? { c: lotCloid(kind, tagId) } : {}),
            };
          };
          const next = [make(checked.takeProfitPrice, "tp"), make(checked.stopLossPrice, "sl")].filter(
            (o): o is NonNullable<typeof o> => o != null,
          );
          if (next.length) await exchange.order({ orders: next, grouping: "na" });
          setStatus({ kind: "ok", text: next.length ? "TP/SL set on Hyperliquid." : "TP/SL cleared." });
          void refreshHlAccount(user);
        } catch (e) {
          setStatus({ kind: "err", text: hlErrorText(e) });
        }
      })();
      return { ok: true };
    },
    [positions, assets, account?.state, lotRows, exchangeFor, orders, user],
  );

  const dismissSuccess = useCallback(() => setSuccess(null), []);

  // A venue switch starts this desk clean: no message or fill card left over
  // from the last time it was on.
  useEffect(() => {
    setStatus({ kind: "idle", text: "Ready." });
    setSuccess(null);
  }, [on]);

  if (!on) return real;

  const noAccount = Boolean(account?.loaded && !account.error && accountValue === 0 && positions.length === 0);
  const shownStatus: Status =
    status.kind === "idle" && user && noAccount
      ? { kind: "idle", text: `No ${SHOW_CURRENCY ? "USDC" : "funds"} on Hyperliquid${HL_TRADE_TESTNET ? " testnet" : ""} yet. Your balance moves here by itself when you place an order.` }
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
    /** Signed in but nothing on Hyperliquid yet: the order form offers Deposit. */
    needsDeposit: Boolean(user && noAccount),
    success,
    dismissSuccess,
    notes: [],
    positions,
    limitOrders: openLimitOrders,
    openLimitOrders,
    usdwBal: usdcBal,
    usdwDisplay: user ? (account?.loaded ? formatUsdw(withdrawable) : "…") : "—",
    // Public trading is not shielded: Hyperliquid funds and positions are
    // public, so nothing is reported as shielded.
    shieldedBal: 0n,
    shieldedDisplay: user ? "0.00" : "—",
    onOpen,
    onPlaceLimitOrder: onOpen,
    checkOrder,
    // Hyperliquid orders are signed by the trading key, from any network.
    needsNetworkSwitch: false,
    canSign: Boolean(walletClient),
    onClosePosition,
    onCancelLimitOrder,
    onUpdatePositionTpSl,
    loading: Boolean(user && !account?.loaded),
    busy: status.kind === "work",
  } as T;
}
