import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { markets } from "../../lib/config";
import type { MarketKey } from "../../hooks/useTradeDesk";
import { useLiveMark } from "../../hooks/use-live-mark";
import { useRhQuote } from "../../hooks/useRhQuote";
import { useCandles } from "../../hooks/useCandles";
import { INTERVAL_MS, RANGE_IDS, resolveRange, type Bar, type ChartRange } from "../../lib/chart/candles";
import { ChartEngine, type Plan } from "../../lib/chart/engine";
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
};

const TRIM = "[text-box:trim-both_cap_alphabetic]";
const DAY = 86_400_000;
/**
 * The Short / Long order preview, switched off for now: both buttons only show
 * "Coming soon". Everything behind it (pickSide, plan, the engine's boxes) is
 * kept; set to true to bring it back.
 */
const ORDER_PREVIEW: boolean = false;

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
  const [preview, setPreview] = useState(false);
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
  const plan = useMemo<Plan | null>(() => {
    const px = order.entry ?? mark;
    if (!preview || !px) return null;
    const dir = order.isLong ? 1 : -1;
    const notional = order.marginUsd * order.leverage;
    const result = (target: number | null) =>
      target != null && notional > 0 ? (dir * (target - px) * notional) / px : null;
    return {
      isLong: order.isLong,
      entry: order.entry,
      tp: order.tp,
      sl: order.sl,
      // The same estimate as the order form's Est. liquidation.
      liq: px * (1 - (dir * 0.9) / order.leverage),
      tpUsd: result(order.tp),
      slUsd: result(order.sl),
      liqUsd: order.marginUsd > 0 ? -order.marginUsd : null,
    };
  }, [preview, mark, order.isLong, order.entry, order.tp, order.sl, order.marginUsd, order.leverage]);
  useEffect(() => engine.current?.setPlan(plan), [plan]);

  const pickSide = (long: boolean) => {
    if (preview && order.isLong === long) {
      setPreview(false);
      return;
    }
    setPreview(true);
    order.onSide(long);
  };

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
  const digits = Math.max(2, market.priceDecimals);

  return (
    <div
      ref={rootRef}
      className={`trade-chart flex flex-col overflow-hidden ${
        full
          ? "fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none border-0 bg-black p-5 text-white max-lg:p-3"
          : "relative h-[420px] w-full pt-1.5 sm:h-[561px] lg:pr-[27px] lg:pb-[10px] lg:pl-[10px] xl:h-full"
      }`}
    >
      <div className="relative z-10 flex h-7 shrink-0 items-center justify-between gap-2">
        <div className="no-scrollbar flex min-w-0 items-center gap-0.5 max-lg:overflow-x-auto">
          {RANGE_IDS.map((id) => (
            <Tool key={id} active={range.id === id} onClick={() => setRange({ id })}>
              <span className={TRIM}>{id}</span>
            </Tool>
          ))}
          <Divider />
          <DatePicker range={range} onPick={setRange} />
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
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
