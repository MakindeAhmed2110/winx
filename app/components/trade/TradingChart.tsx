import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { markets } from "../../lib/config";
import type { MarketKey } from "../../hooks/useTradeDesk";
import { useLiveMark } from "../../hooks/use-live-mark";
import { useRhQuote } from "../../hooks/useRhQuote";
import { useCandles } from "../../hooks/useCandles";
import {
  INTERVAL_MS,
  MORE_RANGE_IDS,
  RANGE_IDS,
  resolveRange,
  type Bar,
  type ChartRange,
  type RangeId,
} from "../../lib/chart/candles";
import { ChartEngine, type DragLevel, type Held, type Plan } from "../../lib/chart/engine";
import { hlCoinsFor } from "../../lib/hyperliquid/client";
import { useReportReady } from "../../lib/page-ready";

/** The order being filled in, for the Short / Long preview. */
export type ChartOrder = {
  isLong: boolean;
  onSide: (long: boolean) => void;
  /** Null for a market order: it follows the price. */
  entry: number | null;
  tp: number | null;
  sl: number | null;
  marginUsd: number;
  /** The desk's own mark, when no live price is in yet. */
  markUsd: number | null;
  leverage: number;
  /** The open position in this market, if any: its PnL shows on the chart. */
  position: { isLong: boolean; entry: number; notional: number } | null;
  /** Picked on the chart: makes the order a limit order at this price. */
  onEntry: (price: number) => void;
  /** Picked or dragged on the chart; null clears it. */
  onTp: (price: number | null) => void;
  onSl: (price: number | null) => void;
};

/**
 * Short / Long on the chart: off, then waiting for the order price (first
 * click), then for the take profit (second click), then set, when the take
 * profit and the stop (the liquidation, until it's dragged) can be moved.
 */
type Stage = "off" | "entry" | "tp" | "set";

const TRIM = "[text-box:trim-both_cap_alphabetic]";
const DAY = 86_400_000;
const ALL_ORDER: readonly RangeId[] = ["5m", "10m", "1H", "4H", "6H", "12H", "1D", "5D", "1M", "3M", "6M", "YTD", "1Y", "5Y", "All"];
/** Every range, shortest first: the dropdown lists its ranges in this order. */
const RANGE_ORDER: readonly RangeId[] = [...RANGE_IDS, ...MORE_RANGE_IDS].sort(
  (a, b) => ALL_ORDER.indexOf(a) - ALL_ORDER.indexOf(b),
);
/** When the toolbar is too narrow, these move into the dropdown first. */
const COLLAPSE: readonly RangeId[] = ["6M", "4H", "5D", "1Y", "1H", "1M", "5m", "1D"];
/**
 * The Short / Long order preview (Figma 1773:340033). False turns both buttons
 * back into "Coming soon" and keeps everything behind them.
 */
const ORDER_PREVIEW: boolean = true;

/**
 * Figma "Chart" (1684:161168): the ranges, Short / Long and full screen in a
 * 28px bar over our own candle chart (lib/chart/engine), fed by Hyperliquid.
 */
export function TradingChart({
  marketKey,
  divider = true,
  order,
}: {
  marketKey: MarketKey;
  /** The 1px line between the chart and the order book; off when the book is folded away. */
  divider?: boolean;
  order: ChartOrder;
}) {
  const market = markets[marketKey];
  // Stocks trade on two exchanges there; the last listed has the deepest book.
  const coin = hlCoinsFor(market).at(-1) ?? null;
  const [range, setRange] = useState<ChartRange>({ id: "5D" });
  const [stage, setStage] = useState<Stage>("off");
  const preview = stage !== "off";
  const [hover, setHover] = useState<Bar | null>(null);
  // Fixed per market and range, so the clock doesn't reload the candles.
  const win = useMemo(() => resolveRange(range, Date.now()), [range, marketKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const feed = useCandles(coin, win.interval, win.from, win.to);
  useReportReady("chart", !coin || feed.status !== "loading");

  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engine = useRef<ChartEngine | null>(null);
  const loaded = useRef("");
  const olderRef = useRef(feed.loadOlder);
  olderRef.current = feed.loadOlder;

  useEffect(() => {
    if (!canvasRef.current) return;
    const e = new ChartEngine(canvasRef.current, {
      onHover: setHover,
      onNeedOlder: () => olderRef.current(),
      onPick: (price) => pickRef.current(price),
      onDragLevel: (level, price) => dragRef.current(level, price),
    });
    engine.current = e;
    loaded.current = "";
    return () => {
      e.destroy();
      engine.current = null;
    };
  }, []);

  useEffect(() => {
    const e = engine.current;
    if (!e) return;
    if (!feed.bars.length) {
      e.clear();
      loaded.current = "";
      setHover(null);
      return;
    }
    if (loaded.current === feed.key) {
      e.update(feed.bars);
      return;
    }
    loaded.current = feed.key;
    const step = INTERVAL_MS[win.interval];
    // A market younger than the range starts at its first candle.
    const from = Math.max(win.from ?? 0, feed.bars[0].t - step);
    e.load(feed.bars, step, from, Math.max(win.to, from + step * 8), market.priceDecimals);
  }, [feed.key, feed.bars]); // eslint-disable-line react-hooks/exhaustive-deps

  const last = feed.bars.at(-1)?.c ?? null;
  // The order form's own price, so both give the same liquidation and results.
  const live = useLiveMark(market.extendedMarket);
  const rh = useRhQuote(market.extendedMarket ? "" : market.rh);
  const mark = live ?? rh.price ?? order.markUsd ?? last;
  const digits = Math.max(2, market.priceDecimals);
  const round = (n: number) => Number(n.toFixed(digits));
  const dir = order.isLong ? 1 : -1;
  /** The same estimate as the order form's Est. liquidation. */
  const liqFor = (px: number) => px * (1 - (dir * 0.9) / order.leverage);
  const plan = useMemo<Plan | null>(() => {
    // A fresh Short / Long starts blank: the order form's prices wait until
    // the order price is picked here.
    if (stage === "off" || stage === "entry") return null;
    const px = order.entry ?? mark;
    if (!px) return null;
    const notional = order.marginUsd * order.leverage;
    const result = (target: number | null) =>
      target != null && notional > 0 ? (dir * (target - px) * notional) / px : null;
    const tp = stage === "tp" ? null : order.tp;
    const sl = stage === "tp" ? null : order.sl;
    return {
      isLong: order.isLong,
      entry: order.entry,
      tp,
      sl,
      // A stop loss replaces the liquidation, since the order closes there first.
      liq: sl != null ? null : liqFor(px),
      tpUsd: result(tp),
      slUsd: result(sl),
      liqUsd: sl == null && order.marginUsd > 0 ? -order.marginUsd : null,
    };
  }, [stage, mark, order.isLong, order.entry, order.tp, order.sl, order.marginUsd, order.leverage]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => engine.current?.setPlan(plan), [plan]);
  // PnL only once the trade is made: the open position's result at the price.
  const pos = order.position;
  const held = useMemo<Held | null>(() => {
    if (!pos || !(pos.entry > 0) || !mark) return null;
    const d = pos.isLong ? 1 : -1;
    return { entry: pos.entry, pnlUsd: (d * (mark - pos.entry) * pos.notional) / pos.entry };
  }, [pos?.isLong, pos?.entry, pos?.notional, mark]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => engine.current?.setHeld(held), [held]);
  useEffect(() => {
    engine.current?.setPicking(stage === "entry" || stage === "tp");
    engine.current?.setDraggable(stage === "set");
  }, [stage]);
  // Another market starts over.
  useEffect(() => setStage("off"), [marketKey]);

  // Clicks on the chart: the order price, then the take profit (on the
  // winning side of the order price; other clicks wait).
  const pickRef = useRef<(price: number) => void>(() => {});
  pickRef.current = (price) => {
    if (!(price > 0)) return;
    if (stage === "entry") {
      order.onEntry(round(price));
      order.onTp(null);
      order.onSl(null);
      setStage("tp");
    } else if (stage === "tp") {
      const entry = order.entry ?? mark;
      if (!entry || dir * (price - entry) <= 0) return;
      order.onTp(round(price));
      setStage("set");
    }
  };
  // Held lines: the take profit stays on the winning side; the liquidation
  // line becomes a stop loss once moved towards the order price, and goes
  // back to the liquidation when dragged past it.
  const dragRef = useRef<(level: DragLevel, price: number) => void>(() => {});
  dragRef.current = (level, price) => {
    const entry = order.entry ?? mark;
    if (!entry) return;
    const tick = 10 ** -digits;
    if (level === "tp") {
      const p = dir > 0 ? Math.max(price, entry + tick) : Math.min(price, entry - tick);
      order.onTp(round(p));
      return;
    }
    const liq = liqFor(entry);
    if (dir * (price - liq) <= 0) {
      order.onSl(null);
      return;
    }
    const p = dir > 0 ? Math.min(price, entry - tick) : Math.max(price, entry + tick);
    order.onSl(round(p));
  };

  const pickSide = (long: boolean) => {
    if (preview && order.isLong === long) {
      setStage("off");
      return;
    }
    // Not on yet: start blank. Already on: only the side changes.
    if (!preview) setStage("entry");
    order.onSide(long);
  };
  useEffect(() => {
    if (stage === "off") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setStage("off");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [stage]);
  const hint =
    stage === "entry"
      ? "Click the chart to set your order price"
      : stage === "tp"
        ? `Click ${order.isLong ? "above" : "below"} it to set your take profit`
        : null;

  // Ranges that don't fit beside Short / Long move into the dropdown, the
  // least used first, and come back when there's room again.
  const barRef = useRef<HTMLDivElement>(null);
  const rangesRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const rangeW = useRef(new Map<RangeId, number>());
  const [collapsed, setCollapsed] = useState<RangeId[]>([]);
  useLayoutEffect(() => {
    const bar = barRef.current;
    const ranges = rangesRef.current;
    const tools = toolsRef.current;
    if (!bar || !ranges || !tools) return;
    const fit = () => {
      let shown = 0;
      ranges.querySelectorAll<HTMLElement>("[data-range]").forEach((el) => {
        const w = el.offsetWidth + 2;
        rangeW.current.set(el.dataset.range as RangeId, w);
        shown += w;
      });
      const fixed = ranges.scrollWidth - shown;
      const room = bar.clientWidth - tools.offsetWidth - 8 - fixed;
      let total = RANGE_IDS.reduce((sum, id) => sum + (rangeW.current.get(id) ?? 0), 0);
      const next: RangeId[] = [];
      for (const id of COLLAPSE) {
        if (total <= room) break;
        next.push(id);
        total -= rangeW.current.get(id) ?? 0;
      }
      setCollapsed((was) => (was.length === next.length && was.every((id, i) => id === next[i]) ? was : next));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(bar);
    ro.observe(tools);
    return () => ro.disconnect();
  }, []);

  const [full, setFull] = useState(false);
  // Full screen fills the window by itself, as a popover: that sits above
  // everything, whatever the page around it does. The browser's own full screen
  // comes on top where it's allowed (not on iPhones or in embedded browsers).
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!full || !el) return;
    el.popover = "manual";
    el.showPopover();
    const page = document.documentElement;
    const onChange = () => {
      if (document.fullscreenElement !== page) {
        setFull(false);
        return;
      }
      // The page itself just moved to the top; put the chart back above it.
      el.hidePopover();
      el.showPopover();
    };
    const onKey = (e: KeyboardEvent) => {
      // The calendar closes first.
      if (e.key === "Escape" && !el.querySelector("form")) setFull(false);
    };
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("keydown", onKey);
    let closed = false;
    const leave = () => {
      if (document.fullscreenElement === page) void document.exitFullscreen().catch(() => {});
    };
    // Closed again before the browser got there: leave at once.
    void page.requestFullscreen?.().then(
      () => closed && leave(),
      () => {},
    );
    return () => {
      closed = true;
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("keydown", onKey);
      leave();
      if (el.matches(":popover-open")) el.hidePopover();
      el.popover = null;
    };
  }, [full]);
  const toggleFull = () => setFull((v) => !v);

  const message = !coin
    ? "No price history for this market yet."
    : feed.status === "error"
      ? "The chart couldn't load."
      : feed.status === "ready" && !feed.bars.length
        ? "No prices in these dates."
        : null;

  return (
    <div
      ref={rootRef}
      className={`trade-chart flex flex-col overflow-hidden ${
        full
          ? "fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-black p-5 text-white max-lg:p-3"
          : "relative h-[420px] w-full pt-1.5 sm:h-[561px] lg:pr-[27px] lg:pb-[10px] lg:pl-[10px] xl:h-full"
      }`}
    >
      <div ref={barRef} className="relative z-10 flex h-7 shrink-0 items-center justify-between gap-2">
        <div ref={rangesRef} className="no-scrollbar flex min-w-0 items-center gap-0.5 max-lg:overflow-x-auto">
          {RANGE_IDS.filter((id) => !collapsed.includes(id)).map((id) => (
            <span key={id} data-range={id} className="flex shrink-0">
              <Tool active={range.id === id} onClick={() => setRange({ id })}>
                <RangeLabel id={id} />
              </Tool>
            </span>
          ))}
          <RangeMenu
            range={range}
            ids={RANGE_ORDER.filter((id) => MORE_RANGE_IDS.includes(id) || collapsed.includes(id))}
            onPick={(id) => setRange({ id })}
          />
          <Tool active={range.id === "All"} onClick={() => setRange({ id: "All" })}>
            <RangeLabel id="All" />
          </Tool>
          <Divider />
          <DatePicker range={range} onPick={setRange} />
        </div>
        <div ref={toolsRef} className="flex shrink-0 items-center gap-0.5">
          <span className="hidden items-center gap-0.5 lg:flex">
            <Tool
              active={preview && !order.isLong}
              title="Preview this order as a short"
              onClick={() => pickSide(false)}
              soon={!ORDER_PREVIEW}
            >
              <ToolIcon name="chart-line-down-16" />
              <span className={TRIM}>Short</span>
            </Tool>
            <Tool
              active={preview && order.isLong}
              title="Preview this order as a long"
              onClick={() => pickSide(true)}
              soon={!ORDER_PREVIEW}
            >
              <ToolIcon name="chart-line-up-16" />
              <span className={TRIM}>Long</span>
            </Tool>
            <Divider />
          </span>
          <Tool active={full} title={full ? "Leave full screen" : "Full screen"} onClick={toggleFull}>
            <ToolIcon name="corners-out-16" />
          </Tool>
        </div>
      </div>

      <div className="relative mt-[18px] min-h-0 flex-1 max-lg:mt-2.5">
        <canvas
          ref={canvasRef}
          tabIndex={0}
          role="img"
          aria-label={`${market.pair} price chart${last != null ? `, now ${last.toFixed(digits)}` : ""}. Arrow keys move, plus and minus zoom.`}
          className="absolute inset-0 block size-full touch-pan-y select-none outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/35"
        />
        {hint ? (
          <div
            key={stage}
            role="status"
            className="pointer-events-none absolute top-2 left-1/2 z-10 flex h-7 -translate-x-1/2 animate-[chart-hint-in_0.25s_cubic-bezier(0.23,1,0.32,1)] items-center bg-black/[0.82] px-2.5 text-[12px] tracking-[-0.24px] whitespace-nowrap text-white uppercase shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)] backdrop-blur-[20px] motion-reduce:animate-none"
          >
            <span className={TRIM}>{hint}</span>
          </div>
        ) : null}
        {hover ? (
          <div className="pointer-events-none absolute top-0 left-0 flex gap-2.5 bg-black/60 px-1.5 py-1 text-[10px] tracking-[-0.2px] text-white tabular-nums">
            {(["o", "h", "l", "c"] as const).map((k) => (
              <span key={k}>
                <span className="text-white/50 uppercase">{k}</span> {hover[k].toFixed(digits)}
              </span>
            ))}
            <span className={hover.c >= hover.o ? "text-[#10edbf]" : "text-[#f63d6d]"}>
              {hover.c >= hover.o ? "+" : ""}
              {(((hover.c - hover.o) / hover.o) * 100).toFixed(2)}%
            </span>
          </div>
        ) : null}
        {message ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-[12px] text-white/50">
            <span>{message}</span>
            {feed.status === "error" && coin ? (
              <button type="button" onClick={feed.retry} className="bg-white/10 px-3 py-1.5 text-white hover:bg-white/15">
                Try again
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {full ? null : (
        <span
          aria-hidden
          className={`pointer-events-none absolute top-[27px] right-[7px] bottom-[27px] hidden w-px bg-[linear-gradient(rgba(255,255,255,0.08),rgba(255,255,255,0.2))] transition-opacity duration-300 ease-out xl:block ${
            divider ? "opacity-100" : "opacity-0"
          }`}
        />
      )}
    </div>
  );
}

/** Figma toolbar button: 28px tall, 6px padding, 14px text; the chosen one gets a 10% fill and a 2px line. */
function Tool({
  active,
  title,
  onClick,
  children,
  expanded,
  soon = false,
}: {
  active: boolean;
  title?: string;
  onClick: () => void;
  children: ReactNode;
  expanded?: boolean;
  /** Not built yet: dimmed, does nothing, and drops a "Coming soon" label on hover or focus. */
  soon?: boolean;
}) {
  if (soon) {
    return (
      <button
        type="button"
        aria-disabled
        className="group relative flex h-7 shrink-0 cursor-default items-center justify-center px-[7px] text-[14px] tracking-[-0.28px] text-white uppercase outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/35"
      >
        <span className="flex items-center gap-2.5 opacity-50">{children}</span>
        <span className="pointer-events-none absolute top-[calc(100%+6px)] left-1/2 z-20 flex h-7 -translate-x-1/2 -translate-y-1 items-center bg-black/[0.82] px-2.5 text-[12px] tracking-[-0.24px] whitespace-nowrap opacity-0 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)] backdrop-blur-[20px] transition-[opacity,translate] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-y-0 group-hover:opacity-100 group-focus-visible:translate-y-0 group-focus-visible:opacity-100 motion-reduce:transition-none">
          <span className={TRIM}>Coming soon</span>
        </span>
      </button>
    );
  }
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      aria-pressed={expanded === undefined ? active : undefined}
      aria-expanded={expanded}
      onClick={onClick}
      className={`relative flex h-7 shrink-0 items-center justify-center gap-2.5 px-[7px] text-[14px] tracking-[-0.28px] text-white uppercase outline-none transition-colors duration-150 focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/35 motion-reduce:transition-none ${
        active ? "bg-white/10" : "hover:bg-white/5"
      }`}
    >
      {children}
      {active ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 animate-[trade-tab-in_0.3s_ease] bg-white motion-reduce:animate-none"
        />
      ) : null}
    </button>
  );
}

function ToolIcon({ name }: { name: string }) {
  return <img src={`/icons/${name}.svg`} alt="" aria-hidden width={16} height={16} className="shrink-0" />;
}

function Divider() {
  return <span aria-hidden className="mx-px h-[23.5px] w-px shrink-0 bg-white/10" />;
}

/** Minutes stay lower-case ("10m"), so they don't read as months ("1M"). */
function RangeLabel({ id }: { id: RangeId }) {
  return <span className={`${TRIM} ${id.endsWith("m") ? "normal-case" : ""}`}>{id}</span>;
}

/**
 * The last range before All, with a caret: opens the rarely used ranges.
 * Shows the one picked from it, or 5Y.
 */
function RangeMenu({
  range,
  ids,
  onPick,
}: {
  range: ChartRange;
  /** The rare ranges, plus any that didn't fit on the toolbar. */
  ids: readonly RangeId[];
  onPick: (id: RangeId) => void;
}) {
  const [open, setOpen] = useState(false);
  const [spot, setSpot] = useState({ left: 0, top: 34 });
  const buttonRef = useRef<HTMLSpanElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const picked = ids.find((id) => id === range.id);
  const label = picked ?? "5Y";

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!listRef.current?.contains(t) && !buttonRef.current?.contains(t)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  const toggle = () => {
    // Placed against the bar, not the button: the ranges scroll on phones and would clip it.
    const bar = buttonRef.current?.parentElement?.parentElement?.getBoundingClientRect();
    const b = buttonRef.current?.getBoundingClientRect();
    if (bar && b) setSpot({ left: Math.max(0, Math.min(b.left - bar.left, bar.width - 96)), top: 34 });
    setOpen((v) => !v);
  };

  return (
    <>
      <span ref={buttonRef} className="flex shrink-0">
        <Tool active={open || picked != null} expanded={open} title="More ranges" onClick={toggle}>
          <span className="flex items-center gap-1">
            <RangeLabel id={label} />
            <img
              src="/icons/caret-down-16.svg"
              alt=""
              aria-hidden
              width={16}
              height={16}
              className={`-mr-1 shrink-0 opacity-70 transition-transform duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
                open ? "rotate-180" : ""
              }`}
            />
          </span>
        </Tool>
      </span>
      {open ? (
        <ul
          ref={listRef}
          role="listbox"
          aria-label="More ranges"
          className="absolute z-30 flex w-24 origin-top animate-[chart-hint-in_0.18s_cubic-bezier(0.23,1,0.32,1)] flex-col bg-black/[0.82] p-1 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)] backdrop-blur-[20px] motion-reduce:animate-none"
          style={spot}
        >
          {ids.map((id) => (
            <li key={id} role="option" aria-selected={range.id === id}>
              <button
                type="button"
                onClick={() => {
                  onPick(id);
                  setOpen(false);
                }}
                className={`flex h-7 w-full items-center px-2.5 text-[14px] tracking-[-0.28px] text-white uppercase transition-[background-color,opacity] duration-150 hover:bg-white/5 ${
                  range.id === id ? "bg-white/10" : "opacity-70 hover:opacity-100"
                }`}
              >
                <RangeLabel id={id} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

const dayText = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** The calendar button: shows any two dates. */
function DatePicker({ range, onPick }: { range: ChartRange; onPick: (range: ChartRange) => void }) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [spot, setSpot] = useState({ left: 0, top: 0 });
  const buttonRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!panelRef.current?.contains(t) && !buttonRef.current?.contains(t)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", key);
    };
  }, [open]);

  const show = () => {
    const now = Date.now();
    setFrom(dayText(range.id === "custom" ? range.from : now - 30 * DAY));
    setTo(dayText(range.id === "custom" ? range.to - 1 : now));
    // Placed against the bar, not the button: the ranges scroll on phones and would clip it.
    const bar = buttonRef.current?.parentElement?.parentElement?.getBoundingClientRect();
    const b = buttonRef.current?.getBoundingClientRect();
    if (bar && b) setSpot({ left: Math.max(0, Math.min(b.left - bar.left, bar.width - 236)), top: 34 });
    setOpen((v) => !v);
  };
  const start = new Date(`${from}T00:00:00`).getTime();
  const end = new Date(`${to}T00:00:00`).getTime() + DAY;
  const ok = Number.isFinite(start) && Number.isFinite(end) && start < end && start < Date.now();
  const field =
    "h-8 w-full bg-white/5 px-2.5 text-[12px] text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.075)] outline-none [color-scheme:dark] focus:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.175)]";

  return (
    <>
      <span ref={buttonRef} className="flex shrink-0">
        <Tool active={open || range.id === "custom"} expanded={open} title="Pick dates" onClick={show}>
          <ToolIcon name="calendar-dots-16" />
        </Tool>
      </span>
      {open ? (
        <form
          ref={panelRef}
          className="absolute z-30 flex w-[236px] flex-col gap-2.5 bg-black/90 p-2.5 text-[11px] tracking-[-0.22px] text-white/50 uppercase shadow-[inset_0_0_0_1px_rgba(255,255,255,0.1)] backdrop-blur-[20px]"
          style={spot}
          onSubmit={(e) => {
            e.preventDefault();
            if (!ok) return;
            onPick({ id: "custom", from: start, to: Math.min(end, Date.now()) });
            setOpen(false);
          }}
        >
          <label className="flex flex-col gap-1.5">
            From
            <input type="date" className={field} value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1.5">
            To
            <input
              type="date"
              className={field}
              value={to}
              min={from}
              max={dayText(Date.now())}
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          <button
            type="submit"
            disabled={!ok}
            className="h-7 bg-white font-display text-[11px] font-semibold tracking-[0.88px] text-black uppercase disabled:opacity-45"
          >
            Show
          </button>
        </form>
      ) : null}
    </>
  );
}
