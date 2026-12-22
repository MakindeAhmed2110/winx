import { useEffect, useLayoutEffect, useState, useRef, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { formatUnits } from "viem";
import { useLocation, useNavigate } from "react-router";
import { usePrivyStatus } from "../auth/privy-status";
import { PrivyAddressSync } from "../../hooks/useSessionAddress";
import { holdOtherMarks } from "../../hooks/use-live-mark";
import { useTradeDesk } from "../../hooks/useTradeDesk";
import { markets } from "../../lib/config";
import { PageReadyProvider, usePageReadyGate } from "../../lib/page-ready";
import { useTabActive } from "../../lib/tab-alive";
import { useMediaQuery } from "../../lib/use-media-query";
import { useOrderMotion } from "../../lib/order-motion";
import { MarketTicker } from "./MarketTicker";
import { MobileOrderSheet } from "./MobileOrderSheet";
import { useTradeDock } from "./MobileDockContext";
import { OrderBook } from "./OrderBook";
import { OrderForm } from "./OrderForm";
import { PositionsPanel } from "./PositionsPanel";
import { CardGlow, type GlowLayer } from "../CardGlow";
import { PageBackdrop } from "../PageBackdrop";
import { TradeFooter } from "./TradeFooter";
import { TradeHeader } from "./TradeHeader";
import { ResizeHandle, usePersistedShare } from "./ResizeHandle";
import { TradeSuccessModal } from "./TradeSuccessModal";
import { TradingChart } from "./TradingChart";
import { useVenue } from "../../lib/venue";
import {
  BookSkeleton,
  ChartSkeleton,
  OrderFormSkeleton,
  PaneTabsSkeleton,
  PositionsSkeleton,
  SkeletonCover,
  TickerSkeleton,
  TradesSkeleton,
  skelHost,
} from "./TradeSkeletons";

/** How far the handles drag. The default sizes and the same minimums are in
    app.css ("Golden canon grid"); keep the two in step. */
const CARD_MIN = 408;
const ACCOUNT_MIN = 240;
const ORDER_MIN = 340;
const ORDER_MAX = 640;
const LEFT_MIN = 720;
/** Short windows (a laptop, or Windows scaled to 150% and up) keep the sizes
    from before the grid, and the left column scrolls. Same query in app.css. */
const SHORT_WINDOW = "(max-height: 899.98px)";
const SHORT_CARD_H = 655;
const SHORT_ACCOUNT_MIN = 344;
const GAP = 10;
const asPercent = (share: number) => `${(share * 100).toFixed(3)}%`;

/**
 * The market card's two Figma glows (card 1261 x 649.94 in Figma).
 *
 * The glow sits on top at 10%. Over the card's near-black background that
 * looks the same as a glow behind it.
 */
const MARKET_GLOW: readonly GlowLayer[] = [
  { left: "-63.8%", top: "3%", width: "220.8%", height: "52.59%", rotate: 37.2 },
  { left: "7.0%", top: "-40.77%", width: "134.57%", height: "89.26%", rotate: 30.1 },
];

/** Book sits beside the chart only from this width (matches example/frontend). */
const BOOK_BESIDE_CHART = "(min-width: 1280px)";
const DESKTOP = "(min-width: 1024px)";

/** A typed price, or null while it's empty or not a price. */
const priceOf = (text: string) => {
  const n = Number(text.replace(/,/g, ""));
  return text && Number.isFinite(n) && n > 0 ? n : null;
};

type MobilePane = "chart" | "book" | "trades";

/**
 * Layout mirrors example/frontend TerminalView:
 * main column → pair+stats, chart|book, positions
 * right rail → order form
 * Below lg, Figma mobile: chart tabs, positions, LONG/SHORT + bottom nav.
 */
export function TradePage() {
  const desk = useTradeDesk();
  // The open position in this market (the newest), for the chart's PnL.
  const heldPosition = (() => {
    const id = markets[desk.marketKey]?.id;
    const p = desk.positions.filter((x) => x.marketId === id).at(-1);
    if (!p) return null;
    return {
      isLong: p.isLong,
      entry: Number(p.entryPrice) / 1e8,
      notional: Number(formatUnits(BigInt(p.size), 6)),
    };
  })();
  const venue = useVenue();
  const location = useLocation();
  const navigate = useNavigate();
  const privyStatus = usePrivyStatus();
  const [bookCollapsed, setBookCollapsed] = useState(false);
  const [mobilePane, setMobilePane] = useState<MobilePane>("chart");
  const [orderOpen, setOrderOpen] = useState(false);
  const bookBeside = useMediaQuery(BOOK_BESIDE_CHART);
  const desktop = useMediaQuery(DESKTOP);
  const bookHidden = bookBeside ? bookCollapsed : false;
  // Figma "Drag" handles: the market card height and the order panel width can
  // be dragged, and are remembered on this device. Until then (null) they
  // follow the golden canon grid in app.css.
  const [cardShare, setCardShare] = usePersistedShare("winx.layout.cardShare");
  // Short windows remember their own height, so neither layout upsets the other.
  const [shortCardShare, setShortCardShare] = usePersistedShare("winx.layout.shortCardShare");
  const shortWindow = useMediaQuery(SHORT_WINDOW);
  const saveCardShare = shortWindow ? setShortCardShare : setCardShare;
  const [orderShare, setOrderShare] = usePersistedShare("winx.layout.orderShare");
  const leftColRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const orderRef = useRef<HTMLElement>(null);
  const columnH = () => leftColRef.current?.clientHeight || 1;
  const rowW = () => leftColRef.current?.parentElement?.clientWidth || 1;
  // Every loading panel shows a shimmer skeleton, and Long / Short stay hidden,
  // until the chart, books, ticker, wallet reads, auth, images and fonts are in.
  const { phase, revealed, report } = usePageReadyGate(
    privyStatus !== "loading" && !desk.loading,
  );
  const loading = !revealed;
  // The market on screen connects first; the other coins once the page shows.
  useLayoutEffect(() => (revealed ? undefined : holdOtherMarks()), [revealed]);

  useEffect(() => {
    if (location.hash === "#portfolio") {
      navigate("/portfolio", { replace: true });
    }
  }, [location.hash, navigate]);

  const openSide = (long: boolean) => {
    if (!revealed) return;
    desk.setIsLong(long);
    setOrderOpen(true);
  };

  // Phones: the dock is shared with Markets and Portfolio (routes/dock-layout.tsx).
  // Long / Short grow its bar into Figma's "Order flow" ticket, portalled in here.
  // Perps stays mounted behind Markets and Portfolio (dock-layout.tsx); the
  // ticket and the success popup wait there until you come back.
  const tabActive = useTabActive();
  // The desktop Place order button plays out its success first.
  const orderMotion = useOrderMotion();
  const holdOpenSuccess = orderMotion && desk.success?.kind === "open";
  const flowOpen = orderOpen && !desktop && tabActive;
  const flowHost = useTradeDock(
    {
      onLong: () => openSide(true),
      onShort: () => openSide(false),
      onDismissFlow: () => {
        if (desk.busy) return;
        // The ticket already showed "Order has been filled".
        if (desk.success?.kind === "open") desk.dismissSuccess();
        setOrderOpen(false);
      },
    },
    flowOpen,
    phase,
  );

  return (
    <PageReadyProvider value={report}>
    <div className="trade-desk relative isolate flex h-dvh min-h-0 flex-col overflow-hidden text-paper">
      {/* The page scrolls on desktop; the glows stay pinned to the window.
          The glows are a Private look: Public has none. */}
      <PageBackdrop bottom={venue === "private"} corner={venue === "private"} fixed />
      <div className="noise opacity-[0.06]" />
      {privyStatus === "ready" ? <PrivyAddressSync onAddress={desk.onPrivyAddress} /> : null}

      <TradeHeader
        onFaucetClaimed={() => {
          void desk.refetchUsdw?.();
        }}
      />

      {/* Desktop frame from Figma (1728 x 1117): content 25px from each side,
          top at y 58 (1px under the 59px header), 23px above the 32px footer. */}
      <div className="trade-shell relative z-10 mx-0 mb-0 min-h-0 flex-1 md:mx-2.5 md:mb-2.5 lg:mx-[25px] lg:mb-[23px]">
        <div className="trade-shell-inner relative z-[1] h-full min-h-0">
          <div className="no-scrollbar flex h-full flex-col overflow-x-hidden overflow-y-auto overscroll-x-none px-5 pb-[138px] lg:flex-row lg:gap-0 lg:overflow-hidden lg:p-0 lg:pb-0">
            {/* Figma left column: the market card (ticker, chart, book) and the
                account panel under it, 10px apart. The account panel takes the
                rest of the height; below ~1117px tall the column scrolls. */}
            <div
              ref={leftColRef}
              className="no-scrollbar max-lg:contents lg:flex lg:min-w-0 lg:flex-1 lg:flex-col lg:overflow-y-auto"
            >
              {/* Figma market card: black 82% with two faint purple glows, a 1px
                  white 7% inside stroke and 10px padding inside the stroke.
                  z-[1] keeps the market dropdown above the account panel where
                  it hangs past the card. Figma also gives the card a 40.95px
                  backdrop blur; it's left off because the page behind is a
                  flat colour (so it changes nothing) and a blur here would stop
                  the dropdown's own blur reaching the account panel.
                  Phones: Figma "Market header" card holding the pair row,
                  the Chart / Order book / Trades tabs and the selected pane. */}
              <div
                ref={cardRef}
                style={
                  {
                    "--card-h": cardShare === null ? undefined : asPercent(cardShare),
                    "--card-h-short": shortCardShare === null ? undefined : asPercent(shortCardShare),
                  } as CSSProperties
                }
                className="trade-market-card lg:relative lg:z-[1] lg:isolate lg:flex lg:shrink-0 lg:flex-col lg:gap-[15px] lg:bg-black/[0.82] lg:p-[11px] lg:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)]"
              >
                {/* The light beam is a Private look: Public has none. */}
                {venue === "private" ? <CardGlow layers={MARKET_GLOW} className="glow-appear z-[5]" /> : null}
                <div className={`lg:p-2.5 ${skelHost(phase)}`} aria-busy={loading}>
                  <SkeletonCover phase={phase}>
                    <TickerSkeleton />
                  </SkeletonCover>
                  <MarketTicker
                    marketKey={desk.marketKey}
                    onSelect={desk.selectMarket}
                    markUsd={desk.markUsd}
                    leverage={desk.leverage}
                  />
                </div>

                <div className="trade-market-stage lg:contents">
                  <div className={`trade-mobile-panes lg:hidden ${skelHost(phase)}`} aria-busy={loading}>
                    <SkeletonCover phase={phase}>
                      <PaneTabsSkeleton />
                    </SkeletonCover>
                    {(
                      [
                        ["chart", "Chart"],
                        ["book", "Order book"],
                        ["trades", "Trades"],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className={`trade-mobile-pane ${mobilePane === id ? "is-active" : ""}`}
                        onClick={() => setMobilePane(id)}
                      >
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>

                  {/* Figma: chart (fills) beside the book, taking the rest of the
                      card. Below 1280px the book drops under the chart. */}
                  <div className="trade-chart-book lg:flex lg:flex-col lg:items-stretch lg:gap-2.5 xl:min-h-0 xl:flex-1 xl:flex-row xl:gap-0">
                    <div
                      className={`flex min-w-0 lg:min-w-0 lg:flex-1 ${
                        mobilePane === "chart" ? "" : "max-lg:hidden"
                      }`}
                    >
                      <div
                        className={`trade-chart-wrap trade-chart-wrap-mobile w-full min-w-0 ${skelHost(phase)}`}
                        aria-busy={loading}
                      >
                        <SkeletonCover phase={phase}>
                          <ChartSkeleton />
                        </SkeletonCover>
                        <TradingChart
                          marketKey={desk.marketKey}
                          divider={!bookHidden}
                          order={{
                            isLong: desk.isLong,
                            onSide: desk.setIsLong,
                            entry:
                              desk.orderType === "limit"
                                ? priceOf(desk.limitPrice)
                                : desk.orderType === "trigger"
                                  ? priceOf(desk.triggerPrice)
                                  : null,
                            tp: priceOf(desk.takeProfitPrice),
                            sl: priceOf(desk.stopLossPrice),
                            marginUsd: Number(desk.sizeUsd) || 0,
                            markUsd: desk.markUsd,
                            leverage: desk.leverage,
                            position: heldPosition,
                            // The chart's picks and drags fill in the order form, live.
                            onEntry: (price) => {
                              desk.setLimitPrice(String(price));
                              desk.setOrderType("limit");
                            },
                            onTp: (price) => desk.setTakeProfitPrice(price == null ? "" : String(price)),
                            onSl: (price) => desk.setStopLossPrice(price == null ? "" : String(price)),
                          }}
                        />
                      </div>
                    </div>

                    <div className="shrink-0 xl:self-stretch" id="markets">
                      <div
                        className={`trade-book-mobile lg:hidden ${skelHost(phase)} ${
                          mobilePane === "book" || mobilePane === "trades" ? "" : "hidden"
                        }`}
                        aria-busy={loading}
                      >
                        <SkeletonCover phase={phase}>
                          {mobilePane === "trades" ? <TradesSkeleton /> : <BookSkeleton tabs={false} />}
                        </SkeletonCover>
                        <OrderBook
                          marketKey={desk.marketKey}
                          collapsed={false}
                          collapsible={false}
                          forcedTab={mobilePane === "trades" ? "trades" : "book"}
                          onSelectPrice={desk.selectBookPrice}
                          hideTabs
                        />
                      </div>

                      <div
                        className={`trade-book-desktop hidden h-full lg:block ${skelHost(phase)}`}
                        aria-busy={loading}
                      >
                        <SkeletonCover phase={phase}>
                          <BookSkeleton />
                        </SkeletonCover>
                        <OrderBook
                          marketKey={desk.marketKey}
                          collapsed={bookHidden}
                          collapsible={bookBeside}
                          onSelectPrice={desk.selectBookPrice}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Figma Drag (867:90806): the 10px gap, dragged to resize the
                  chart and book (from 1280px, where the book sits beside it). */}
              <div className="hidden h-2.5 shrink-0 lg:block xl:hidden" aria-hidden />
              <ResizeHandle
                axis="y"
                className="hidden xl:flex"
                label="Resize chart"
                measure={() => cardRef.current?.offsetHeight ?? 0}
                onChange={(px) => saveCardShare(px / columnH())}
                onReset={() => saveCardShare(null)}
                limits={() => [
                  CARD_MIN,
                  shortWindow
                    ? Math.max(SHORT_CARD_H, columnH() - GAP - SHORT_ACCOUNT_MIN)
                    : columnH() - GAP - ACCOUNT_MIN,
                ]}
              />

              <div
                className={`lg:flex lg:min-h-[344px] lg:flex-1 lg:flex-col xl:[@media(min-height:899.99px)]:min-h-[240px] ${skelHost(phase)}`}
                id="portfolio"
                aria-busy={loading}
              >
                <SkeletonCover phase={phase}>
                  <PositionsSkeleton />
                </SkeletonCover>
                <PositionsPanel
                  desk={desk}
                  // Traders panel = the order book beside the chart (from 1280px,
                  // where it can fold away; below that it sits under the chart).
                  tradersPanelOpen={!bookHidden}
                  onToggleTradersPanel={
                    bookBeside ? () => setBookCollapsed((v) => !v) : undefined
                  }
                />
              </div>
            </div>

            {/* Figma Drag (867:91300): the 10px gap, dragged to resize the
                order panel. */}
            <ResizeHandle
              axis="x"
              className="hidden lg:flex"
              label="Resize order panel"
              measure={() => orderRef.current?.offsetWidth ?? 0}
              onChange={(px) => setOrderShare(px / rowW())}
              onReset={() => setOrderShare(null)}
              limits={() => [
                ORDER_MIN,
                // A very wide window's own grid size can pass ORDER_MAX.
                Math.min(Math.max(ORDER_MAX, orderRef.current?.offsetWidth ?? 0), rowW() - GAP - LEFT_MIN),
              ]}
            />

            {/* Figma order panel, full height (its width can be dragged). */}
            <aside
              ref={orderRef}
              className={`trade-order-rail hidden lg:block lg:h-full lg:shrink-0 ${skelHost(phase)}`}
              style={
                (orderShare === null ? undefined : { "--order-w": asPercent(orderShare) }) as
                  | CSSProperties
                  | undefined
              }
              aria-busy={loading}
              inert={loading}
            >
              <SkeletonCover phase={phase}>
                <OrderFormSkeleton />
              </SkeletonCover>
              <OrderForm desk={desk} />
            </aside>
          </div>
        </div>
      </div>

      <TradeFooter />

      {flowOpen && flowHost
        ? createPortal(
            <MobileOrderSheet desk={desk} onClose={() => setOrderOpen(false)} />,
            flowHost,
          )
        : null}

      {desk.success && tabActive && (!orderOpen || desktop) && !holdOpenSuccess ? (
        <TradeSuccessModal
          result={desk.success}
          onClose={desk.dismissSuccess}
          onPrimary={() => {
            desk.setBottomTab(
              desk.success?.kind === "close"
                ? "notes"
                : desk.success?.kind === "unshield"
                  ? "positions"
                  : desk.success?.kind === "limit"
                    ? "orders"
                    : "positions",
            );
          }}
        />
      ) : null}
    </div>
    </PageReadyProvider>
  );
}
