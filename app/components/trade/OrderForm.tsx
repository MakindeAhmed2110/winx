import { useEffect } from "react";
import { usePrivy } from "@privy-io/react-auth";
import { usePrivyStatus } from "../auth/privy-status";
import { formatUsdw } from "../../lib/format";
import { useLiveMark } from "../../hooks/use-live-mark";
import { useRhQuote } from "../../hooks/useRhQuote";
import type { TradeDeskState } from "../../hooks/useTradeDesk";
import { LeverageSlider } from "./LeverageSlider";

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
    usdwDisplay,
    markUsd,
    onOpen,
    busy,
    status,
  } = desk;

  const live = useLiveMark(market.extendedMarket);
  const rh = useRhQuote(market.extendedMarket ? "" : market.rh);
  const px = live ?? rh.price ?? markUsd;
  const priceDecimals = Math.max(2, market.priceDecimals);
  const isLimit = orderType === "limit";

  useEffect(() => {
    if (!isLimit || limitPrice !== "" || px == null || px <= 0) return;
    setLimitPrice(px.toFixed(priceDecimals));
  }, [isLimit, limitPrice, px, priceDecimals, setLimitPrice]);

  const limitNum = Number(limitPrice.replace(/,/g, ""));
  const hasLimit = isLimit && Number.isFinite(limitNum) && limitNum > 0;
  const refPx = hasLimit ? limitNum : px;
  const marginUsd = Number(sizeUsd) || 0;
  const notional = marginUsd * leverage;
  const liqApprox =
    refPx && marginUsd > 0
      ? isLong
        ? refPx * (1 - 0.9 / leverage)
        : refPx * (1 + 0.9 / leverage)
      : null;

  const limitCrossesNow =
    hasLimit && px != null && px > 0 && (isLong ? px <= limitNum : px >= limitNum);

  const applyOffset = (pct: number) => {
    if (px == null || px <= 0) return;
    setLimitPrice((px * (1 + pct)).toFixed(priceDecimals));
  };

  return (
    <div className="trade-panel flex min-h-0 flex-col overflow-hidden bg-black/80 lg:min-h-[640px]">
      <div className="flex items-stretch border-b border-white/[0.08]">
        {(
          [
            ["market", "Market"],
            ["limit", "Limit"],
            ["trigger", "Trigger"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={`trade-tab trade-tab-pill ${orderType === k ? "is-active" : ""}`}
            onClick={() => setOrderType(k)}
            disabled={k === "trigger"}
            title={k === "trigger" ? "Coming soon" : undefined}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        <div
          className={`trade-side-switch ${isLong ? "is-long" : "is-short"}`}
          role="group"
          aria-label="Position side"
        >
          <span className="trade-side-glow" aria-hidden />
          <button
            type="button"
            className={`trade-side-btn ${isLong ? "is-active" : ""}`}
            aria-pressed={isLong}
            onClick={() => setIsLong(true)}
          >
            Long
          </button>
          <button
            type="button"
            className={`trade-side-btn ${!isLong ? "is-active" : ""}`}
            aria-pressed={!isLong}
            onClick={() => setIsLong(false)}
          >
            Short
          </button>
        </div>

        <div className="space-y-3 text-[11px]">
          <div className="flex items-center justify-between">
            <span className="text-fog">Available</span>
            <span className="tabular-nums text-paper">
              {address ? `${usdwDisplay} USDW` : "—"}
            </span>
          </div>
          {market.tradable ? (
            <LeverageSlider
              value={leverage}
              min={1}
              max={market.maxLeverage}
              onChange={setLeverage}
            />
          ) : (
            <p className="text-fog">Price market. Trading opens when this pair is listed on the engine.</p>
          )}
        </div>

        {isLimit && (
          <div className="space-y-1.5">
            <div className="trade-input-wrap">
              <span className="text-[11px] uppercase tracking-wide text-fog">Limit price</span>
              <input
                className="trade-input text-right"
                value={limitPrice}
                onChange={(e) => setLimitPrice(e.target.value)}
                placeholder={px ? px.toFixed(priceDecimals) : "0.00"}
                inputMode="decimal"
                aria-label="Limit price"
              />
              <button
                type="button"
                className="shrink-0 rounded border border-white/[0.12] px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-paper/80 hover:border-white/30 hover:text-paper disabled:opacity-40"
                disabled={px == null || px <= 0}
                onClick={() => applyOffset(0)}
              >
                Mid
              </button>
            </div>
            <div className="flex items-center justify-between gap-2 text-[10px] text-fog">
              <span>
                {!hasLimit
                  ? "Enter a trigger price or click the order book"
                  : limitCrossesNow
                    ? "At or across mark · fills immediately"
                    : `Rests privately · fills ${isLong ? "≤" : "≥"} $${limitNum.toLocaleString(undefined, { maximumFractionDigits: priceDecimals })}`}
              </span>
              <div className="flex shrink-0 items-center gap-1">
                {(isLong ? [-0.01, -0.02, -0.05] : [0.01, 0.02, 0.05]).map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    className="rounded border border-white/[0.08] px-1.5 py-0.5 text-[10px] tabular-nums text-fog hover:border-white/25 hover:text-paper disabled:opacity-40"
                    disabled={px == null || px <= 0}
                    onClick={() => applyOffset(pct)}
                  >
                    {pct > 0 ? `+${Math.round(pct * 100)}%` : `${Math.round(pct * 100)}%`}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="space-y-1">
          <div className="trade-input-wrap">
            <span className="text-[11px] uppercase tracking-wide text-fog">Size</span>
            <input
              className="trade-input text-right"
              value={sizeUsd}
              onChange={(e) => setSizeUsd(e.target.value)}
              inputMode="decimal"
            />
            <span className="text-[11px] text-fog">USDW</span>
          </div>
        </div>

        <PlaceOrderButton
          isConnected={isConnected}
          canSign={canSign}
          needsNetworkSwitch={needsNetworkSwitch}
          busy={busy}
          quoteOnly={!market.tradable}
          isLimit={isLimit}
          onOpen={onOpen}
          onSwitchNetwork={ensureNetwork}
        />

        <div className="space-y-1.5 border-t border-white/[0.08] pt-3 text-[11px]">
          <Row
            k="Est. liquidation"
            v={liqApprox ? `$${liqApprox.toLocaleString(undefined, { maximumFractionDigits: 2 })}` : "N/A"}
          />
          <Row
            k="Order value"
            v={notional ? `${formatUsdw(notional, 0)} USDW` : "N/A"}
          />
          <Row
            k="Margin required"
            v={marginUsd ? `${formatUsdw(marginUsd)} USDW` : "N/A"}
          />
        </div>

        <div className="trade-metrics-grid">
          {[
            ["Private", "On"],
            ["Leverage", `${leverage}x`],
            ["Market", market.label],
            ["Side", isLong ? "Long" : "Short"],
            ["Proof", "Groth16"],
            ["Margin", `${formatUsdw(marginUsd)} USDW`],
          ].map(([label, value]) => (
            <div key={label} className="trade-metric">
              <span className="text-fog">{value}</span>
              <span className="metric-label">{label}</span>
            </div>
          ))}
        </div>

        <div
          className={`border px-2.5 py-2 text-[11px] leading-snug ${
            status.kind === "err"
              ? "border-short/40 text-short"
              : status.kind === "ok"
                ? "border-long/40 text-long"
                : status.kind === "work"
                  ? "border-warn/40 text-warn"
                  : "border-white/[0.08] text-fog"
          }`}
          style={{ borderRadius: 0 }}
        >
          {status.text}
        </div>
      </div>
    </div>
  );
}

function PlaceOrderButton({
  isConnected,
  canSign,
  needsNetworkSwitch,
  busy,
  quoteOnly,
  isLimit,
  onOpen,
  onSwitchNetwork,
}: {
  isConnected: boolean;
  canSign: boolean;
  needsNetworkSwitch: boolean;
  busy: boolean;
  quoteOnly: boolean;
  isLimit: boolean;
  onOpen: () => void | Promise<void>;
  onSwitchNetwork: () => Promise<boolean>;
}) {
  const status = usePrivyStatus();
  const baseLabel = isLimit ? "Place limit order" : "Place order";
  if (quoteOnly) {
    return <OrderButton canTrade={false} busy={busy} isLimit={isLimit} onClick={onOpen} label="Price only" />;
  }
  if (status !== "ready") {
    return (
      <OrderButton canTrade={false} busy={busy} isLimit={isLimit} onClick={onOpen} label={baseLabel} />
    );
  }
  return (
    <AuthedPlaceOrder
      isConnected={isConnected}
      canSign={canSign}
      needsNetworkSwitch={needsNetworkSwitch}
      busy={busy}
      isLimit={isLimit}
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
  isLimit,
  onOpen,
  onSwitchNetwork,
}: {
  isConnected: boolean;
  canSign: boolean;
  needsNetworkSwitch: boolean;
  busy: boolean;
  isLimit: boolean;
  onOpen: () => void | Promise<void>;
  onSwitchNetwork: () => Promise<boolean>;
}) {
  const { authenticated } = usePrivy();
  const canTrade = authenticated && isConnected;
  const label = needsNetworkSwitch
    ? "Switch to Robinhood testnet"
    : isLimit
      ? "Place limit order"
      : "Place order";

  const onClick = async () => {
    if (needsNetworkSwitch) {
      const ok = await onSwitchNetwork();
      if (!ok) return;
    }
    await onOpen();
  };

  return (
    <OrderButton
      canTrade={canTrade}
      busy={busy}
      isLimit={isLimit}
      onClick={onClick}
      label={label}
      softDisable={canTrade && !canSign && !needsNetworkSwitch}
    />
  );
}

function OrderButton({
  canTrade,
  busy,
  isLimit,
  onClick,
  label,
  softDisable = false,
}: {
  canTrade: boolean;
  busy: boolean;
  isLimit: boolean;
  onClick: () => void | Promise<void>;
  label: string;
  softDisable?: boolean;
}) {
  return (
    <button
      type="button"
      className="trade-place-btn"
      disabled={!canTrade || busy}
      aria-busy={softDisable || busy}
      onClick={() => void onClick()}
    >
      {busy ? (isLimit ? "Shielding limit…" : "Shielding & proving…") : label}
    </button>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-fog">{k}</span>
      <span className="tabular-nums text-paper">{v}</span>
    </div>
  );
}
