import { openHlFunds } from "./HlFundsModal";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { formatUnits } from "viem";
import { useCmcQuote } from "../../hooks/useCmcQuote";
import { useRhQuote } from "../../hooks/useRhQuote";
import { useLiveMark } from "../../hooks/use-live-mark";
import { useOrderBook } from "../../hooks/use-order-book";
import { formatUsd, formatUsdw } from "../../lib/format";
import type { TradeDeskState } from "../../hooks/useTradeDesk";
import { TICKS } from "./OrderBook";
import { USDG_MAX_LEVERAGE, USDG_MAX_MARGIN, USDG_SCALE } from "../../lib/usdg-cap";
import { LeverageSlider } from "./LeverageSlider";
import { BalanceSplit } from "./BalanceSplit";
import { VenueToggle } from "./VenueToggle";
import { SHOW_REDUCE_ONLY } from "../../lib/coming-soon";
import { TRIGGER_SLIPPAGE, triggerNote, triggerNumber, triggerSide } from "../../lib/trigger-order";
import { withCoin } from "../../lib/currency-display";

type Step = "ticket" | "review" | "filled";
type OrderType = TradeDeskState["orderType"];

const TYPES: readonly (readonly [OrderType, string])[] = [
  ["market", "Market"],
  ["limit", "Limit"],
  ["trigger", "Trigger"],
];
const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", ".", "0", "back"] as const;
/** Figma "CTA - Slide to trade" handle: 28px square. */
const HANDLE = 28;

/**
 * Figma "Order flow" (270:8961): the phone bottom bar grown into the order
 * ticket. It renders inside `MobileTradeDock`, above the tab bar, so the bar,
 * the ticket and the tabs stay one card.
 *
 * Step 2 is the ticket (Type = Market / Limit / Trigger, Leverage = Closed /
 * Open, TPSL = Off / On), step 4 adds the keypad, steps 5–7 are the review
 * with the swipe (hint, dragging, loading) and step 8 is the filled state.
 * Reduce only shows its Figma layout but keeps Review disabled ("Coming
 * soon"), as the desktop order panel does.
 */
export function MobileOrderSheet({
  desk,
  onClose,
}: {
  desk: TradeDeskState;
  onClose: () => void;
}) {
  const {
    isLong,
    orderType,
    setOrderType,
    leverage,
    setLeverage,
    market,
    marketKey,
    sizeUsd,
    setSizeUsd,
    usdwBal,
    limitPrice,
    setLimitPrice,
    triggerPrice,
    setTriggerPrice,
    takeProfitPrice,
    setTakeProfitPrice,
    stopLossPrice,
    setStopLossPrice,
    usdwDisplay,
    collateralSymbol: coll,
    markUsd,
    onOpen,
    busy,
    status,
    success,
    dismissSuccess,
    address,
    isConnected,
    needsNetworkSwitch,
    ensureNetwork,
  } = desk;

  const live = useLiveMark(market.extendedMarket);
  // Stocks without an Extended book: Robinhood, then CoinMarketCap prices.
  const cmc = useCmcQuote(market.extendedMarket ? undefined : market.cmcId || undefined);
  const rh = useRhQuote(market.extendedMarket ? "" : market.rh);
  const px = live ?? rh.price ?? markUsd ?? cmc.price;
  const book = useOrderBook(market.book, TICKS[marketKey]?.[0] ?? 1, 1);

  const [step, setStep] = useState<Step>("ticket");
  const [keypad, setKeypad] = useState(false);
  const [levOpen, setLevOpen] = useState(false);
  const [inBase, setInBase] = useState(false);
  const [reduceOnly, setReduceOnly] = useState(false);
  const [tpsl, setTpsl] = useState(false);
  /** Gain / Loss (% of margin) as typed; the TP / SL prices are the source of truth. */
  const [tpGain, setTpGain] = useState("");
  const [slLoss, setSlLoss] = useState("");

  const decimals = market.priceDecimals === 0 ? 2 : market.priceDecimals;
  const base = market.label.split("-")[0];
  const side = isLong ? "Long" : "Short";
  const margin = Number(sizeUsd) || 0;
  const notional = margin * leverage;
  const baseSize = px ? notional / px : 0;
  const { money } = desk;
  // One balance: the most this order can use, wherever the money is.
  const usable = money.on ? money.max : usdwBal !== undefined ? Number(formatUnits(usdwBal, 6)) : 0;
  const available = coll === "USDG" && leverage > 1 ? Math.min(usable, USDG_MAX_MARGIN) : usable;
  const pct = available > 0 ? Math.min(100, Math.round((margin / available) * 100)) : 0;
  const isLimit = orderType === "limit";
  const limitNum = Number(limitPrice.replace(/,/g, ""));
  const hasLimit = isLimit && Number.isFinite(limitNum) && limitNum > 0;
  const isTrigger = orderType === "trigger";
  const triggerNum = triggerNumber(triggerPrice);
  const hasTrigger = isTrigger && Number.isFinite(triggerNum) && triggerNum > 0;
  /** What the order fills at: the limit or trigger price, or the mark for market orders. */
  const refPx = hasLimit ? limitNum : hasTrigger ? triggerNum : px;
  const triggerLine = triggerNote({
    isLong,
    waitsFor: hasTrigger ? triggerSide(triggerNum, markUsd ?? px) : null,
    price: triggerNum,
    decimals: Math.max(2, market.priceDecimals),
    isPublic: coll === "USDC",
  });
  const liq =
    refPx && margin > 0 ? (isLong ? refPx * (1 - 0.9 / leverage) : refPx * (1 + 0.9 / leverage)) : null;
  // Reduce only isn't placed yet.
  const soon = !market.tradable || reduceOnly;

  // Gain / Loss <-> TP / SL price, as % of margin from the fill price.
  const dir = isLong ? 1 : -1;
  const gainAt = (raw: string) => {
    const target = Number(raw.replace(/,/g, ""));
    if (!refPx || refPx <= 0 || !Number.isFinite(target) || target <= 0 || margin <= 0) return "";
    return (((dir * (target - refPx)) / refPx) * leverage * 100).toFixed(2);
  };
  const priceFor = (raw: string, sign: 1 | -1) => {
    const g = Number(raw);
    if (!raw || !Number.isFinite(g) || !refPx || refPx <= 0 || leverage <= 0) return "";
    const target = refPx * (1 + (dir * sign * Math.abs(g)) / 100 / leverage);
    return target > 0 ? target.toFixed(Math.max(2, market.priceDecimals)) : "";
  };
  const toggleTpsl = () =>
    setTpsl((v) => {
      if (v) {
        setTakeProfitPrice("");
        setStopLossPrice("");
        setTpGain("");
        setSlLoss("");
      }
      return !v;
    });
  const pxText = px
    ? px.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    : "0";

  useEffect(() => {
    if (success?.kind === "open" || success?.kind === "limit") setStep("filled");
  }, [success]);

  // Limit starts at the mark.
  useEffect(() => {
    if (!isLimit || limitPrice !== "" || px == null || px <= 0) return;
    setLimitPrice(px.toFixed(Math.max(2, market.priceDecimals)));
  }, [isLimit]); // eslint-disable-line react-hooks/exhaustive-deps

  // The amount is 44px, and shrinks just enough when a long one wouldn't fit.
  const amountText = inBase
    ? baseSize.toLocaleString("en-US", { maximumFractionDigits: 6 })
    : formatAmount(sizeUsd, keypad);
  const amountRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const text = amountRef.current;
    const box = text?.parentElement;
    if (!text || !box) return;
    const fit = () => {
      text.style.fontSize = "";
      const room = text.clientWidth;
      if (text.scrollWidth > room) text.style.fontSize = `${Math.max(16, Math.floor((44 * room) / text.scrollWidth) - 1)}px`;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [amountText, inBase, keypad, step]);

  const setPct = (p: number) => {
    if (available <= 0) return;
    // Round down to cents so the amount never exceeds the balance.
    setSizeUsd((Math.floor(available * p) / 100).toFixed(2));
  };

  const typeKey = (key: (typeof KEYS)[number]) => {
    setInBase(false);
    setSizeUsd((prev) => {
      const current = prev || "";
      if (key === "back") {
        const next = current.slice(0, -1);
        return next === "" ? "0" : next;
      }
      if (key === ".") {
        if (current.includes(".")) return current;
        return current === "" ? "0." : `${current}.`;
      }
      if (current === "0") return key;
      const next = `${current}${key}`;
      const [, frac] = next.split(".");
      if (frac && frac.length > 2) return current;
      if (next.replace(".", "").length > 9) return current;
      return next;
    });
  };

  const back = () => {
    if (step === "review") {
      setStep("ticket");
      return;
    }
    if (keypad) {
      setKeypad(false);
      return;
    }
    onClose();
  };

  const confirm = async () => {
    if (needsNetworkSwitch) {
      const ok = await ensureNetwork();
      if (!ok) return;
    }
    await onOpen();
  };

  // Signed out, Review stays disabled, as Place order does on desktop.
  const reviewLabel = !market.tradable ? (coll === "USDG" ? "Not open in Private yet" : "Price only") : soon ? "Coming soon" : "Review";

  return (
    <>
      {step !== "filled" ? (
        <button type="button" className="flow-back" aria-label="Back" onClick={back} disabled={busy}>
          <img src="/icons/caret-left-16.svg" alt="" width={16} height={16} />
        </button>
      ) : null}

      {step === "ticket" ? (
        <div className="flow-body" role="dialog" aria-label={`${side} ${market.label}`}>
          {/* Where orders go: Private (Winx pool, USDG) or Hyperliquid (USDC). */}
          <VenueToggle className="mb-3" />
          <div className="flow-types" role="tablist">
            {TYPES.map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={orderType === id}
                className={orderType === id ? "is-active" : ""}
                onClick={() => setOrderType(id)}
              >
                <span>{label}</span>
              </button>
            ))}
          </div>

          <div className="flow-title">
            <div className="flow-pair">
              <span>
                {side} {market.label}
              </span>
              <img src="/icons/question-16.svg" alt="" width={16} height={16} />
            </div>
            <p className="flow-quote">
              <span className="is-dim">Bid</span> {book.bestBid != null ? formatUsd(book.bestBid, decimals) : "—"}
              {" · "}
              <span className="is-dim">Ask</span> {book.bestAsk != null ? formatUsd(book.bestAsk, decimals) : "—"}
            </p>
          </div>

          <div className="flow-amount">
            <button
              type="button"
              className={`flow-amount-value${margin > 0 ? "" : " is-empty"}`}
              aria-label={margin > 0 ? "Edit amount" : "Enter amount"}
              aria-expanded={keypad}
              onClick={() => setKeypad((open) => !open)}
            >
              {/* Empty: a dim $0 with a blinking cursor, so it reads as a field to fill in. */}
              <span ref={amountRef}>
                {amountText}
                {margin > 0 && !keypad ? null : <i className="flow-caret" aria-hidden />}
                {inBase ? ` ${base}` : " USDW"}
              </span>
            </button>
            <button
              type="button"
              className="flow-swap"
              aria-label={inBase ? "Show in USD" : `Show in ${base}`}
              onClick={() => setInBase((v) => !v)}
            >
              <img src="/icons/arrows-down-up-16.svg" alt="" width={16} height={16} />
            </button>
          </div>

          <div className="flow-lev-slider is-inset">
            <LeverageSlider
              value={pct}
              min={0}
              max={100}
              unit="%"
              label="Share of available margin"
              head={false}
              knob={19}
              glow="clipped"
              onChange={setPct}
            />
          </div>

          {/* One field for Limit and Trigger, so switching between them keeps
              the frame and only morphs its contents. */}
          {orderType !== "market" ? (
            <PriceField
              label={orderType === "limit" ? "Limit price" : "Trigger price"}
              value={orderType === "limit" ? limitPrice : triggerPrice}
              onChange={orderType === "limit" ? setLimitPrice : setTriggerPrice}
              placeholder={pxText}
            />
          ) : null}
          {isTrigger ? <p className="flow-money-note">{triggerLine}</p> : null}

          <div className="flow-rows">
            <div className="flow-row">
              <span className="flow-key">
                <span>Leverage</span>
              </span>
              <button
                type="button"
                className={`flow-lev ${levOpen ? "is-open" : ""}`}
                aria-expanded={levOpen}
                onClick={() => setLevOpen((v) => !v)}
              >
                <span>Isolated {leverage}x</span>
                <img src="/icons/caret-down-16.svg" alt="" width={16} height={16} />
              </button>
            </div>
            {levOpen && market.tradable ? (
              <div className="flow-lev-slider">
                <LeverageSlider
                  value={leverage}
                  min={1}
                  max={coll === "USDG" ? USDG_SCALE[USDG_SCALE.length - 1] : market.maxLeverage}
                  cap={coll === "USDG" ? Math.min(USDG_MAX_LEVERAGE, market.maxLeverage) : market.maxLeverage}
                  ticks={coll === "USDG" ? USDG_SCALE : undefined}
                  head={false}
                  knob={19}
                  glow="clipped"
                  onChange={setLeverage}
                />
              </div>
            ) : null}
            <Row label="Est. margin required" help>
              {margin ? withCoin(formatUsdw(margin), coll) : "—"}
            </Row>
            {money.on ? (
              <BalanceSplit money={money} known={Boolean(address) || money.privateUsd != null} />
            ) : (
              <Row label="Isolated margin available" help dim>
                {address ? withCoin(usdwDisplay, coll) : "—"}
              </Row>
            )}
            {money.note ? <p className="flow-money-note" role="status">{money.note}</p> : null}
            {desk.needsDeposit ? (
              // Same prompt as the desktop order form.
              <button type="button" className="order-deposit-prompt" onClick={() => openHlFunds()}>
                <span>Receive crypto to start trading</span>
                <span>From Robinhood, Ethereum, Arbitrum or BNB Chain</span>
              </button>
            ) : null}
          </div>

          <div className="flow-divider" />

          <div className="flow-tp">
            <div className="flow-tp-row">
              <div className="flow-checks">
                {SHOW_REDUCE_ONLY ? (
                  <Check checked={reduceOnly} onToggle={() => setReduceOnly((v) => !v)}>
                    Reduce only
                  </Check>
                ) : null}
                <Check checked={tpsl} onToggle={toggleTpsl}>
                  TP/SL
                </Check>
              </div>
              <span className="flow-isolated">
                <span>Isolated</span>
                <img src="/icons/arrows-left-right-16.svg" alt="" width={16} height={16} />
              </span>
            </div>
            {tpsl ? (
              <div className="flow-tpsl">
                <div className="flow-tpsl-pair">
                  <Field
                    label="TP price"
                    value={takeProfitPrice}
                    onChange={(v) => {
                      setTakeProfitPrice(v);
                      setTpGain(gainAt(v));
                    }}
                  />
                  <Field
                    label="Gain"
                    value={tpGain}
                    onChange={(v) => {
                      setTpGain(v);
                      setTakeProfitPrice(priceFor(v, 1));
                    }}
                    unit="%"
                  />
                </div>
                <div className="flow-tpsl-line" />
                <div className="flow-tpsl-pair">
                  <Field
                    label="SL price"
                    value={stopLossPrice}
                    onChange={(v) => {
                      setStopLossPrice(v);
                      const loss = gainAt(v);
                      setSlLoss(loss ? String(Math.abs(Number(loss))) : "");
                    }}
                  />
                  <Field
                    label="Loss"
                    value={slLoss}
                    onChange={(v) => {
                      setSlLoss(v);
                      setStopLossPrice(priceFor(v, -1));
                    }}
                    unit="%"
                  />
                </div>
              </div>
            ) : null}
          </div>

          <div className="flow-cta">
            <button
              type="button"
              className="flow-primary"
              disabled={!isConnected || soon || margin <= 0 || (isLimit && !hasLimit) || (isTrigger && !hasTrigger)}
              onClick={() => {
                setKeypad(false);
                setStep("review");
              }}
            >
              <span>{reviewLabel}</span>
            </button>
          </div>

          {keypad ? (
            <div className="flow-keypad">
              {KEYS.map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-label={key === "back" ? "Delete" : undefined}
                  onClick={() => typeKey(key)}
                >
                  {key === "back" ? (
                    <img src="/icons/backspace-24.svg" alt="" width={24} height={24} />
                  ) : (
                    <span>{key}</span>
                  )}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {step === "review" ? (
        <div className="flow-body is-review" role="dialog" aria-label="Review order">
          <div className="flow-review-title">
            <h2>
              {side} {market.label}
            </h2>
            <p>{leverage}x Isolated</p>
          </div>

          <div className="flow-review-rows">
            <div className="flow-rows">
              <Row label="Est. order size">{notional ? formatUsd(notional) : "—"}</Row>
              <Row label="Est. liquidation price" help dim>
                {liq ? formatUsd(liq, decimals) : "—"}
              </Row>
            </div>
            <div className="flow-divider" />
            {isLimit && hasLimit ? (
              <>
                <Row label="Limit price">{formatUsd(limitNum, decimals)}</Row>
                <div className="flow-divider" />
              </>
            ) : null}
            {hasTrigger ? (
              <>
                <Row label="Trigger price">{formatUsd(triggerNum, decimals)}</Row>
                <div className="flow-divider" />
              </>
            ) : null}
            <Row label="Mark price">{px ? formatUsd(px, decimals) : "—"}</Row>
            <div className="flow-divider" />
            {takeProfitPrice.trim() ? (
              <>
                <Row label="Take profit">{formatUsd(Number(takeProfitPrice.replace(/,/g, "")), decimals)}</Row>
                <div className="flow-divider" />
              </>
            ) : null}
            {stopLossPrice.trim() ? (
              <>
                <Row label="Stop loss">{formatUsd(Number(stopLossPrice.replace(/,/g, "")), decimals)}</Row>
                <div className="flow-divider" />
              </>
            ) : null}
            <Row label="Est. margin required" help>
              {margin ? withCoin(formatUsdw(margin), coll) : "—"}
            </Row>
            <div className="flow-divider" />
            <Row label="Est. open fee">$0.00</Row>
            <div className="flow-divider" />
            <Row label="Max slippage" help>
              <span className="flow-slip">
                <span>{hasTrigger ? TRIGGER_SLIPPAGE * 100 : 1}%</span>
                <img src="/icons/pencil-simple-16.svg" alt="" width={16} height={16} />
              </span>
            </Row>
          </div>

          <p className="flow-disclaimer">
            {isLimit && hasLimit ? (
              <>
                You&apos;re placing a private {side.toLowerCase()} {market.label} limit order at{" "}
                {formatUsd(limitNum, decimals)} with {withCoin(formatUsdw(margin), "USDG")} margin at {leverage}x. It rests
                off the book and fills when the mark reaches it; keep this tab open.
              </>
            ) : hasTrigger ? (
              <>
                {triggerLine} It fills at most {TRIGGER_SLIPPAGE * 100}% worse than your trigger price; past that, it
                doesn&apos;t open.
              </>
            ) : (
              <>
                You&apos;re placing an order to open a {side.toLowerCase()} position on a{" "}
                {baseSize.toLocaleString("en-US", { maximumFractionDigits: 6 })} {market.label} perpetual
                contract. If executed, it fills at the live mark, about {px ? formatUsd(px, decimals) : "—"}.
              </>
            )}
          </p>
          {status.kind === "err" ? (
            <p className="flow-error">{status.text}</p>
          ) : status.kind === "work" || money.planText ? (
            <p className="flow-money-note" role="status">
              {status.kind === "work" ? status.text : money.planText}
            </p>
          ) : null}
          {money.note ? <p className="flow-money-note" role="status">{money.note}</p> : null}

          <SwipeToConfirm busy={busy} onConfirm={confirm} />
        </div>
      ) : null}

      {step === "filled" ? (
        <div className="flow-body is-filled" role="status">
          <div className="flow-filled-icon">
            <img src="/icons/check-circle-235.svg" alt="" width={235} height={234} />
          </div>
          <div className="flow-filled-copy">
            <h2>
              {success?.kind === "limit" ? (
                <>
                  {success.trigger ? "Trigger" : "Limit"} order
                  <br />
                  placed
                </>
              ) : (
                <>
                  Order has been
                  <br />
                  filled
                </>
              )}
            </h2>
            <p>
              {side} {market.label}
            </p>
          </div>
          <div className="flow-cta">
            <button
              type="button"
              className="flow-primary"
              onClick={() => {
                dismissSuccess();
                onClose();
              }}
            >
              <span>Done</span>
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}

/** Figma info row: 20px tall; the label (and its help icon) at 50%. */
function Row({
  label,
  help = false,
  dim = false,
  children,
}: {
  label: string;
  help?: boolean;
  dim?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flow-row">
      <span className="flow-key">
        <span>{label}</span>
        {help ? <img src="/icons/question-16.svg" alt="" width={16} height={16} /> : null}
      </span>
      <span className={`flow-value ${dim ? "is-dim" : ""}`}>{children}</span>
    </div>
  );
}

/** Figma "Box": 16px at 10% white; checked shows a 6px white square. */
function Check({
  checked,
  onToggle,
  children,
}: {
  checked: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} className="flow-check" onClick={onToggle}>
      <i aria-hidden className={checked ? "is-on" : ""} />
      <span>{children}</span>
    </button>
  );
}

/** Figma "Limit price input" / "Trigger price input": 36px, 10px padding. */
/**
 * Figma "Limit price input" / "Trigger price input". The frame stays put;
 * when the label changes (Limit ↔ Trigger) the old label and price blur out
 * in place while the new ones blur in (.flow-morph-in / .flow-price-ghost).
 */
function PriceField({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  const text = value || placeholder;
  const [shown, setShown] = useState({ label, text });
  const [ghost, setGhost] = useState<{ label: string; text: string; dim: boolean } | null>(null);
  if (shown.label !== label) {
    setGhost({ label: shown.label, text: shown.text, dim: !shown.text || shown.text === placeholder });
    setShown({ label, text });
  } else if (shown.text !== text) {
    setShown({ label, text });
  }

  return (
    <label className="flow-price">
      <span key={`label-${label}`} className="flow-price-label flow-morph-in">
        {label}
      </span>
      <span className="flow-price-value">
        <input
          key={`input-${label}`}
          className="flow-morph-in"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          inputMode="decimal"
          placeholder={placeholder}
          aria-label={label}
        />
        <span className="flow-unit">
          <span>USD</span>
          <img src="/icons/arrows-left-right-16.svg" alt="" width={16} height={16} />
        </span>
      </span>
      {ghost ? (
        <span
          key={`ghost-${ghost.label}`}
          className="flow-price-ghost"
          aria-hidden
          onAnimationEnd={() => setGhost(null)}
        >
          <span className="flow-price-label">{ghost.label}</span>
          <span className="flow-price-value">
            <span className={ghost.dim ? "flow-price-ghost-text is-dim" : "flow-price-ghost-text"}>
              {ghost.text}
            </span>
            {/* Keeps the old price where it was, left of the unit. */}
            <span className="flow-unit" style={{ visibility: "hidden" }}>
              <span>USD</span>
              <img src="/icons/arrows-left-right-16.svg" alt="" width={16} height={16} />
            </span>
          </span>
        </span>
      ) : null}
    </label>
  );
}

/** Figma "TP/SL fields" box: 32px, 10px side padding. */
function Field({
  label,
  value,
  onChange,
  unit,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  unit?: string;
}) {
  return (
    <label className="flow-field">
      <span className="flow-field-label">{label}</span>
      <input value={value} onChange={(e) => onChange(e.target.value)} inputMode="decimal" aria-label={label} />
      {unit ? (
        <span className="flow-unit">
          <span>{unit}</span>
          <img src="/icons/caret-down-16.svg" alt="" width={16} height={16} />
        </span>
      ) : null}
    </label>
  );
}

/**
 * Figma "CTA - Slide to trade": drag the white handle to the end to confirm.
 * Step 5 hint nudges the handle out once; step 6 is the drag; step 7 fills
 * the bar white with a spinner while the order is proved and sent.
 */
function SwipeToConfirm({ busy, onConfirm }: { busy: boolean; onConfirm: () => Promise<void> }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; start: number } | null>(null);
  const offsetRef = useRef(0);
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [confirming, setConfirming] = useState(false);
  /** Figma "Step 5 hint": the handle nudges out once when the review opens. */
  const [hint, setHint] = useState(true);
  const loading = confirming || busy;

  const move = (px: number) => {
    offsetRef.current = px;
    setOffset(px);
  };
  const travel = () => {
    const track = trackRef.current;
    if (!track) return 0;
    const style = getComputedStyle(track);
    const pad = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
    return Math.max(track.clientWidth - pad - HANDLE, 0);
  };

  const finish = async () => {
    if (loading) return;
    setConfirming(true);
    move(travel());
    try {
      await onConfirm();
    } finally {
      setConfirming(false);
      move(0);
    }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (loading) return;
    setHint(false);
    drag.current = { x: event.clientX, start: offsetRef.current };
    setDragging(true);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* capture is optional; window listeners follow the pointer */
    }
  };

  useEffect(() => {
    if (!dragging) return;
    const follow = (event: PointerEvent) => {
      if (!drag.current) return;
      move(Math.min(travel(), Math.max(0, drag.current.start + event.clientX - drag.current.x)));
    };
    const up = (event: PointerEvent) => {
      follow(event);
      drag.current = null;
      setDragging(false);
      if (offsetRef.current > travel() * 0.75) {
        void finish();
        return;
      }
      move(0);
    };
    window.addEventListener("pointermove", follow);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", follow);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [dragging]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      ref={trackRef}
      className={`flow-swipe ${dragging ? "is-dragging" : ""} ${loading ? "is-loading" : ""} ${
        hint && !dragging && !loading ? "is-hint" : ""
      }`}
    >
      <button
        type="button"
        className="flow-swipe-handle"
        style={loading ? undefined : { width: HANDLE + offset }}
        aria-label="Swipe to confirm"
        disabled={loading}
        onPointerDown={onPointerDown}
        onAnimationEnd={() => setHint(false)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            void finish();
          }
        }}
      >
        {loading ? (
          <Spinner />
        ) : (
          <img src="/icons/caret-double-right-16.svg" alt="" width={16} height={16} />
        )}
      </button>
      <span className="flow-swipe-label">
        <span>Swipe to confirm</span>
      </span>
    </div>
  );
}

/** Figma step 7 loader: eight spokes fading round. */
function Spinner() {
  return (
    <svg className="flow-spinner" width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      {Array.from({ length: 8 }, (_, i) => (
        <line
          key={i}
          x1="8"
          y1="1.5"
          x2="8"
          y2="4.5"
          stroke="#000"
          strokeWidth="1.2"
          strokeLinecap="round"
          opacity={0.2 + (0.8 * i) / 7}
          transform={`rotate(${i * 45} 8 8)`}
        />
      ))}
    </svg>
  );
}

/** Cents fill in once typing is done, so the cursor sits right after what was typed. */
function formatAmount(raw: string, typing = false) {
  if (!raw || Number(raw) === 0) return typing && raw.includes(".") ? `$${raw}` : "$0";
  const [whole, frac] = raw.split(".");
  const grouped = Number(whole || "0").toLocaleString("en-US");
  if (raw.endsWith(".")) return `$${grouped}.`;
  if (frac != null) return `$${grouped}.${typing ? frac : frac.slice(0, 2).padEnd(2, "0")}`;
  return typing ? `$${grouped}` : `$${grouped}.00`;
}
