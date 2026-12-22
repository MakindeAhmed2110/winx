import { useEffect, useRef, useState } from "react";
import { markets } from "../../lib/config";
import { formatCompactUsd, formatNumber } from "../../lib/format";
import { useReportReady } from "../../lib/page-ready";
import type { MarketKey } from "../../hooks/useTradeDesk";
import {
  useOrderBook,
  usePublicTrades,
  usePublicTradesLoaded,
  type BookLevel,
} from "../../hooks/use-order-book";

type BookTab = "book" | "trades";
type SizeUnit = "coin" | "usd";

/** Figma trims text boxes to cap height; this keeps boxes the same size here. */
const TRIM = "[text-box:trim-both_cap_alphabetic]";
/** Figma book text: Satoshi Regular 12px, -2% tracking, uppercase. */
const T12 = `text-[12px] uppercase leading-normal tracking-[-0.24px] tabular-nums ${TRIM}`;
/** Figma price colours: asks #f63c6b, bids #10edbf (trades: #f73b6b / #0fedbf). */
const ASK_TEXT = "text-[#f63c6b]";
const BID_TEXT = "text-[#10edbf]";

const ASK_GRADIENT =
  "linear-gradient(90deg, rgba(246,61,109,0.2) 2.8846%, rgba(246,61,109,0.116) 20.192%, rgba(246,61,109,0.073) 81.25%, rgba(246,61,109,0) 100%)";
const BID_GRADIENT =
  "linear-gradient(90deg, rgba(16,237,191,0.2) 2.8846%, rgba(16,237,191,0.116) 20.192%, rgba(16,237,191,0.073) 81.25%, rgba(16,237,191,0) 100%)";
/** Figma selected tab: white 10% under a purple-to-lavender fade at the bottom. */
const TAB_FILL =
  "linear-gradient(180deg, rgba(0,0,0,0) 50%, rgba(177,95,248,0.06) 76.923%, rgba(184,188,249,0.2) 100%), linear-gradient(90deg, rgba(255,255,255,0.1), rgba(255,255,255,0.1))";

/** Figma "Order book panel": 342px wide. */
export const ORDER_BOOK_WIDTH = 342;
/** Hidden from the account panel's Traders panel button: folds away fully. */
const COLLAPSED_WIDTH = 0;
const EASE = "duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]";
const DEPTH = 6;
/** Figma book row (33px), the header (28px + 10.94px) and the spread row (36px). */
const ROW_H = 33;
const BOOK_CHROME = 28 + 10.94 + 36;
/** Most levels shown per side, however tall the frame gets. */
const MAX_DEPTH = 40;
/** Trades tab: 14 rows at Figma's size, then as many as the frame fits. */
const TRADE_ROWS = 14;
/** The feed's backlog holds 50 trades, so never ask for more rows than that. */
const MAX_TRADE_ROWS = 50;
const TRADES_CHROME = 28 + 10.94;
/** Trade bar length, as a % of the row: Figma's shortest and longest bars. */
const TRADE_BAR_MIN = 35;
const TRADE_BAR_MAX = 90;

const TABS = [
  ["book", "Order book"],
  ["trades", "Trades"],
] as const;

/** Price grouping steps per market (Extended tick sizes upward). */
export const TICKS: Partial<Record<MarketKey, number[]>> = {
  btc: [1, 10, 50, 100],
  eth: [0.1, 1, 5, 10],
  bnb: [0.1, 0.5, 1, 5],
  xrp: [0.0001, 0.001, 0.01, 0.1],
  sol: [0.01, 0.1, 1, 5],
  trx: [0.0001, 0.001, 0.01],
  hype: [0.01, 0.1, 1, 5],
  zec: [0.1, 1, 5, 10],
  xmr: [0.1, 1, 5, 10],
  doge: [0.00001, 0.0001, 0.001, 0.01],
};

function ticksFor(key: MarketKey, decimals: number): number[] {
  return (
    TICKS[key] ??
    (decimals >= 4 ? [0.0001, 0.001, 0.01, 0.1] : decimals >= 2 ? [0.01, 0.1, 1, 5] : [1, 10, 50, 100])
  );
}

const tickDecimals = (tick: number) =>
  tick >= 1 ? 0 : (String(tick).split(".")[1]?.length ?? 0);

/**
 * Figma "Order book panel" (Tab=Order book / Tab=Trades): 10px padding, 18px
 * between the tabs, the selectors and the table. Rows are 33px with 20px side
 * padding; the depth bar runs from the left with a 3px edge.
 */
export function OrderBook({
  marketKey,
  collapsed = false,
  collapsible = false,
  forcedTab,
  hideTabs = false,
  onSelectPrice,
}: {
  marketKey: MarketKey;
  collapsed?: boolean;
  /** Beside the chart: fixed width, and can fold away. Otherwise it fills its row. */
  collapsible?: boolean;
  forcedTab?: BookTab;
  hideTabs?: boolean;
  onSelectPrice?: (price: number) => void;
}) {
  const [tab, setTab] = useState<BookTab>(forcedTab ?? "book");
  const live = !collapsed;
  const activeTab = forcedTab ?? tab;

  // Trades loads with the book, whichever tab is showing, so opening it is
  // instant. The page's skeletons wait for both.
  const feed = markets[marketKey].book;
  const tradesLoaded = usePublicTradesLoaded(feed, live);
  useReportReady("trades", !live || !feed || tradesLoaded);

  return (
    <section
      className={`trade-book relative h-[420px] shrink-0 overflow-hidden transition-[width] sm:h-[561px] xl:h-full ${EASE}`}
      style={{
        width: collapsible ? (collapsed ? COLLAPSED_WIDTH : ORDER_BOOK_WIDTH) : "100%",
      }}
    >
      <div
        inert={collapsed || undefined}
        className={`absolute inset-y-0 left-0 flex h-full flex-col gap-[18px] overflow-hidden p-2.5 xl:pl-5 xl:pr-0 transition-[opacity,translate] ${EASE} ${
          collapsed ? "-translate-x-6 opacity-0" : "translate-x-0 opacity-100 delay-100"
        }`}
        style={{ width: collapsible ? ORDER_BOOK_WIDTH : "100%" }}
      >
        {hideTabs ? null : (
          // Shown and hidden from the account panel's Traders panel button,
          // so the tabs run the full width (no caret toggle at the end).
          <div className="flex h-5 w-full shrink-0">
            {TABS.map(([k, label]) => (
              <BookTabButton
                key={k}
                label={label}
                active={activeTab === k}
                onClick={() => setTab(k)}
              />
            ))}
          </div>
        )}

        <div key={activeTab} className="trade-swap min-h-0 flex-1 overflow-hidden">
          {activeTab === "book" ? (
            <BookBody marketKey={marketKey} live={live} onSelectPrice={onSelectPrice} />
          ) : (
            <TradesBody marketKey={marketKey} live={live} />
          )}
        </div>
      </div>

    </section>
  );
}

/**
 * Figma book tab: 20px tall, 20px side padding, Orbitron SemiBold 11px.
 * Selected: white 10% fill with a purple fade and a 2px white stroke outside
 * the bottom edge. The stroke grows in like the positions tabs; hover shows
 * the fill at half strength, as on the order type tabs.
 */
function BookTabButton({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className="group relative flex h-5 min-w-px flex-1 items-center justify-center px-5 outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/35"
    >
      <span
        aria-hidden
        className={`pointer-events-none absolute inset-0 transition-opacity duration-200 ease-[cubic-bezier(0,0,0.58,1)] motion-reduce:transition-none ${
          active ? "opacity-100" : "opacity-0 group-hover:opacity-50"
        }`}
        style={{ backgroundImage: TAB_FILL }}
      />
      {active ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-0 -bottom-0.5 h-0.5 origin-center animate-[trade-tab-in_0.3s_ease] bg-white motion-reduce:animate-none"
        />
      ) : null}
      <span
        className={`relative whitespace-nowrap font-display text-[11px] font-semibold uppercase leading-normal tracking-[0.88px] text-white ${TRIM}`}
      >
        {label}
      </span>
    </button>
  );
}

/**
 * Figma table header: 28px tall, 20px side padding, labels at 50%, with a 1px
 * white 20% line just under it. Rows start 10.94px below the row (10px gap
 * plus a 0.94px spacer in Figma).
 */
function HeaderRow({ cols }: { cols: readonly [string, string, string] }) {
  return (
    <div className="mb-[10.94px] flex h-7 w-full shrink-0 items-center gap-2.5 px-5 shadow-[0_1px_0_rgba(255,255,255,0.2)]">
      <span className="flex min-w-px flex-1 items-center">
        <span className={`whitespace-nowrap text-white opacity-50 ${T12}`}>{cols[0]}</span>
      </span>
      <span className="flex min-w-px flex-1 items-center">
        <span className={`whitespace-nowrap text-white opacity-50 ${T12}`}>{cols[1]}</span>
      </span>
      <span className="flex min-w-px flex-1 items-center justify-end">
        <span className={`whitespace-nowrap text-white opacity-50 ${T12}`}>{cols[2]}</span>
      </span>
    </div>
  );
}

function BookBody({
  marketKey,
  live,
  onSelectPrice,
}: {
  marketKey: MarketKey;
  live: boolean;
  onSelectPrice?: (price: number) => void;
}) {
  const market = markets[marketKey];
  const ticks = ticksFor(marketKey, market.priceDecimals);
  const [tickIndex, setTickIndex] = useState(0);
  const [unit, setUnit] = useState<SizeUnit>("coin");
  const tick = ticks[Math.min(tickIndex, ticks.length - 1)];

  useEffect(() => setTickIndex(0), [marketKey]);

  // Rows follow the frame's height: dragging the chart taller or shorter adds
  // or removes buy and sell rows (6 each at Figma's size). As many 33px rows
  // fit as the height allows (the extra one goes to the sells when the count
  // is odd), and the last few pixels are shared between them, so the book
  // always reaches the bottom of its frame with no gap.
  const listRef = useRef<HTMLDivElement>(null);
  const [fitRows, setFitRows] = useState({ asks: DEPTH, bids: DEPTH, rowH: ROW_H });
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const fit = () => {
      const room = el.clientHeight - BOOK_CHROME;
      const total = Math.max(2, Math.min(MAX_DEPTH * 2, Math.floor(room / ROW_H)));
      const asks = Math.ceil(total / 2);
      const next = { asks, bids: total - asks, rowH: Math.max(ROW_H, room / total) };
      setFitRows((prev) =>
        prev.asks === next.asks && prev.bids === next.bids && Math.abs(prev.rowH - next.rowH) < 0.1
          ? prev
          : next,
      );
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const askRows = fitRows.asks;
  const bidRows = fitRows.bids;
  const rowH = fitRows.rowH;
  const depth = Math.max(askRows, bidRows);
  const book = useOrderBook(live ? market.book : "", tick, depth);

  // Rows added because the frame grew come in one after another, outward
  // from the spread, 45ms apart like the market picker's list.
  const grown = useRef({ asks: askRows, bids: bidRows, at: 0 });
  const last = useRef({ asks: askRows, bids: bidRows });
  if (askRows !== last.current.asks || bidRows !== last.current.bids) {
    grown.current = { ...last.current, at: Date.now() };
    last.current = { asks: askRows, bids: bidRows };
  }
  const delayFor = (side: "asks" | "bids", distance: number) => {
    const from = grown.current[side];
    return distance >= from && Date.now() - grown.current.at < 1000
      ? Math.min(distance - from, 8) * 45
      : 0;
  };
  useReportReady("order-book", !live || !market.book || book.ready);
  const asks = [...book.asks].reverse();
  const maxTotal = Math.max(
    book.asks.at(-1)?.total ?? 0,
    book.bids.at(-1)?.total ?? 0,
    Number.EPSILON,
  );
  const spread =
    book.bestAsk != null && book.bestBid != null ? book.bestAsk - book.bestBid : null;
  const mid = spread != null ? (book.bestAsk! + book.bestBid!) / 2 : null;
  const priceDecimals = Math.max(tickDecimals(tick), tickDecimals(ticks[0]));

  const fmtSize = (l: BookLevel, total = false) => {
    const qty = total ? l.total : l.size;
    return unit === "usd"
      ? formatCompactUsd(qty * l.price)
      : formatNumber(qty, qty >= 100 ? 2 : 4);
  };

  const symbol = marketKey.toUpperCase();
  const unitLabel = unit === "coin" ? symbol : "USD";

  return (
    <div className="flex h-full w-full flex-col items-start gap-[18px]">
      <div className="flex h-5 w-full shrink-0 items-center justify-between">
        <Dropdown
          label="Price grouping"
          value={tickIndex}
          options={ticks.map((t, i) => ({ value: i, label: formatNumber(t, tickDecimals(t)) }))}
          onChange={setTickIndex}
        />
        <Dropdown
          label="Size unit"
          align="end"
          value={unit}
          options={[
            { value: "coin", label: symbol },
            { value: "usd", label: "USD" },
          ]}
          onChange={setUnit}
        />
      </div>

      <div ref={listRef} className="flex min-h-0 w-full flex-1 flex-col items-center">
        <HeaderRow cols={["Price", `Size (${unitLabel})`, `Total (${unitLabel})`]} />

        {!market.book ? (
          <div className="flex w-full flex-1 items-center justify-center px-6 text-center">
            <span className={`text-white opacity-50 ${T12}`}>No public book for this market.</span>
          </div>
        ) : !book.connected && book.asks.length === 0 ? (
          <div className="flex w-full flex-1 items-center justify-center">
            <span className={`animate-pulse whitespace-nowrap text-white opacity-50 ${T12}`}>
              Connecting to {market.book}…
            </span>
          </div>
        ) : (
          <>
            {Array.from({ length: askRows }, (_, i) => {
              const level = asks[i - (askRows - Math.min(askRows, asks.length))];
              return level ? (
                <BookRow
                  key={`a${level.price}`}
                  height={rowH}
                  delay={delayFor("asks", askRows - 1 - i)}
                  level={level}
                  side="ask"
                  maxTotal={maxTotal}
                  priceDecimals={priceDecimals}
                  size={fmtSize(level)}
                  total={fmtSize(level, true)}
                  onSelectPrice={onSelectPrice}
                />
              ) : (
                <EmptyRow key={`ae${i}`} height={rowH} />
              );
            })}
            {/* Figma spread row: 36px, centred, 50%. */}
            <div className="flex h-9 w-full shrink-0 items-center justify-center px-5">
              <span className={`whitespace-nowrap text-white opacity-50 ${T12}`}>
                Spread:{" "}
                {spread == null || mid == null
                  ? "—"
                  : `${formatNumber(spread, Math.max(priceDecimals, market.priceDecimals))} (${((spread / mid) * 100).toFixed(4)}%)`}
              </span>
            </div>
            {Array.from({ length: bidRows }, (_, i) => {
              const level = book.bids[i];
              return level ? (
                <BookRow
                  key={`b${level.price}`}
                  height={rowH}
                  delay={delayFor("bids", i)}
                  level={level}
                  side="bid"
                  maxTotal={maxTotal}
                  priceDecimals={priceDecimals}
                  size={fmtSize(level)}
                  total={fmtSize(level, true)}
                  onSelectPrice={onSelectPrice}
                />
              ) : (
                <EmptyRow key={`be${i}`} height={rowH} />
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Figma selector: Satoshi 14px at 50% with a 20px caret, 6px apart. Opens a
 * small glass menu (the order book panel's black 82%, 1px white 7% stroke,
 * blur) listing every option; the chosen one is full white, the rest 50%,
 * 80% on hover. Closes on a pick, a click outside or Escape. The menu eases
 * in from 4px above over 150ms; the caret turns over with it.
 */
function Dropdown<T extends string | number>({
  label,
  value,
  options,
  onChange,
  align = "start",
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const current = options.find((o) => o.value === value) ?? options[0];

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
    <div ref={rootRef} className="relative z-10">
      <button
        type="button"
        aria-label={`${label}: ${current?.label ?? ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`flex h-5 items-center justify-center gap-1.5 transition-opacity duration-200 hover:opacity-80 ${
          open ? "opacity-80" : "opacity-50"
        }`}
      >
        <span
          className={`whitespace-nowrap text-[14px] uppercase leading-normal tracking-[-0.28px] text-white ${TRIM}`}
        >
          {current?.label}
        </span>
        <img
          src="/logo/icon-caret-down.svg"
          alt=""
          width={20}
          height={20}
          className={`size-5 transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>
      <ul
        role="listbox"
        aria-label={label}
        className={`absolute top-[calc(100%+8px)] ${align === "end" ? "right-0" : "left-0"} flex min-w-[88px] flex-col bg-black/[0.82] p-1 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)] backdrop-blur-[20px] transition-[opacity,translate] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
          open ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-1 opacity-0"
        }`}
      >
        {options.map((option) => {
          const selected = option.value === value;
          return (
            <li key={String(option.value)} role="option" aria-selected={selected}>
              <button
                type="button"
                tabIndex={open ? 0 : -1}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                }}
                className={`flex h-7 w-full items-center whitespace-nowrap px-2.5 transition-[opacity,background-color] duration-150 hover:bg-white/5 ${
                  align === "end" ? "justify-end" : "justify-start"
                } ${selected ? "bg-white/10 opacity-100" : "opacity-50 hover:opacity-80"}`}
              >
                <span
                  className={`text-[14px] uppercase leading-normal tracking-[-0.28px] text-white ${TRIM}`}
                >
                  {option.label}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function EmptyRow({ height = ROW_H }: { height?: number }) {
  return <div className="h-[33px] w-full shrink-0" style={{ height }} />;
}

function BookRow({
  height = ROW_H,
  delay = 0,
  level,
  side,
  maxTotal,
  priceDecimals,
  size,
  total,
  onSelectPrice,
}: {
  /** Row height: 33px, plus its share of the frame's leftover pixels. */
  height?: number;
  /** Appear delay (ms) when it comes in with a batch of new rows. */
  delay?: number;
  level: BookLevel;
  side: "ask" | "bid";
  maxTotal: number;
  priceDecimals: number;
  size: string;
  total: string;
  onSelectPrice?: (price: number) => void;
}) {
  const ask = side === "ask";
  const prevSize = useRef(level.size);
  const [flash, setFlash] = useState<{ id: number } | null>(null);

  useEffect(() => {
    if (level.size === prevSize.current) return;
    setFlash((f) => ({ id: (f?.id ?? 0) + 1 }));
    prevSize.current = level.size;
  }, [level.size]);

  return (
    <div
      className={`book-row-in relative flex h-[33px] w-full shrink-0 items-center gap-2.5 overflow-clip px-5 ${
        onSelectPrice ? "cursor-pointer hover:bg-white/[0.04]" : ""
      }`}
      onClick={onSelectPrice ? () => onSelectPrice(level.price) : undefined}
      title={onSelectPrice ? "Click to set limit price" : undefined}
      style={{ height, ...(delay ? { animationDelay: `${delay}ms` } : null) }}
    >
      <span
        aria-hidden
        className={`absolute top-1/2 left-0 h-[38px] -translate-y-1/2 border-l-[3px] transition-[width] duration-300 ease-out ${
          ask ? "border-[#f63d6d]" : "border-[#10edbf]"
        }`}
        style={{
          width: `${Math.max(2, (level.total / maxTotal) * 100)}%`,
          backgroundImage: ask ? ASK_GRADIENT : BID_GRADIENT,
        }}
      />
      {flash && (
        <span
          key={flash.id}
          aria-hidden
          className={`book-flash pointer-events-none absolute inset-0 ${
            ask ? "bg-[#f63d6d]/15" : "bg-[#10edbf]/15"
          }`}
        />
      )}
      <span className="relative flex min-w-px flex-1 items-center">
        <span className={`whitespace-nowrap ${ask ? ASK_TEXT : BID_TEXT} ${T12}`}>
          ${formatNumber(level.price, priceDecimals)}
        </span>
      </span>
      <span className="relative flex min-w-px flex-1 items-center">
        <span className={`whitespace-nowrap text-white ${T12}`}>{size}</span>
      </span>
      <span className="relative flex min-w-px flex-1 items-center justify-end">
        <span className={`whitespace-nowrap text-white ${T12}`}>{total}</span>
      </span>
    </div>
  );
}

/**
 * Figma Trades tab (1740:142255): the header, then 33px rows of price, size
 * and time (50%). A new trade pulses once: a bar in its side's colour sweeps
 * in from the left, then fades away. Bigger trades get longer bars
 * (square-root scale, so one large trade doesn't flatten the rest).
 */
function TradesBody({ marketKey, live }: { marketKey: MarketKey; live: boolean }) {
  const market = markets[marketKey];
  // As in the book: as many 33px rows as the frame fits, sharing the last few
  // pixels, so the trades always reach the bottom.
  const listRef = useRef<HTMLDivElement>(null);
  const [fitRows, setFitRows] = useState({ rows: TRADE_ROWS, rowH: ROW_H });
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const fit = () => {
      const room = el.clientHeight - TRADES_CHROME;
      // Hidden pages measure 0: keep the last fit.
      if (room <= 0) return;
      const rows = Math.max(1, Math.min(MAX_TRADE_ROWS, Math.floor(room / ROW_H)));
      const rowH = Math.max(ROW_H, room / rows);
      setFitRows((prev) =>
        prev.rows === rows && Math.abs(prev.rowH - rowH) < 0.1 ? prev : { rows, rowH },
      );
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const trades = usePublicTrades(market.book, fitRows.rows, live && !!market.book);
  const maxSize = Math.max(Number.EPSILON, ...trades.map((t) => t.size));
  const symbol = marketKey.toUpperCase();

  return (
    <div ref={listRef} className="flex h-full w-full flex-col items-start">
      <HeaderRow cols={["Price", `Size (${symbol})`, "Time"]} />
      {trades.length === 0 ? (
        <div className="flex w-full flex-1 items-center justify-center px-6 text-center">
          <span className={`whitespace-nowrap text-white opacity-50 ${T12} ${market.book ? "animate-pulse" : ""}`}>
            {market.book ? "Waiting for trades…" : "No public trades for this market."}
          </span>
        </div>
      ) : (
        <div className="flex w-full flex-col overflow-hidden">
          {trades.map((t) => (
            <div
              key={t.id}
              className="book-row-in relative flex h-[33px] w-full shrink-0 items-center gap-2.5 overflow-clip px-5"
              style={{ height: fitRows.rowH }}
            >
              {t.fresh ? (
                <span
                  aria-hidden
                  className="trade-pulse pointer-events-none absolute inset-y-0.5 left-0"
                  style={{
                    width: `${TRADE_BAR_MIN + (TRADE_BAR_MAX - TRADE_BAR_MIN) * Math.sqrt(t.size / maxSize)}%`,
                    backgroundImage: t.side === "buy" ? BID_GRADIENT : ASK_GRADIENT,
                  }}
                />
              ) : null}
              <span className="relative flex min-w-px flex-1 items-center">
                <span
                  className={`whitespace-nowrap ${
                    t.side === "buy" ? "text-[#0fedbf]" : "text-[#f73b6b]"
                  } ${T12}`}
                >
                  ${formatNumber(t.price, market.priceDecimals)}
                </span>
              </span>
              <span className="relative flex min-w-px flex-1 items-center">
                <span className={`whitespace-nowrap text-white ${T12}`}>
                  {formatNumber(t.size, 4)}
                </span>
              </span>
              <span className="relative flex min-w-px flex-1 items-center justify-end">
                <span className={`whitespace-nowrap text-white opacity-50 ${T12}`}>
                  {new Date(t.ts).toISOString().slice(11, 19)}
                </span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
