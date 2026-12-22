import { openHlFunds } from "./HlFundsModal";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { usePrivy } from "@privy-io/react-auth";
import { usePrivyStatus } from "../auth/privy-status";
import { demoActive } from "../../lib/demo-account";
import { formatUsdw } from "../../lib/format";
import { useReadContract } from "wagmi";
import { quoteWinksFee } from "../../lib/winks-fee";
import { erc20Abi } from "viem";
import { addresses, robinhoodTestnet } from "../../lib/config";
import { USDG_MAX_LEVERAGE, USDG_MAX_MARGIN, USDG_SCALE } from "../../lib/usdg-cap";
import { useLiveMark } from "../../hooks/use-live-mark";
import { useRhQuote } from "../../hooks/useRhQuote";
import { validateTpSl, type TradeDeskState } from "../../hooks/useTradeDesk";
import { LeverageSlider } from "./LeverageSlider";
import { LensOrderButton } from "./LensOrderButton";
import { setOrderMotion } from "../../lib/order-motion";
import { SIDE, SideButton, type Side } from "./SideButton";
import { VenueToggle } from "./VenueToggle";
import { SHOW_REDUCE_ONLY } from "../../lib/coming-soon";
import { triggerNote, triggerNumber, triggerSide } from "../../lib/trigger-order";
import { SHOW_CURRENCY, withCoin } from "../../lib/currency-display";
import { BalanceSplit } from "./BalanceSplit";
import { RollingNumber } from "./RollingNumber";

/** Figma trims text boxes to cap height; this keeps boxes the same size here. */
const TRIM = "[text-box:trim-both_cap_alphabetic]";
const T12 = `text-[12px] uppercase tracking-[-0.24px] ${TRIM}`;
const T11 = `text-[11px] uppercase tracking-[-0.22px] ${TRIM}`;
/** Figma sets values in Satoshi with proportional digits, like the labels. */
const NUM = "font-sans";
/** Figma "Ease out" preset, as used by every transition in this panel. */
const FIGMA_EASE_OUT = "cubic-bezier(0,0,0.58,1)";
/** Figma strokes sit inside the box and take no layout space (inset shadows, not borders). */
const STROKE_5 = "shadow-[inset_0_0_0_1px_rgba(255,255,255,0.05)]";
const STROKE_7 = "shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)]";
/** Text fields: Figma's 15% stroke at half strength (35% → 17.5% when focused). */
const FIELD_STROKE = "shadow-[inset_0_0_0_1px_rgba(255,255,255,0.075)]";

type OrderType = TradeDeskState["orderType"];
const TABS: readonly (readonly [OrderType, string])[] = [
  ["market", "Market"],
  ["limit", "Limit"],
  ["trigger", "Trigger"],
];

/**
 * Figma "Order panel" (298:10702), 407 x 1004. Variants: Type = Market /
 * Limit / Trigger and TPSL = Off / On, switched with a 200ms Smart Animate.
 * Market, Limit and Trigger orders and private TP/SL are placed by the trading
 * hook. Reduce only and Cross margin show their Figma layout but keep Place
 * order disabled ("Coming soon").
 */
export function OrderForm({ desk }: { desk: TradeDeskState }) {
  const {
    address,
    isConnected,
    canSign,
    needsNetworkSwitch,
    ensureNetwork,
    isLong,
    setIsLong,
    orderType,
    setOrderType,
    leverage,
    setLeverage,
    market,
    sizeUsd,
    setSizeUsd,
    limitPrice,
    setLimitPrice,
    triggerPrice,
    setTriggerPrice,
    takeProfitPrice,
    setTakeProfitPrice,
    stopLossPrice,
    setStopLossPrice,
    usdwDisplay,
    usdwBal,
    shieldedBal,
    shieldedDisplay,
    markUsd,
    onOpen,
    busy,
    status,
    collateralSymbol: coll,
    venue,
    money,
  } = desk;

  const live = useLiveMark(market.extendedMarket);
  const rh = useRhQuote(market.extendedMarket ? "" : market.rh);
  const px = live ?? rh.price ?? markUsd;
  const priceDecimals = Math.max(2, market.priceDecimals);
  const isLimit = orderType === "limit";
  const limitNum = Number(limitPrice.replace(/,/g, ""));
  const hasLimit = isLimit && Number.isFinite(limitNum) && limitNum > 0;
  const isTrigger = orderType === "trigger";
  const triggerNum = triggerNumber(triggerPrice);
  const hasTrigger = isTrigger && Number.isFinite(triggerNum) && triggerNum > 0;
  /** What the order fills at: the limit or trigger price, or the mark for market orders. */
  const refPx = hasLimit ? limitNum : hasTrigger ? triggerNum : px;
  /** Which way the price has to go to open a trigger order. */
  const waitsFor = hasTrigger ? triggerSide(triggerNum, markUsd ?? px) : null;

  // The button animates to success only when the order went through: the desk
  // reports that as a new "ok" status, which React commits just after onOpen.
  const statusRef = useRef(status);
  statusRef.current = status;
  const placeOrder = async () => {
    const before = statusRef.current;
    await onOpen();
    await new Promise<void>((done) => {
      requestAnimationFrame(() => done());
      setTimeout(done, 120);
    });
    const after = statusRef.current;
    return after !== before && after.kind === "ok";
  };
  const marginUsd = Number(sizeUsd) || 0;
  const [winksFee, setWinksFee] = useState<string | null>(null);
  useEffect(() => {
    if (coll !== "USDG" || marginUsd <= 0) {
      setWinksFee(null);
      return;
    }
    let cancelled = false;
    quoteWinksFee()
      .then((fee) => {
        if (cancelled) return;
        const usd = fee.usd.toLocaleString("en-US", { style: "currency", currency: "USD" });
        setWinksFee(`Winx fee ${usd}`);
      })
      .catch(() => {
        if (!cancelled) setWinksFee(null);
      });
    return () => {
      cancelled = true;
    };
  }, [coll, marginUsd]);
  const notional = marginUsd * leverage;
  const liqApprox =
    refPx && marginUsd > 0
      ? isLong
        ? refPx * (1 - 0.9 / leverage)
        : refPx * (1 + 0.9 / leverage)
      : null;

  const base = market.label.split("-")[0];

  // Reduce only and Cross margin are UI-only: the trading hook can't
  // place them yet.
  const [reduceOnly, setReduceOnly] = useState(false);
  const [tpsl, setTpsl] = useState(false);
  /** The limit / trigger price as typed while it is shown as a % from the mark. */
  const [limitPct, setLimitPct] = useState("");
  const [triggerPct, setTriggerPct] = useState("");
  /** Gain / Loss as typed (the price fields are the source of truth). */
  const [tpGain, setTpGain] = useState("");
  const [slLoss, setSlLoss] = useState("");
  /** Gain / Loss entered as a percentage or as a USD amount. */
  const [tpUnit, setTpUnit] = useState<TpslUnit>("%");
  const [slUnit, setSlUnit] = useState<TpslUnit>("%");
  /** Limit / trigger price as a USD price or as a % offset from the mark. */
  const [priceUnit, setPriceUnit] = useState<"USD" | "%">("USD");
  /** The base amount as typed, while that side of the size box is being edited. */
  const [sizeBase, setSizeBase] = useState<string | null>(null);
  const [marginMode, setMarginMode] = useState<"Isolated" | "Cross">("Isolated");
  // Only isolated margin is supported, so Cross shows its layout like Limit does.
  const soon = reduceOnly || marginMode === "Cross";

  // Private TP/SL: checked against the fill price, with the estimated P&L.
  const tpSlCheck = tpsl
    ? validateTpSl({ isLong, refPriceUsd: refPx, tpRaw: takeProfitPrice, slRaw: stopLossPrice })
    : {};
  const dir = isLong ? 1 : -1;
  /** P&L at `target` as % of margin or in USD (the Gain / Loss units). */
  const gainAt = (raw: string, unit: TpslUnit) => {
    const target = Number(raw.replace(/,/g, ""));
    if (!refPx || refPx <= 0 || !Number.isFinite(target) || target <= 0 || notional <= 0) return "";
    const pnl = dir * ((target - refPx) / refPx) * notional;
    if (unit === "%") return marginUsd > 0 ? ((pnl / marginUsd) * 100).toFixed(2) : "";
    return pnl.toFixed(2);
  };
  /** The price that makes `gain` (% of margin or USD; a loss when `sign` is -1). */
  const priceFor = (raw: string, unit: TpslUnit, sign: 1 | -1) => {
    const g = Number(raw);
    if (!raw || !Number.isFinite(g) || !refPx || refPx <= 0 || notional <= 0) return "";
    const pnl = sign * Math.abs(unit === "%" ? (g / 100) * marginUsd : g);
    const target = refPx * (1 + (dir * pnl) / notional);
    return target > 0 ? target.toFixed(priceDecimals) : "";
  };
  // Prices set from the chart: TP/SL opens and Gain / Loss follow them.
  // Prices worked out from a typed Gain / Loss leave what was typed alone.
  const fromGain = useRef({ tp: false, sl: false });
  useEffect(() => {
    if ((takeProfitPrice || stopLossPrice) && !tpsl) setTpsl(true);
  }, [takeProfitPrice, stopLossPrice]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (fromGain.current.tp) fromGain.current.tp = false;
    else setTpGain(gainAt(takeProfitPrice, tpUnit));
  }, [takeProfitPrice]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (fromGain.current.sl) {
      fromGain.current.sl = false;
      return;
    }
    const loss = gainAt(stopLossPrice, slUnit);
    setSlLoss(loss ? String(Math.abs(Number(loss))) : "");
  }, [stopLossPrice]); // eslint-disable-line react-hooks/exhaustive-deps
  const onTpPrice = (text: string) => {
    setTakeProfitPrice(text);
    setTpGain(gainAt(text, tpUnit));
  };
  const onSlPrice = (text: string) => {
    setStopLossPrice(text);
    const loss = gainAt(text, slUnit);
    setSlLoss(loss ? String(Math.abs(Number(loss))) : "");
  };
  const onTpGain = (text: string) => {
    setTpGain(text);
    const next = priceFor(text, tpUnit, 1);
    fromGain.current.tp = next !== takeProfitPrice;
    setTakeProfitPrice(next);
  };
  const onSlLoss = (text: string) => {
    setSlLoss(text);
    const next = priceFor(text, slUnit, -1);
    fromGain.current.sl = next !== stopLossPrice;
    setStopLossPrice(next);
  };
  const pxText = px
    ? px.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
    : "0";

  // Price fields: USD <-> % from the mark, converting what was typed.
  const swapPriceUnit = () => {
    const next = priceUnit === "USD" ? "%" : "USD";
    const convert = (text: string) => {
      const n = Number(text);
      if (!text || !Number.isFinite(n) || !px) return "";
      return next === "%"
        ? ((n / px - 1) * 100).toFixed(2)
        : (px * (1 + n / 100)).toFixed(1);
    };
    if (next === "%") {
      setLimitPct(convert(limitPrice));
      setTriggerPct(convert(triggerPrice));
    }
    setPriceUnit(next);
  };
  const onLimit = (text: string) => {
    if (priceUnit === "USD") {
      setLimitPrice(text);
      return;
    }
    setLimitPct(text);
    const n = Number(text);
    setLimitPrice(text && Number.isFinite(n) && px ? (px * (1 + n / 100)).toFixed(priceDecimals) : "");
  };
  const onTrigger = (text: string) => {
    if (priceUnit === "USD") {
      setTriggerPrice(text);
      return;
    }
    setTriggerPct(text);
    const n = Number(text);
    setTriggerPrice(text && Number.isFinite(n) && px ? (px * (1 + n / 100)).toFixed(priceDecimals) : "");
  };
  // Another market clears the price: clear the % typed for it too.
  useEffect(() => {
    if (!triggerPrice) setTriggerPct((typed) => (Number(typed) ? "" : typed));
  }, [triggerPrice]);
  // A price picked from the order book arrives in USD: show it that way.
  const lastLimit = useRef(limitPrice);
  useEffect(() => {
    if (limitPrice === lastLimit.current) return;
    const typedPct = priceUnit === "%" && limitPct !== "" && px
      ? (px * (1 + Number(limitPct) / 100)).toFixed(priceDecimals)
      : null;
    if (priceUnit === "%" && limitPrice !== typedPct) setPriceUnit("USD");
    lastLimit.current = limitPrice;
  }, [limitPrice]); // eslint-disable-line react-hooks/exhaustive-deps
  const pricePlaceholder = priceUnit === "USD" ? pxText : "0.00";

  // Size: USDW margin <-> base amount (margin x leverage / price). Both sides
  // of the size box are editable; the other follows.
  const baseDigits = market.label.startsWith("BTC") ? 5 : 4;
  const derivedBase =
    px && marginUsd > 0 ? ((marginUsd * leverage) / px).toFixed(baseDigits) : "";
  // Collateral is USDG on the private desk (USDC on Hyperliquid).
  // Above 1x, USDG margin is capped at $20 and leverage stops at 2x. At 1x
  // there is no size cap. The scale still shows the higher steps, struck through.
  const [payToken, setPayToken] = useState<TokenOption["id"]>(coll === "USDC" ? "usdc" : "usdg");
  // A venue switch changes the collateral; the pay token follows it.
  useEffect(() => setPayToken(coll === "USDC" ? "usdc" : "usdg"), [coll]);
  const capped = coll === "USDG";
  const marginCapped = capped && leverage > 1;
  const maxLeverage = capped ? Math.min(USDG_MAX_LEVERAGE, market.maxLeverage) : market.maxLeverage;
  const capMargin = (text: string) =>
    marginCapped && Number(text) > USDG_MAX_MARGIN ? USDG_MAX_MARGIN.toFixed(2) : text;
  const onSizeBase = (text: string) => {
    setSizeBase(text);
    const n = Number(text);
    if (!px || !Number.isFinite(n)) return;
    setSizeUsd(n > 0 ? capMargin(((n * px) / leverage).toFixed(2)) : "");
  };
  useEffect(() => {
    if (leverage > maxLeverage) setLeverage(maxLeverage);
  }, [leverage, maxLeverage, setLeverage]);
  useEffect(() => {
    if (marginCapped && marginUsd > USDG_MAX_MARGIN) setSizeUsd(USDG_MAX_MARGIN.toFixed(2));
  }, [marginCapped, marginUsd, setSizeUsd]);

  const payLabel = payToken === "usdg" ? "USDG" : "USDC";
  const payIsColl = payLabel === coll;
  const { data: walletUsdwRaw } = useReadContract({
    address: addresses.usdw,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: address ? [address] : undefined,
    chainId: robinhoodTestnet.id,
    query: { enabled: Boolean(address) && !payIsColl && payToken === "usdg", refetchInterval: 8_000 },
  });
  const payRaw: bigint | null = payIsColl
    ? (usdwBal ?? 0n)
    : payToken === "usdg"
      ? (walletUsdwRaw ?? null)
      : null;
  // Available USDG is read for the trading wallet even before wagmi
  // adopts it. The header can already show that address while `address` is empty.
  const walletKnown = Boolean(address) || usdwDisplay !== "—";
  // Always Available (shielded + unshielded), with the two listed under it.
  const totalText = !walletKnown ? "—" : withCoin(formatUsdw((usdwBal ?? 0n) + shieldedBal), coll);
  const shieldedText = !walletKnown ? "—" : withCoin(shieldedDisplay, coll);
  const balanceText = !walletKnown
    ? "—"
    : payIsColl
          ? withCoin(usdwDisplay, coll)
          : payToken !== "usdg"
            ? withCoin("—", payLabel)
            : withCoin(payRaw == null ? "…" : formatUsdw(payRaw), payLabel);

  // Presets: a share of the balance the Available row counts.
  // With one balance that is the most this order can use, wherever the money is.
  const availableUsd = money.on ? money.max : payRaw ? Number(payRaw) / 1e6 : 0;
  const setSizeShare = (share: number) => {
    setSizeBase(null);
    setSizeUsd(
      availableUsd > 0 ? capMargin((Math.floor(availableUsd * share * 100) / 100).toFixed(2)) : "",
    );
  };

  // Smart Animate between variants: moved blocks slide, new ones fade in.
  const flipRoot = useRef<HTMLDivElement>(null);
  const flip = useFlip(flipRoot);
  useLayoutEffect(() => flip.play(), [orderType, tpsl]); // eslint-disable-line react-hooks/exhaustive-deps
  const switchType = (k: OrderType) => {
    if (k === orderType) return;
    flip.capture();
    setOrderType(k);
    // Limit starts at the mark, as on main's form.
    if (k === "limit" && !limitPrice && px) setLimitPrice(px.toFixed(priceDecimals));
  };
  const toggleTpsl = () => {
    flip.capture();
    setTpsl((v) => {
      if (v) {
        setTakeProfitPrice("");
        setStopLossPrice("");
        setTpGain("");
        setSlLoss("");
      }
      return !v;
    });
  };

  return (
    <div
      data-lens-scope=""
      className={`relative flex h-full min-h-0 flex-col bg-black/[0.82] py-2.5 backdrop-blur-[40.95px] ${STROKE_7}`}
    >
      {/* Figma: where orders go, as the panel's main tabs. */}
      <VenueToggle tabs className="mx-[10px]" />

      <div
        ref={flipRoot}
        // The form itself doesn't scroll: when the window is short only the
        // summary list under Place order scrolls. Side padding sits inside the
        // clip because the slider knob overhangs the content edge at max.
        className="relative flex min-h-0 flex-1 flex-col gap-[23px] overflow-hidden px-[10px] pt-[19px] pb-[27px]"
      >
        <div className="flex min-h-0 flex-col gap-[19px]">
          <SideSwitch isLong={isLong} onChange={setIsLong} />

          <div className="flex flex-col gap-8">
            <div className="flex flex-col gap-6">
              <div className="flex flex-col gap-2">
                {money.on ? (
                  <BalanceSplit
                    panel
                    money={money}
                    known={walletKnown || money.privateUsd != null}
                    onUnshield={address && venue !== "hyperliquid" ? () => void desk.onWithdraw() : undefined}
                    unshieldBusy={busy}
                  />
                ) : (
                  // Same look as BalanceSplit's panel.
                  <div className="balance-split is-panel">
                    <div className="balance-split-head">
                      <span className="balance-split-key">
                        <span>Available</span>
                      </span>
                      <span className="balance-split-value">{totalText}</span>
                    </div>
                    <dl className="balance-split-rows">
                      <div>
                        <dt>Shielded</dt>
                        <dd>{shieldedText}</dd>
                      </div>
                      <div>
                        <dt>Unshielded</dt>
                        <dd>{balanceText}</dd>
                      </div>
                    </dl>
                  </div>
                )}
                {desk.needsDeposit ? (
                  // Hyperliquid, nothing deposited yet: one click to fund it,
                  // from Robinhood Chain, Ethereum, Arbitrum or BNB Chain.
                  <button type="button" className="order-deposit-prompt" onClick={() => openHlFunds()}>
                    <span>Receive crypto to start trading</span>
                    <span>From Robinhood, Ethereum, Arbitrum or BNB Chain</span>
                  </button>
                ) : null}
                {orderType === "trigger" ? (
                  <div data-flip="trigger-by">
                    {/* The only price either side checks triggers against, so no choice here. */}
                    <Row k="Trigger by" v="Mark price" />
                  </div>
                ) : null}
              </div>
              <div className="flex flex-col gap-[14px]">
                {/* Figma (1684:163179): the order type as plain words. */}
                <div role="radiogroup" aria-label="Order type" className="flex items-center gap-2.5">
                  {TABS.map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      role="radio"
                      aria-checked={orderType === k}
                      onClick={() => switchType(k)}
                      className={`relative text-[14px] uppercase tracking-[-0.28px] text-white outline-none transition-opacity duration-150 before:absolute before:-inset-x-[5px] before:-inset-y-2 before:content-[''] hover:opacity-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/35 motion-reduce:transition-none ${TRIM} ${
                        orderType === k ? "" : "opacity-50"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {orderType === "limit" ? (
                  <Field
                    key="limit"
                    flip="limit-price"
                    label="Limit price"
                    value={priceUnit === "USD" ? limitPrice : limitPct}
                    onChange={onLimit}
                    placeholder={pricePlaceholder}
                    unit={priceUnit}
                    icon="arrows"
                    onSwap={swapPriceUnit}
                  />
                ) : null}
                {orderType === "trigger" ? (
                  <Field
                    key="trigger"
                    flip="trigger-price"
                    label="Trigger price"
                    value={priceUnit === "USD" ? triggerPrice : triggerPct}
                    onChange={onTrigger}
                    placeholder={pricePlaceholder}
                    unit={priceUnit}
                    icon="arrows"
                    onSwap={swapPriceUnit}
                  />
                ) : null}
                {isTrigger ? (
                  <p data-flip="trigger-note" className={`${T11} text-white/50`}>
                    {triggerNote({ isLong, waitsFor, price: triggerNum, decimals: priceDecimals, isPublic: venue === "hyperliquid" })}
                  </p>
                ) : null}
                <SizeBox
                  title={isLong ? "Buy amount" : "Sell amount"}
                  base={base}
                  baseIcon={market.icon}
                  usd={sizeUsd}
                  onUsd={(text) => {
                    setSizeBase(null);
                    setSizeUsd(capMargin(text));
                  }}
                  token={payToken}
                  onToken={setPayToken}
                  note={
                    [
                      marginCapped ? `Capped at $${USDG_MAX_MARGIN} margin on ${USDG_MAX_LEVERAGE}x.` : "",
                      winksFee ? `${winksFee}${money.feeCovered ? ", paid when you unshield." : ""}` : "",
                    ]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                  baseValue={sizeBase ?? derivedBase}
                  onBase={onSizeBase}
                  onBaseBlur={() => setSizeBase(null)}
                  available={availableUsd}
                  onShare={setSizeShare}
                  unit={payLabel}
                />
              </div>
            </div>

              <div data-flip="slider">
                {market.tradable ? (
                  <LeverageSlider
                    value={leverage}
                    min={1}
                    max={capped ? USDG_SCALE[USDG_SCALE.length - 1] : maxLeverage}
                    cap={maxLeverage}
                    ticks={capped ? USDG_SCALE : undefined}
                    onChange={setLeverage}
                    lit
                  />
                ) : (
                  <p className={`${T11} text-white/50`}>
                    {venue === "hyperliquid"
                      ? "Price market. This pair can't be traded yet."
                      : `${market.label} isn't open in Private yet.`}
                  </p>
                )}
              </div>

            <div className="flex flex-col gap-6">
              <div data-flip="tp-row" className="flex h-4 items-center justify-between">
                <div className="flex items-center gap-[23px]">
                  {SHOW_REDUCE_ONLY ? (
                    <CheckButton checked={reduceOnly} onToggle={() => setReduceOnly((v) => !v)}>
                      Reduce only
                    </CheckButton>
                  ) : null}
                  <CheckButton checked={tpsl} onToggle={toggleTpsl}>
                    TP/SL
                  </CheckButton>
                </div>
                <button
                  type="button"
                  onClick={() => setMarginMode((m) => (m === "Isolated" ? "Cross" : "Isolated"))}
                  aria-label={`Margin mode: ${marginMode}. Switch to ${marginMode === "Isolated" ? "cross" : "isolated"}`}
                  className={SWAP_BUTTON}
                >
                  <span className={`${T11} text-white`}>{marginMode}</span>
                  <SwapIcon flipped={marginMode === "Cross"} />
                </button>
              </div>
              {tpsl ? (
                <div data-flip="tp-fields" className="flex flex-col gap-2.5">
                  <div className="grid grid-cols-2 gap-2.5">
                    <Field label="TP price" value={takeProfitPrice} onChange={onTpPrice} />
                    <Field
                      label="Gain"
                      value={tpGain}
                      onChange={onTpGain}
                      unit={tpUnit}
                      units={TPSL_UNITS}
                      onUnit={(unit) => {
                        setTpUnit(unit);
                        setTpGain(gainAt(takeProfitPrice, unit));
                      }}
                    />
                  </div>
                  <div aria-hidden className="relative h-0">
                    <span className="absolute inset-x-0 top-[-0.5px] h-px bg-white/10" />
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <Field label="SL price" value={stopLossPrice} onChange={onSlPrice} />
                    <Field
                      label="Loss"
                      value={slLoss}
                      onChange={onSlLoss}
                      unit={slUnit}
                      units={TPSL_UNITS}
                      onUnit={(unit) => {
                        setSlUnit(unit);
                        const loss = gainAt(stopLossPrice, unit);
                        setSlLoss(loss ? String(Math.abs(Number(loss))) : "");
                      }}
                    />
                  </div>
                  <p className={`${T11} ${tpSlCheck.error ? "text-[#f63d6d]" : "text-white/50"}`}>
                    {tpSlCheck.error ??
                      (venue === "hyperliquid"
                        ? "Sits on Hyperliquid as a trigger order, so it fires with this tab closed."
                        : "The Winx server watches this price and closes the position with this tab shut. The server stores the stop and the close secret.")}
                  </p>
                </div>
              ) : null}
            </div>

            <div data-flip="place" className="flex flex-col gap-2">
              {/* One balance: say what will be moved, and its cost, before the click. */}
              {money.planText && market.tradable && status.kind !== "work" ? (
                <p className={`${T11} text-white/70`}>{money.planText}</p>
              ) : null}
              <PlaceOrderButton
                isConnected={isConnected}
                canSign={canSign}
                needsNetworkSwitch={needsNetworkSwitch}
                busy={busy}
                soon={soon}
                quoteOnly={!market.tradable}
                quoteLabel={venue === "hyperliquid" ? undefined : "Not open in Private yet"}
                orderType={orderType}
                onOpen={placeOrder}
                onSwitchNetwork={ensureNetwork}
              />
              {money.note ? (
                <p role="status" className={`${T11} text-white/70`}>
                  {money.note}
                </p>
              ) : null}
            </div>
          </div>

          <div data-flip="summary" className="no-scrollbar flex min-h-0 flex-col gap-2 overflow-y-auto">
            <Row
              k="Est. liquidation"
              v={liqApprox ? `$${liqApprox.toLocaleString(undefined, { maximumFractionDigits: 2 })}` : "N/A"}
              num
            />
            <Row k="Order value" v={notional ? withCoin(formatUsdw(notional, 0), coll) : "N/A"} num />
            <Row k="Margin required" v={marginUsd ? withCoin(formatUsdw(marginUsd), coll) : "N/A"} num />
            {venue === "hyperliquid" ? <Row k="Private" v="Off · Public" /> : <Row k="Private" v="On" />}
            <Row k="Leverage" v={`${leverage}x`} num />
            <Row k="Market" v={market.label} />
            <Row k="Side" v={isLong ? "Long" : "Short"} />
            {venue === "hyperliquid" ? null : <Row k="Proof" v="Groth16" />}
          </div>
        </div>

        {/* Not in Figma: proof progress and errors, kept below the Figma layout
            so nothing above it moves. */}
        {status.kind !== "idle" ? (
          <p
            role="status"
            data-flip="status"
            className={`border px-2.5 py-2 text-[11px] leading-snug ${
              status.kind === "err"
                ? "border-short/40 text-short"
                : status.kind === "ok"
                  ? "border-long/40 text-long"
                  : "border-warn/40 text-warn"
            }`}
          >
            {status.text}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Smart Animate for variant switches (FLIP, transform and opacity only).
 * Call `capture` right before the state change and `play` after the DOM
 * updates. Blocks tagged `data-flip` that moved slide from their old spot;
 * blocks that are new fade in. Removed blocks disappear at once.
 */
function useFlip(root: RefObject<HTMLElement | null>) {
  const before = useRef<Map<string, number> | null>(null);
  const measure = () => {
    const r = root.current;
    if (!r) return null;
    const top = r.getBoundingClientRect().top;
    const map = new Map<string, number>();
    r.querySelectorAll<HTMLElement>("[data-flip]").forEach((el) => {
      map.set(el.dataset.flip ?? "", el.getBoundingClientRect().top - top);
    });
    return map;
  };
  return {
    capture() {
      before.current = measure();
    },
    play() {
      const prev = before.current;
      before.current = null;
      const r = root.current;
      if (!prev || !r) return;
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const top = r.getBoundingClientRect().top;
      const timing = { duration: 200, easing: FIGMA_EASE_OUT };
      r.querySelectorAll<HTMLElement>("[data-flip]").forEach((el) => {
        const y = el.getBoundingClientRect().top - top;
        const old = prev.get(el.dataset.flip ?? "");
        if (old === undefined) {
          el.animate([{ opacity: 0 }, { opacity: 1 }], timing);
        } else if (Math.abs(old - y) > 0.5) {
          el.animate([{ transform: `translateY(${old - y}px)` }, { transform: "none" }], timing);
        }
      });
    },
  };
}

/** Figma input box: 32px tall, 10px side padding, 15% inside stroke. */
function Field({
  label,
  value,
  onChange,
  placeholder,
  unit,
  icon,
  flip,
  ariaLabel,
  units,
  onUnit,
  onSwap,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  unit?: string;
  icon?: "arrows" | "caret";
  flip?: string;
  ariaLabel?: string;
  /** With onUnit, the unit becomes a dropdown over these choices. */
  units?: readonly TpslUnit[];
  onUnit?: (unit: TpslUnit) => void;
  /** With an arrows icon, makes the unit a button that swaps it. */
  onSwap?: () => void;
}) {
  // Values that change from elsewhere (the chart) roll their digits; the
  // input shows plainly again while it's being typed in.
  const [typing, setTyping] = useState(false);
  const roll = !typing && value !== "";
  return (
    <label
      data-flip={flip}
      className={`flex h-8 min-w-0 shrink-0 cursor-text items-center justify-between gap-2.5 bg-white/5 px-2.5 ${FIELD_STROKE} focus-within:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.175)]`}
    >
      <span className={`shrink-0 ${T11} text-white/50`}>{label}</span>
      <span className="flex h-4 min-w-0 flex-1 items-center justify-end gap-1.5">
        <span className="relative flex h-4 min-w-0 flex-1 items-center">
          <input
            className={`${NUM} h-4 w-full min-w-0 bg-transparent text-right text-[11px] leading-4 outline-none placeholder:text-white/50 ${
              roll ? "text-transparent caret-white" : "text-white/50"
            }`}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onFocus={() => setTyping(true)}
            onBlur={() => setTyping(false)}
            inputMode="decimal"
            placeholder={placeholder}
            aria-label={ariaLabel ?? label}
          />
          {roll ? (
            <RollingNumber
              text={value}
              className={`${NUM} pointer-events-none absolute inset-y-0 right-0 items-center overflow-hidden text-[11px] leading-4 text-white/50`}
            />
          ) : null}
        </span>
        {unit && units && onUnit ? (
          <UnitPicker label={label} value={unit as TpslUnit} options={units} onChange={onUnit} />
        ) : unit && onSwap ? (
          <button
            type="button"
            onClick={(e) => {
              // Inside the field's label: swap without focusing the input.
              e.preventDefault();
              onSwap();
            }}
            aria-label={`${label} in ${unit}. Swap unit`}
            className={SWAP_BUTTON}
          >
            <span className={`${T12} text-white`}>{unit}</span>
            <SwapIcon flipped={false} spinKey={unit} />
          </button>
        ) : unit ? (
          <span className="flex shrink-0 items-center gap-1">
            <span className={`${T12} text-white`}>{unit}</span>
            {icon ? <Icon name={icon} size={16} /> : null}
          </span>
        ) : null}
      </span>
    </label>
  );
}

const SIZE_SHARES = [0.25, 0.5, 0.75, 1] as const;
const amountText = "text-[14px] uppercase tracking-[-0.28px] [text-box:trim-both_cap_alphabetic]";
const decimal = (text: string) => text.replace(/[^\d.]/g, "").replace(/(\..*)\./g, "$1");

/**
 * Figma amount box (1148:98266): a Token chip (the collateral or the coin)
 * (USDC or USDW) and the Buy / Sell amount typed in it, then the
 * 25 / 50 / 75 / 100% presets (of the available balance) and the pencil,
 * which opens a small label under it to type any share of the balance.
 * White 5% fill and 5% strokes.
 */
function SizeBox({
  title,
  base,
  baseIcon,
  usd,
  onUsd,
  baseValue,
  onBase,
  onBaseBlur,
  available,
  onShare,
  unit = "USDG",
  token,
  onToken,
  note,
}: {
  title: string;
  base: string;
  baseIcon: string;
  usd: string;
  onUsd: (v: string) => void;
  baseValue: string;
  onBase: (v: string) => void;
  onBaseBlur: () => void;
  available: number;
  onShare: (share: number) => void;
  /** Collateral symbol shown in the box. */
  unit?: string;
  /** What the amount is paid in (the Token chip). */
  token: TokenOption["id"];
  onToken: (id: TokenOption["id"]) => void;
  /** A line under the box, e.g. the USDW limits. */
  note?: string;
}) {
  const amountRef = useRef<HTMLInputElement>(null);
  const usdNum = Number(usd) || 0;
  const share = available > 0 ? usdNum / available : 0;
  const [pctOpen, setPctOpen] = useState(false);
  const pctRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!pctOpen) return;
    const away = (event: PointerEvent) => {
      if (!pctRef.current?.contains(event.target as Node)) setPctOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPctOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [pctOpen]);
  return (
    <div data-flip="size" className="flex shrink-0 flex-col gap-2">
    <div
      className="relative flex shrink-0 flex-col bg-white/5 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.05)] focus-within:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.1)]"
    >
      {/* Figma (1148:98266): TOKEN over a chip that picks what the amount is
          paid in (USDC or USDW), the amount on the right. */}
      <div className="flex flex-col gap-2.5 p-2.5 shadow-[inset_0_-1px_0_rgba(255,255,255,0.05)]">
        <div className={`flex items-start justify-between ${T11} text-white/50`}>
          <span className={TRIM}>{SHOW_CURRENCY ? "Token" : "Currency"}</span>
          <span className={TRIM}>{title}</span>
        </div>
        <div className="flex items-center justify-between gap-3">
          {SHOW_CURRENCY ? (
          <TokenChip
            options={
              unit === "USDC"
                ? [{ id: "usdc", label: "USDC", icon: "/assets/usdc.svg" }]
                : [{ id: "usdg", label: "USDG", icon: "/assets/usdg.png" }]
            }
            value={token}
            onChange={(next) => {
              onToken(next);
              window.setTimeout(() => amountRef.current?.focus(), 0);
            }}
          />
          ) : (
            <span className="flex shrink-0 items-center gap-[5px]">
              <img src="/assets/usdw.svg" alt="" aria-hidden width={15} height={15} className="size-[15px] shrink-0" />
              <span className={`${T12} text-white`}>USDW</span>
            </span>
          )}
          <label className="flex h-4 min-w-0 flex-1 cursor-text items-center justify-end">
            <span aria-hidden className={`${NUM} ${amountText} ${usd ? "text-white" : "text-white/50"}`}>$</span>
            <input
              ref={amountRef}
              className={`${NUM} ${amountText} h-4 min-w-[1ch] max-w-full bg-transparent text-right text-white outline-none [field-sizing:content] placeholder:text-white/50`}
              value={usd}
              onChange={(e) => onUsd(decimal(e.target.value))}
              inputMode="decimal"
              placeholder="0.00"
              aria-label={SHOW_CURRENCY ? `${title} in ${token === "usdg" ? "USDG" : "USDC"}` : `${title} in USDW`}
            />
          </label>
        </div>
      </div>
      <div ref={pctRef} className="flex items-center">
        {SIZE_SHARES.map((s) => {
          const on = available > 0 && Math.abs(share - s) < 0.001;
          return (
            <Fragment key={s}>
              <button
                type="button"
                onClick={() => onShare(s)}
                disabled={available <= 0}
                aria-pressed={on}
                className={`group flex h-7 min-w-0 flex-1 items-center justify-center px-3 transition-colors duration-150 ease-out hover:bg-white/5 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent ${
                  on ? "bg-white/10 hover:bg-white/10" : ""
                }`}
              >
                {/* 50% like the other labels, 80% on hover, full while pressed;
                    the chosen share stays full white. */}
                <span
                  className={`${T12} text-white transition-opacity duration-150 ease-out ${
                    on ? "" : "opacity-50 group-hover:opacity-80 group-active:opacity-100 group-disabled:opacity-50"
                  }`}
                >
                  {s * 100}%
                </span>
              </button>
              <span aria-hidden className="h-5 w-px shrink-0 bg-white/5" />
            </Fragment>
          );
        })}
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setPctOpen((v) => !v)}
            disabled={available <= 0}
            aria-label="Type a share of the balance"
            aria-haspopup="dialog"
            aria-expanded={pctOpen}
            className={`group flex h-7 w-10 shrink-0 items-center justify-center transition-colors duration-150 ease-out hover:bg-white/5 disabled:cursor-not-allowed disabled:hover:bg-transparent ${
              pctOpen ? "bg-white/10 hover:bg-white/10" : ""
            }`}
          >
            <img
              src="/icons/pencil-line-16.svg"
              alt=""
              aria-hidden
              width={16}
              height={16}
              className={`transition-opacity duration-150 ease-out ${
                pctOpen ? "" : "opacity-50 group-hover:opacity-80 group-active:opacity-100 group-disabled:opacity-25"
              }`}
            />
          </button>
          <SharePicker
            width={pctRef.current?.querySelector("button")?.offsetWidth}
            open={pctOpen}
            share={share}
            onShare={onShare}
            onDone={() => setPctOpen(false)}
          />
        </div>
      </div>
    </div>
    {note ? <p className={`${T11} text-white/50`}>{note}</p> : null}
    </div>
  );
}

type TokenOption = { id: "usdc" | "usdg"; label: string; icon: string };

/**
 * Figma "Chip" (1148:98274): 10% white, the token's 15px logo and its name.
 * Mainnet has one USD collateral, $USDG, so a single option is a label, not a menu.
 */
function TokenChip({
  options,
  value,
  onChange,
}: {
  options: TokenOption[];
  value: TokenOption["id"];
  onChange: (id: TokenOption["id"]) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.id === value) ?? options[0];
  if (options.length < 2) {
    return (
      <span className="flex items-center gap-[5px] bg-white/10 py-0.5 pr-1.5 pl-1.5">
        <img src={current.icon} alt="" aria-hidden width={15} height={15} className="size-[15px] shrink-0 rounded-full" />
        <span className={`${T12} text-white`}>{current.label}</span>
      </span>
    );
  }
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={rootRef} className={`relative flex shrink-0 ${open ? "z-30" : "z-20"}`}>
      <button
        type="button"
        aria-label={`Token: ${current.label}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1 bg-white/10 py-0.5 pr-1 pl-1.5 outline-none transition-colors duration-150 ease-out hover:bg-white/15 focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/35"
      >
        <span className="flex items-center gap-[5px]">
          <img src={current.icon} alt="" aria-hidden width={15} height={15} className="size-[15px] shrink-0 rounded-full" />
          <span className={`${T12} text-white`}>{current.label}</span>
        </span>
        <img
          src="/icons/caret-down-16.svg"
          alt=""
          aria-hidden
          width={14}
          height={14}
          className={`size-3.5 shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>
      <ul
        role="listbox"
        aria-label="Token"
        className={`absolute top-[calc(100%+6px)] left-0 flex min-w-full flex-col bg-black/[0.82] p-1 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)] backdrop-blur-[20px] transition-[opacity,translate] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
          open ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-1 opacity-0"
        }`}
      >
        {options.map((option) => {
          const selected = option.id === value;
          return (
            <li key={option.id} role="option" aria-selected={selected}>
              <button
                type="button"
                tabIndex={open ? 0 : -1}
                onClick={() => {
                  onChange(option.id);
                  setOpen(false);
                }}
                className={`flex h-7 w-full items-center gap-[5px] whitespace-nowrap px-2 transition-[opacity,background-color] duration-150 hover:bg-white/5 ${
                  selected ? "bg-white/10 opacity-100" : "opacity-50 hover:opacity-80"
                }`}
              >
                <img src={option.icon} alt="" aria-hidden width={15} height={15} className="size-[15px] shrink-0 rounded-full" />
                <span className={`${T12} text-white`}>{option.label}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * The pencil's label: the leverage knob's value label (lavender 40%, glow)
 * at the size of a share button (28px tall, as wide as 25% / 50% / 75%, 12px
 * text), centred under the pencil, with the share of the balance typed
 * straight into it. Typing sets the amount at once; Enter or
 * Escape closes it.
 */
function SharePicker({
  width,
  open,
  share,
  onShare,
  onDone,
}: {
  /** A share button's width, so the label matches it. */
  width?: number;
  open: boolean;
  share: number;
  onShare: (share: number) => void;
  onDone: () => void;
}) {
  const pct = Math.min(100, Math.max(0, Math.round(share * 1000) / 10));
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    setText(pct ? String(pct) : "");
    const t = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(t);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const type = (raw: string) => {
    const clean = decimal(raw);
    setText(clean);
    const n = Number(clean);
    if (clean !== "" && Number.isFinite(n)) onShare(Math.min(100, Math.max(0, n)) / 100);
  };
  return (
    <div
      className={`absolute top-[calc(100%+4px)] left-1/2 z-30 flex w-0 justify-center transition-[opacity,translate] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
        open ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-1 opacity-0"
      }`}
    >
      <label
        className="relative flex h-7 shrink-0 cursor-text items-center justify-center px-3"
        style={{ width: width ?? 69 }}
      >
        <span
          aria-hidden
          className="absolute inset-0 bg-[rgba(227,144,255,0.4)] shadow-[0_0_27.6px_rgba(238,99,252,0.3)] backdrop-blur-[1.5px]"
        />
        <input
          ref={inputRef}
          tabIndex={open ? 0 : -1}
          value={text}
          onChange={(e) => type(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onDone();
          }}
          inputMode="decimal"
          placeholder="0"
          aria-label="Share of the balance, in percent"
          className={`${NUM} ${T12} relative min-w-[1ch] max-w-full bg-transparent text-right text-white outline-none [field-sizing:content] placeholder:text-white/50`}
        />
        <span className={`${T12} relative text-white`}>%</span>
      </label>
    </div>
  );
}

/** A unit / mode with the swap arrows: 80% on hover, the arrows turn on each swap. */
const SWAP_BUTTON =
  "flex shrink-0 items-center gap-1 outline-none transition-opacity duration-200 hover:opacity-80 focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/35";

/** Swap arrows (16px) that make a half turn whenever spinKey or flipped changes. */
function SwapIcon({ flipped, spinKey }: { flipped: boolean; spinKey?: string }) {
  const [turns, setTurns] = useState(0);
  const last = useRef(spinKey);
  useEffect(() => {
    if (spinKey === undefined || last.current === spinKey) return;
    last.current = spinKey;
    setTurns((t) => t + 1);
  }, [spinKey]);
  const half = (flipped ? 1 : 0) + turns;
  return (
    <img
      src="/icons/arrows-left-right-16.svg"
      alt=""
      aria-hidden
      width={16}
      height={16}
      className="shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
      style={{ transform: `rotate(${half * 180}deg)` }}
    />
  );
}

/**
 * Row label as a dropdown (Available, Trigger by): the label and its 20px
 * caret at 50% (80% on hover or open) open the same glass menu as the TP/SL
 * unit picker, left-aligned under the label.
 */
function RowMenu<T extends string>({
  text,
  label,
  options,
  value,
  onChange,
}: {
  text: string;
  label: string;
  options: readonly T[];
  value: T;
  onChange: (value: T) => void;
  pickKey?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`relative ${open ? "z-30" : "z-20"}`}>
      <button
        type="button"
        aria-label={`${label}: ${value}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`flex items-center gap-1.5 outline-none transition-opacity duration-200 hover:opacity-80 focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/35 ${
          open ? "opacity-80" : "opacity-50"
        }`}
      >
        <span className={`${T12} text-white`}>{text}</span>
        <img
          src="/icons/caret-down-20.svg"
          alt=""
          aria-hidden
          width={20}
          height={20}
          className={`shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>
      <ul
        role="listbox"
        aria-label={label}
        className={`absolute top-[calc(100%+8px)] -left-1 flex min-w-[132px] flex-col bg-black/[0.82] p-1 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)] backdrop-blur-[20px] transition-[opacity,translate] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
          open ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-1 opacity-0"
        }`}
      >
        {options.map((option) => {
          const selected = option === value;
          return (
            <li key={option} role="option" aria-selected={selected}>
              <button
                type="button"
                tabIndex={open ? 0 : -1}
                onClick={() => {
                  onChange(option);
                  setOpen(false);
                }}
                className={`flex h-7 w-full items-center whitespace-nowrap px-2.5 transition-[opacity,background-color] duration-150 hover:bg-white/5 ${
                  selected ? "bg-white/10 opacity-100" : "opacity-50 hover:opacity-80"
                }`}
              >
                <span className={`${T12} text-white`}>{option}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

type TpslUnit = "%" | "USD";
const TPSL_UNITS: readonly TpslUnit[] = ["%", "USD"];

/**
 * Unit dropdown inside a TP/SL field: the unit and its 16px caret open a small
 * glass menu (the order book selector's: black 82%, 1px white 7% stroke, blur)
 * with % and USD. The chosen one is full white, the rest 50% (80% on hover).
 * Eases in from 4px above over 150ms and the caret turns over with it; closes
 * on a pick, a click outside or Escape.
 */
function UnitPicker({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: TpslUnit;
  options: readonly TpslUnit[];
  onChange: (unit: TpslUnit) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span ref={rootRef} className={`relative flex shrink-0 ${open ? "z-30" : "z-20"}`}>
      <button
        type="button"
        aria-label={`${label} unit: ${value === "%" ? "percent" : "USD"}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={(e) => {
          // Inside the field's label: don't let the click focus the input.
          e.preventDefault();
          setOpen((v) => !v);
        }}
        className="flex items-center gap-1 outline-none transition-opacity duration-200 hover:opacity-80 focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/35"
      >
        <span className={`${T12} text-white`}>{value}</span>
        <img
          src="/icons/caret-down-16.svg"
          alt=""
          aria-hidden
          width={16}
          height={16}
          className={`shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>
      <ul
        role="listbox"
        aria-label={`${label} unit`}
        className={`absolute top-[calc(100%+10px)] -right-2.5 flex min-w-[72px] flex-col bg-black/[0.82] p-1 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)] backdrop-blur-[20px] transition-[opacity,translate] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
          open ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-1 opacity-0"
        }`}
      >
        {options.map((option) => {
          const selected = option === value;
          return (
            <li key={option} role="option" aria-selected={selected}>
              <button
                type="button"
                tabIndex={open ? 0 : -1}
                onClick={(e) => {
                  e.preventDefault();
                  onChange(option);
                  setOpen(false);
                }}
                className={`flex h-7 w-full items-center justify-end whitespace-nowrap px-2.5 transition-[opacity,background-color] duration-150 hover:bg-white/5 ${
                  selected ? "bg-white/10 opacity-100" : "opacity-50 hover:opacity-80"
                }`}
              >
                <span className={`${T12} text-white`}>{option}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </span>
  );
}

/** Figma "Box" checkbox: 16px at 10% white. Pressed shows a 10px square at 50%, checked a 6px white square. */
function CheckButton({
  checked,
  onToggle,
  children,
}: {
  checked: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      onClick={onToggle}
      className="group flex items-center gap-[13px] outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/35"
    >
      <span aria-hidden className="relative size-4 shrink-0 bg-white/10">
        <span
          className={`absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-white group-active:size-2.5 group-active:opacity-50 ${
            checked ? "size-1.5 opacity-100" : "size-px opacity-0"
          }`}
        />
      </span>
      <span className={`${T12} text-white`}>{children}</span>
    </button>
  );
}

function Icon({ name, size }: { name: "arrows" | "caret"; size: 16 | 20 }) {
  const src =
    name === "arrows"
      ? "/icons/arrows-left-right-16.svg"
      : size === 20
        ? "/icons/caret-down-20.svg"
        : "/icons/caret-down-16.svg";
  return <img src={src} alt="" aria-hidden width={size} height={size} className="shrink-0" />;
}

/**
 * Figma "Position tab" (305:10975). Interactions, mirrored 1:1:
 * - Click the inactive side: it lights instantly; the old side stays lit,
 *   then fades to Inactive over 300ms ease-out (Switching → Settled).
 * - Hover the inactive side: dissolves to Inactive hover in 100ms ease-out.
 * - Hover the selected side: dissolves to the Hover variant in 100ms ease-out.
 * - While pressing: instant swap to the Pressed variant.
 * Each state is its own layer and only opacity animates.
 */
function SideSwitch({ isLong, onChange }: { isLong: boolean; onChange: (long: boolean) => void }) {
  const side: Side = isLong ? "long" : "short";
  return (
    // shrink-0: it sits in a column that gives way when the window is short,
    // and with its overflow clipped it would be squashed and cut off its
    // buttons instead of keeping its 32px.
    <div
      role="group"
      aria-label="Position side"
      className={`relative isolate grid h-8 shrink-0 grid-cols-2 gap-1 overflow-hidden bg-white/5 px-[5px] py-1 ${STROKE_5}`}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute top-[-3px] left-1/2 h-[38px] w-9 -translate-x-1/2 rounded-[300px] opacity-40 blur-[38.75px]"
        style={{ backgroundColor: SIDE[side].glow }}
      />
      <SideButton side="long" active={isLong} onClick={() => onChange(true)}>
        Long
      </SideButton>
      <SideButton side="short" active={!isLong} onClick={() => onChange(false)}>
        Short
      </SideButton>
    </div>
  );
}

const PLACE_LABEL: Record<OrderType, string> = {
  market: "Place order",
  limit: "Place limit order",
  trigger: "Place trigger order",
};
const BUSY_LABEL: Record<OrderType, string> = {
  market: "Shielding & proving…",
  limit: "Shielding limit…",
  trigger: "Placing trigger…",
};

function PlaceOrderButton({
  isConnected,
  canSign,
  needsNetworkSwitch,
  busy,
  soon,
  quoteOnly,
  quoteLabel = "Price only",
  orderType,
  onOpen,
  onSwitchNetwork,
}: {
  isConnected: boolean;
  canSign: boolean;
  needsNetworkSwitch: boolean;
  busy: boolean;
  soon: boolean;
  quoteOnly: boolean;
  quoteLabel?: string;
  orderType: OrderType;
  onOpen: () => Promise<boolean>;
  onSwitchNetwork: () => Promise<boolean>;
}) {
  const status = usePrivyStatus();
  const baseLabel = PLACE_LABEL[orderType];
  if (quoteOnly) {
    return <OrderButton canTrade={false} busy={busy} orderType={orderType} onClick={onOpen} label={quoteLabel} />;
  }
  // Demo account (?demo=1): no Privy session, the desk fakes the order.
  if (demoActive()) {
    return (
      <OrderButton canTrade={isConnected} busy={busy} soon={soon} orderType={orderType} onClick={onOpen} label={baseLabel} />
    );
  }
  if (status !== "ready") {
    return (
      <OrderButton canTrade={false} busy={busy} soon={soon} orderType={orderType} onClick={onOpen} label={baseLabel} />
    );
  }
  return (
    <AuthedPlaceOrder
      isConnected={isConnected}
      canSign={canSign}
      needsNetworkSwitch={needsNetworkSwitch}
      busy={busy}
      soon={soon}
      orderType={orderType}
      onOpen={onOpen}
      onSwitchNetwork={onSwitchNetwork}
    />
  );
}

function AuthedPlaceOrder({
  isConnected,
  canSign,
  needsNetworkSwitch,
  busy,
  soon,
  orderType,
  onOpen,
  onSwitchNetwork,
}: {
  isConnected: boolean;
  canSign: boolean;
  needsNetworkSwitch: boolean;
  busy: boolean;
  soon: boolean;
  orderType: OrderType;
  onOpen: () => Promise<boolean>;
  onSwitchNetwork: () => Promise<boolean>;
}) {
  const { authenticated } = usePrivy();
  const canTrade = authenticated && isConnected;
  const label = needsNetworkSwitch
    ? "Switch to Robinhood Chain"
    : PLACE_LABEL[orderType];

  const onClick = async () => {
    if (needsNetworkSwitch) {
      const ok = await onSwitchNetwork();
      if (!ok) return false;
    }
    return onOpen();
  };

  return (
    <OrderButton
      canTrade={canTrade}
      busy={busy}
      soon={soon}
      orderType={orderType}
      onClick={onClick}
      label={label}
      softDisable={canTrade && !canSign && !needsNetworkSwitch}
    />
  );
}

/**
 * Whether Place order plays its light sequence (LensOrderButton: the green
 * glow on hover and hold, the split while it checks, the pull, label split
 * and ripple on success). Off for now. The sequence is kept whole, with its
 * shader (lib/order-light-gl) and panel picture (lib/page-snapshot); setting
 * this back to true is all it takes to bring it back.
 */
const ORDER_BUTTON_MOTION = false;

/**
 * Figma "Primary button" (Size=Default, Color=White): 28px tall, 24px side
 * padding, background blur 5.4. Plain, hover fades the fill to 80% and press
 * to 60%, each with a 200ms Smart Animate (ease out); with
 * ORDER_BUTTON_MOTION it plays the light sequence instead.
 */
function OrderButton({
  canTrade,
  busy,
  soon = false,
  orderType = "market",
  onClick,
  label,
  softDisable = false,
}: {
  canTrade: boolean;
  busy: boolean;
  soon?: boolean;
  orderType?: OrderType;
  onClick: () => Promise<boolean>;
  label: string;
  softDisable?: boolean;
}) {
  const off = !canTrade || busy || soon;
  const text = busy ? BUSY_LABEL[orderType] : soon ? "Coming soon" : label;
  if (ORDER_BUTTON_MOTION) {
    return (
      <LensOrderButton
        label={text}
        disabled={off}
        dim={off}
        ariaBusy={softDisable || busy}
        onRun={onClick}
        onRunningChange={setOrderMotion}
      />
    );
  }
  return (
    <button
      type="button"
      className="group relative flex h-7 w-full items-center justify-center px-6 backdrop-blur-[5.4px] disabled:cursor-not-allowed disabled:opacity-45"
      disabled={off}
      aria-busy={softDisable || busy}
      onClick={() => void onClick()}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-white transition-opacity duration-200 ease-[cubic-bezier(0,0,0.58,1)] motion-reduce:transition-none group-enabled:group-hover:opacity-80 group-enabled:group-active:opacity-60"
      />
      <span
        className={`relative font-display text-[11px] font-semibold uppercase tracking-[0.88px] text-black ${TRIM}`}
      >
        {text}
      </span>
    </button>
  );
}

/** Figma info row: 20px tall; the label (and its caret) sit at 50% opacity. */
function Row<T extends string>({
  k,
  v,
  num = false,
  caret = false,
  menu,
}: {
  k: string;
  v: string;
  num?: boolean;
  caret?: boolean;
  /** Makes the label and caret a dropdown. pickKey: the choice becomes the label. */
  menu?: { label: string; options: readonly T[]; value: T; onChange: (value: T) => void; pickKey?: boolean };
}) {
  return (
    <div className="flex h-5 items-center justify-between gap-3">
      {menu ? (
        <RowMenu text={k} {...menu} />
      ) : (
      <span className="flex items-center gap-1.5 opacity-50">
        <span className={`${T12} text-white`}>{k}</span>
        {caret ? <Icon name="caret" size={20} /> : null}
      </span>
      )}
      {num ? (
        <RollingNumber text={v} className={`${T12} ${NUM} text-white`} />
      ) : (
        <span className={`${T12} text-white`}>{v}</span>
      )}
    </div>
  );
}
