import type { Bar } from "./candles";

/**
 * The Winx price chart, drawn on a canvas with no chart library
 * (Figma "Chart", 1684:161168). It owns the view (time and price window), the
 * pointer, wheel and touch gestures, and the drawing; React only feeds it.
 */

const UP = "#10edbf";
const DOWN = "#f63d6d";
/** Figma: 0.5px grid lines in #818ba6 at 20%, labels #eee at 10px. */
const GRID = "rgba(129,139,166,0.2)";
const LABEL = "#eeeeee";
/** Figma: 37px time axis; the price axis is 57px or as wide as its labels. */
const AXIS_H = 37;
const AXIS_W = 57;
const PILL_H = 19;
/** Labels fade out over the last stretch before each axis's end, as in Figma. */
const FADE_X = 54;
const FADE_Y = 46;
const MIN_BARS = 8;
const MAX_BARS = 1000;
/** Free space right of the newest candle, as a share of the range. */
const AHEAD = 0.16;

/** A price pill on the axis, with an optional tag left of it. Drawn after they are spread apart. */
type Label = {
  y: number;
  pill: [text: string, fill: string, ink: string];
  tag?: [text: string, amount: number | null, color: string, ink: string, moneyColor: string];
};
/** Least distance between two labels' middles. */
const LABEL_GAP = PILL_H + 2;

export type Plan = {
  isLong: boolean;
  /** Null follows the newest price (a market order). */
  entry: number | null;
  tp: number | null;
  sl: number | null;
  liq: number | null;
  /** Dollar results shown in the tags; null hides the amount. */
  tpUsd: number | null;
  slUsd: number | null;
  liqUsd: number | null;
};

/** An open position in this market: its PnL shows once the trade is made. */
export type Held = { entry: number; pnlUsd: number };

type Window = { min: number; max: number };
type View = { from: number; to: number };
type Point = { x: number; y: number };

export type EngineEvents = {
  onHover: (bar: Bar | null) => void;
  /** The view reached past the oldest candle. */
  onNeedOlder: () => void;
  /** A click on the chart while picking a price (setPicking). */
  onPick?: (price: number) => void;
  /** A level line held and moved (setDraggable): the take profit, or the stop / liquidation. */
  onDragLevel?: (level: DragLevel, price: number) => void;
};

export type DragLevel = "tp" | "stop";
/** How close to a level line the pointer has to be to hold it. */
const GRAB = 6;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
type TimeStep = { unit: "minute" | "day" | "month" | "year"; n: number; ms: number };
const TIME_STEPS: TimeStep[] = [
  ...[1, 5, 15, 30, 60, 180, 360, 720].map((n) => ({ unit: "minute" as const, n, ms: n * 60_000 })),
  ...[1, 2, 7].map((n) => ({ unit: "day" as const, n, ms: n * DAY })),
  ...[1, 3, 6].map((n) => ({ unit: "month" as const, n, ms: n * 30 * DAY })),
  ...[1, 2, 5].map((n) => ({ unit: "year" as const, n, ms: n * 365 * DAY })),
];

const pad2 = (n: number) => String(n).padStart(2, "0");
const month = (d: Date) => d.toLocaleDateString("en-US", { month: "short" });

/** Round moments in local time across the view, with their labels. */
function timeTicks(from: number, to: number, step: TimeStep): { t: number; label: string; bold: boolean }[] {
  const out: { t: number; label: string; bold: boolean }[] = [];
  const d = new Date(from);
  d.setHours(0, 0, 0, 0);
  if (step.unit === "month" || step.unit === "year") d.setDate(1);
  if (step.unit === "year") d.setMonth(0);
  for (let guard = 0; d.getTime() <= to && guard < 4000; guard += 1) {
    const t = d.getTime();
    const midnight = d.getHours() === 0 && d.getMinutes() === 0;
    const first = d.getDate() === 1;
    const keep =
      step.unit === "minute" ||
      (step.unit === "day" && (d.getDate() - 1) % step.n === 0 && (step.n < 7 || d.getDate() < 29)) ||
      (step.unit === "month" && d.getMonth() % step.n === 0) ||
      (step.unit === "year" && d.getFullYear() % step.n === 0);
    if (keep && t >= from) {
      if (!midnight) out.push({ t, label: `${pad2(d.getHours())}:${pad2(d.getMinutes())}`, bold: false });
      else if (first && d.getMonth() === 0) out.push({ t, label: String(d.getFullYear()), bold: true });
      else if (first) out.push({ t, label: month(d), bold: true });
      else out.push({ t, label: String(d.getDate()), bold: step.unit === "minute" });
    }
    if (step.unit === "minute") d.setMinutes(d.getMinutes() + step.n);
    else if (step.unit === "day") d.setDate(d.getDate() + 1);
    else if (step.unit === "month") d.setMonth(d.getMonth() + 1);
    else d.setFullYear(d.getFullYear() + 1);
    // A clock change can land on the same moment again; never stand still.
    if (d.getTime() <= t) d.setTime(t + Math.max(60_000, step.ms));
  }
  return out;
}

/** 1, 2, 2.5 or 5 times a power of ten, at least `raw`. */
function niceStep(raw: number): number {
  const mag = 10 ** Math.floor(Math.log10(raw));
  const k = raw / mag;
  return (k <= 1 ? 1 : k <= 2 ? 2 : k <= 2.5 ? 2.5 : k <= 5 ? 5 : 10) * mag;
}

const usd = (n: number) => `${n < 0 ? "-" : "+"}$${Math.abs(n).toFixed(2)}`;

export class ChartEngine {
  private ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private bars: Bar[] = [];
  private step = HOUR;
  private view: View = { from: 0, to: 1 };
  private targetView: View | null = null;
  /** The price window being drawn; eases towards the fitted one. */
  private price: Window | null = null;
  /** Set once the price axis is dragged; double-click clears it. */
  private manual: Window | null = null;
  /** The newest candle's close as drawn, easing to the real one. */
  private shownClose: number | null = null;
  private appear = 1;
  private cursor: Point | null = null;
  private plan: Plan | null = null;
  private held: Held | null = null;
  private picking = false;
  private draggable = false;
  private decimals = 2;
  private axisW = AXIS_W;
  private font = "sans-serif";
  private raf = 0;
  private lastFrame = 0;
  private calm: MediaQueryList;
  private pointers = new Map<number, Point>();
  private drag: { mode: "pan" | "price" | "time" | DragLevel; x: number; y: number; view: View; price: Window; moved: boolean } | null = null;
  private pinch: { dist: number; mid: number; view: View } | null = null;
  private observer: ResizeObserver;
  private dead = false;

  constructor(
    private canvas: HTMLCanvasElement,
    private events: EngineEvents,
  ) {
    this.ctx = canvas.getContext("2d")!;
    this.calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    // Also reports once at the start, after the browser's own layout.
    // Measuring here instead would hold up the page's first draw.
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas);
    canvas.addEventListener("pointerdown", this.onDown);
    canvas.addEventListener("pointermove", this.onMove);
    canvas.addEventListener("pointerup", this.onUp);
    canvas.addEventListener("pointercancel", this.onUp);
    canvas.addEventListener("pointerleave", this.onLeave);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("dblclick", this.onReset);
    canvas.addEventListener("keydown", this.onKey);
  }

  destroy() {
    this.dead = true;
    cancelAnimationFrame(this.raf);
    this.observer.disconnect();
    const c = this.canvas;
    c.removeEventListener("pointerdown", this.onDown);
    c.removeEventListener("pointermove", this.onMove);
    c.removeEventListener("pointerup", this.onUp);
    c.removeEventListener("pointercancel", this.onUp);
    c.removeEventListener("pointerleave", this.onLeave);
    c.removeEventListener("wheel", this.onWheel);
    c.removeEventListener("dblclick", this.onReset);
    c.removeEventListener("keydown", this.onKey);
  }

  /** A new market or range: replaces everything and fades the candles in. */
  load(bars: Bar[], step: number, from: number, to: number, decimals: number) {
    this.bars = bars;
    this.step = step;
    this.decimals = decimals;
    const now = Date.now();
    const ahead = to >= now - step ? (to - from) * AHEAD : 0;
    this.view = { from, to: to + ahead };
    this.targetView = null;
    this.manual = null;
    this.price = null;
    this.shownClose = bars.at(-1)?.c ?? null;
    this.appear = this.calm.matches ? 1 : 0;
    this.kick();
  }

  clear() {
    this.bars = [];
    this.price = null;
    this.kick();
  }

  /** Newer or older candles for the same market and range. */
  update(bars: Bar[]) {
    const before = this.bars.at(-1);
    const after = bars.at(-1);
    this.bars = bars;
    if (before && after && after.t > before.t) {
      this.shownClose = after.o;
      // Following the market: slide along with each new candle.
      if (before.t <= this.view.to && before.t >= this.view.from && !this.drag) {
        const by = after.t - before.t;
        const v = this.targetView ?? this.view;
        this.targetView = { from: v.from + by, to: v.to + by };
      }
    }
    this.kick();
  }

  setPlan(plan: Plan | null) {
    this.plan = plan;
    this.kick();
  }

  setHeld(held: Held | null) {
    this.held = held;
    this.kick();
  }

  /** Clicks pick a price (onPick) instead of only showing the crosshair. */
  setPicking(on: boolean) {
    this.picking = on;
  }

  /** The take profit and stop / liquidation lines can be held and moved. */
  setDraggable(on: boolean) {
    this.draggable = on;
  }

  /** The level line under the pointer, if one can be held there. */
  private levelAt(p: Point): DragLevel | null {
    const plan = this.plan;
    if (!this.draggable || !plan || !this.price || p.x > this.plotW || p.y > this.plotH) return null;
    const near = (price: number | null) => price != null && Math.abs(this.yOf(price) - p.y) <= GRAB;
    if (near(plan.tp)) return "tp";
    if (near(plan.sl ?? plan.liq)) return "stop";
    return null;
  }

  // ---- geometry ----

  private get plotW() {
    return Math.max(1, this.w - this.axisW);
  }
  private get plotH() {
    return Math.max(1, this.h - AXIS_H);
  }
  private xOf(t: number) {
    return ((t - this.view.from) / (this.view.to - this.view.from)) * this.plotW;
  }
  private tAt(x: number, v = this.view) {
    return v.from + (x / this.plotW) * (v.to - v.from);
  }
  private yOf(p: number) {
    const w = this.price!;
    return ((w.max - p) / (w.max - w.min)) * this.plotH;
  }
  private priceAt(y: number) {
    const w = this.price!;
    return w.max - (y / this.plotH) * (w.max - w.min);
  }

  private resize() {
    if (this.canvas.clientWidth < 1 || this.canvas.clientHeight < 1) return;
    if (!this.w) this.loadFont();
    const dpr = window.devicePixelRatio || 1;
    this.w = this.canvas.clientWidth;
    this.h = this.canvas.clientHeight;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Resizing wipes the canvas, so draw at once instead of next frame.
    this.draw(0);
    this.kick();
  }

  /** Canvas text doesn't redraw by itself when Satoshi arrives. */
  private loadFont() {
    this.font = getComputedStyle(this.canvas).fontFamily || this.font;
    void Promise.all([
      document.fonts?.load(`400 10px ${this.font}`),
      document.fonts?.load(`700 10px ${this.font}`),
    ]).then(() => this.kick(), () => {});
  }

  /** Index of the first candle at or after `t`. */
  private indexAt(t: number) {
    let lo = 0;
    let hi = this.bars.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.bars[mid].t < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private fit(): Window | null {
    const a = this.indexAt(this.view.from - this.step);
    const b = this.indexAt(this.view.to + this.step);
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = a; i < b; i += 1) {
      lo = Math.min(lo, this.bars[i].l);
      hi = Math.max(hi, this.bars[i].h);
    }
    if (hi < lo) return null;
    const span = hi - lo || hi * 0.002 || 1;
    // The previewed order's levels join the view when they are close by.
    // Far ones (a 2x liquidation) would flatten the candles; those pin to the edge.
    for (const p of [this.plan?.entry, this.plan?.tp, this.plan?.sl, this.plan?.liq]) {
      if (p == null) continue;
      if (p < lo && lo - p < span) lo = p;
      if (p > hi && p - hi < span) hi = p;
    }
    const room = (hi - lo || span) * 0.08;
    return { min: lo - room, max: hi + room };
  }

  private setView(from: number, to: number) {
    const span = Math.min(MAX_BARS * this.step, Math.max(MIN_BARS * this.step, to - from));
    const mid = (from + to) / 2;
    let a = mid - span / 2;
    const first = this.bars[0]?.t;
    const last = this.bars.at(-1)?.t;
    // Keep at least a few candles on screen.
    if (first != null && last != null) {
      a = Math.min(a, last - span * 0.1);
      a = Math.max(a, first - span * 0.9);
      if (a < first) this.events.onNeedOlder();
    }
    this.view = { from: a, to: a + span };
    this.targetView = null;
    this.kick();
  }

  private zoom(factor: number, x: number) {
    const v = this.view;
    const span = Math.min(MAX_BARS * this.step, Math.max(MIN_BARS * this.step, (v.to - v.from) * factor));
    const anchor = this.tAt(x);
    const from = anchor - (x / this.plotW) * span;
    this.setView(from, from + span);
  }

  // ---- input ----

  private at(e: { clientX: number; clientY: number }): Point {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onDown = (e: PointerEvent) => {
    if (e.button !== 0 || !this.price) return;
    const p = this.at(e);
    this.canvas.setPointerCapture(e.pointerId);
    this.pointers.set(e.pointerId, p);
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.drag = null;
      this.setCursor(null);
      this.pinch = { dist: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)), mid: (a.x + b.x) / 2, view: { ...this.view } };
      return;
    }
    const mode = this.levelAt(p) ?? (p.x > this.plotW ? "price" : p.y > this.plotH ? "time" : "pan");
    this.drag = { mode, x: p.x, y: p.y, view: { ...this.view }, price: { ...this.price }, moved: false };
  };

  private onMove = (e: PointerEvent) => {
    const p = this.at(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);
    if (this.pinch && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()];
      const { dist, mid, view } = this.pinch;
      const span = (view.to - view.from) * (dist / Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)));
      const from = this.tAt(mid, view) - ((a.x + b.x) / 2 / this.plotW) * span;
      this.setView(from, from + span);
      return;
    }
    const d = this.drag;
    if (!d) {
      if (e.pointerType !== "touch") this.setCursor(p);
      return;
    }
    const dx = p.x - d.x;
    const dy = p.y - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    d.moved = true;
    if (d.mode === "tp" || d.mode === "stop") {
      const y = Math.max(0, Math.min(this.plotH, p.y));
      this.events.onDragLevel?.(d.mode, this.priceAt(y));
      this.setCursor(e.pointerType === "touch" ? null : p);
      return;
    }
    if (d.mode === "pan") {
      const shift = (dx / this.plotW) * (d.view.to - d.view.from);
      this.setView(d.view.from - shift, d.view.to - shift);
      if (this.manual) {
        const by = (dy / this.plotH) * (d.price.max - d.price.min);
        this.manual = { min: d.price.min + by, max: d.price.max + by };
        this.price = { ...this.manual };
      }
      this.setCursor(e.pointerType === "touch" ? null : p);
    } else if (d.mode === "price") {
      const mid = (d.price.max + d.price.min) / 2;
      const half = ((d.price.max - d.price.min) / 2) * Math.exp(dy / 160);
      this.manual = { min: mid - half, max: mid + half };
      this.price = { ...this.manual };
      this.kick();
    } else {
      const span = (d.view.to - d.view.from) * Math.exp(-dx / 220);
      this.setView(d.view.to - span, d.view.to);
    }
  };

  private onUp = (e: PointerEvent) => {
    const tapped = this.drag && !this.drag.moved;
    const panTap = tapped && this.drag?.mode === "pan";
    this.pointers.delete(e.pointerId);
    if (e.type === "pointerup" && panTap && this.picking && this.price) {
      const p = this.at(e);
      if (p.x <= this.plotW && p.y <= this.plotH) {
        this.drag = null;
        this.events.onPick?.(this.priceAt(p.y));
        return;
      }
    }
    if (this.pointers.size < 2) this.pinch = null;
    this.drag = null;
    // Phones: a tap shows the crosshair there, a second tap hides it.
    if (e.type === "pointerup" && e.pointerType === "touch" && tapped) {
      this.setCursor(this.cursor ? null : this.at(e));
    }
  };

  private onLeave = (e: PointerEvent) => {
    if (e.pointerType !== "touch") this.setCursor(null);
  };

  private onWheel = (e: WheelEvent) => {
    if (!this.price) return;
    e.preventDefault();
    const k = e.deltaMode === 1 ? 16 : 1;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const by = (((e.deltaX || e.deltaY) * k) / this.plotW) * (this.view.to - this.view.from);
      this.setView(this.view.from + by, this.view.to + by);
      return;
    }
    const d = Math.max(-120, Math.min(120, e.deltaY * k));
    this.zoom(Math.exp(d * 0.0018), Math.min(this.at(e).x, this.plotW));
  };

  /** Double-click: back to the automatic price scale. */
  private onReset = () => {
    this.manual = null;
    this.kick();
  };

  private onKey = (e: KeyboardEvent) => {
    const span = this.view.to - this.view.from;
    if (e.key === "ArrowLeft") this.setView(this.view.from - span * 0.1, this.view.to - span * 0.1);
    else if (e.key === "ArrowRight") this.setView(this.view.from + span * 0.1, this.view.to + span * 0.1);
    else if (e.key === "+" || e.key === "=") this.zoom(0.8, this.plotW / 2);
    else if (e.key === "-") this.zoom(1.25, this.plotW / 2);
    else if (e.key === "0") this.onReset();
    else return;
    e.preventDefault();
  };

  private setCursor(p: Point | null) {
    this.cursor = p;
    const over = p && p.x <= this.plotW && p.y <= this.plotH;
    const held = this.drag?.mode === "tp" || this.drag?.mode === "stop";
    this.canvas.style.cursor = !p
      ? ""
      : held || this.levelAt(p)
        ? "row-resize"
        : p.x > this.plotW
          ? "ns-resize"
          : p.y > this.plotH
            ? "ew-resize"
            : "crosshair";
    this.events.onHover(over ? this.nearest(p.x) : null);
    this.kick();
  }

  private nearest(x: number): Bar | null {
    if (!this.bars.length) return null;
    const i = this.indexAt(this.tAt(x) - this.step / 2);
    return this.bars[Math.min(i, this.bars.length - 1)] ?? null;
  }

  // ---- drawing ----

  private kick() {
    if (this.raf || this.dead) return;
    this.lastFrame = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (now: number) => {
    this.raf = 0;
    const dt = Math.min(64, Math.max(0, now - this.lastFrame));
    this.lastFrame = now;
    if (this.draw(dt)) this.raf = requestAnimationFrame(this.frame);
  };

  /** Moves every easing value on by `dt` ms. True while something still moves. */
  private advance(dt: number): boolean {
    let busy = false;
    const instant = this.calm.matches;
    const ease = (now: number, goal: number, tau: number, eps: number) => {
      if (instant || Math.abs(goal - now) <= eps) return goal;
      busy = true;
      return now + (goal - now) * (1 - Math.exp(-dt / tau));
    };
    if (this.appear < 1) {
      this.appear = instant ? 1 : Math.min(1, this.appear + dt / 380);
      busy = true;
    }
    if (this.targetView) {
      const eps = this.step / 200;
      const { from, to } = this.targetView;
      this.view = { from: ease(this.view.from, from, 90, eps), to: ease(this.view.to, to, 90, eps) };
      if (this.view.from === from && this.view.to === to) this.targetView = null;
    }
    // Holding a level: the scale stays put, so the line stays under the pointer.
    const holding = this.drag?.mode === "tp" || this.drag?.mode === "stop";
    const goal = this.manual ?? (holding && this.price ? this.price : this.fit());
    if (goal) {
      const eps = (goal.max - goal.min) / 4000;
      this.price = this.price
        ? { min: ease(this.price.min, goal.min, 70, eps), max: ease(this.price.max, goal.max, 70, eps) }
        : goal;
    }
    const last = this.bars.at(-1);
    if (last) this.shownClose = ease(this.shownClose ?? last.c, last.c, 80, Math.abs(last.c) * 1e-7);
    return busy;
  }

  private draw(dt: number): boolean {
    const { ctx } = this;
    if (!this.w) return false;
    const busy = this.advance(dt);
    ctx.clearRect(0, 0, this.w, this.h);
    if (!this.bars.length || !this.price) return busy;

    // Price ticks about 39px apart, as in Figma.
    const span = this.price.max - this.price.min;
    const step = niceStep((span / this.plotH) * 34);
    const digits = Math.min(8, Math.max(this.decimals, 2, -Math.floor(Math.log10(step) + 1e-9)));
    ctx.font = `400 10px ${this.font}`;
    ctx.letterSpacing = "0px";
    this.axisW = Math.max(AXIS_W, Math.ceil(ctx.measureText(this.price.max.toFixed(digits)).width) + 16);
    const { plotW, plotH } = this;

    const perPx = (this.view.to - this.view.from) / plotW;
    const timeStep = TIME_STEPS.find((s) => s.ms / perPx >= 62) ?? TIME_STEPS[TIME_STEPS.length - 1];
    const ticks = timeTicks(this.view.from, this.view.to, timeStep);

    // Grid
    ctx.fillStyle = GRID;
    for (const tick of ticks) ctx.fillRect(this.xOf(tick.t) - 0.25, 0, 0.5, plotH);
    const prices: number[] = [];
    for (let p = Math.ceil(this.price.min / step) * step; p <= this.price.max; p += step) prices.push(p);
    for (const p of prices) ctx.fillRect(0, this.yOf(p) - 0.25, plotW - 8, 0.5);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, plotW, plotH);
    ctx.clip();
    this.drawPlanBoxes();
    this.drawHeldBand();
    this.drawCandles();
    ctx.restore();

    // Axis labels
    ctx.textBaseline = "middle";
    ctx.fillStyle = LABEL;
    ctx.textAlign = "right";
    for (const p of prices) {
      const y = this.yOf(p);
      if (y < 6) continue;
      ctx.globalAlpha = Math.min(1, Math.max(0, (plotH - y) / FADE_Y));
      ctx.fillText(p.toFixed(digits), this.w - 8, y);
    }
    ctx.textAlign = "center";
    for (const tick of ticks) {
      const x = this.xOf(tick.t);
      if (x < 8) continue;
      ctx.globalAlpha = Math.min(1, Math.max(0, (plotW - x) / FADE_X));
      ctx.font = `${tick.bold ? 700 : 400} 10px ${this.font}`;
      ctx.fillText(tick.label, x, plotH + AXIS_H / 2);
    }
    ctx.globalAlpha = 1;
    ctx.font = `400 10px ${this.font}`;

    const labels: Label[] = [];
    this.drawPlanLines(digits, labels);
    // Current price: a dashed line and a white pill.
    const close = this.shownClose!;
    const y = this.yOf(close);
    if (y >= 0 && y <= plotH) {
      this.dashed(y, "rgba(255,255,255,0.5)");
      const pnl = this.held?.pnlUsd;
      labels.push({
        y,
        pill: [close.toFixed(digits), "#ffffff", "#000000"],
        tag: pnl != null ? ["PnL", pnl, "#ffffff", "#212121", "#ffffff"] : undefined,
      });
    }
    this.drawLabels(labels);
    this.drawCrosshair(digits);
    return busy;
  }

  private drawCandles() {
    const { ctx } = this;
    const gap = (this.step / (this.view.to - this.view.from)) * this.plotW;
    // Figma: 5px bodies every 7px, 1px wicks; zoomed in, the bodies keep that share of the gap.
    const body = Math.max(1, Math.min(60, gap * (5 / 7)));
    const a = this.indexAt(this.view.from - this.step);
    const b = this.indexAt(this.view.to + this.step);
    // Candles rise out of their middle, left to right, when a range opens.
    const count = Math.max(1, b - a);
    for (let i = a; i < b; i += 1) {
      const bar = this.bars[i];
      const last = i === this.bars.length - 1;
      const c = last ? this.shownClose! : bar.c;
      const h = Math.max(bar.h, c);
      const l = Math.min(bar.l, c);
      const t = Math.min(1, Math.max(0, (this.appear * 1.6 - ((i - a) / count) * 0.6)));
      const grow = 1 - (1 - t) ** 3;
      if (grow <= 0) continue;
      const mid = this.yOf((bar.o + c) / 2);
      const y = (p: number) => mid + (this.yOf(p) - mid) * grow;
      const x = this.xOf(bar.t);
      ctx.globalAlpha = grow;
      ctx.fillStyle = c >= bar.o ? UP : DOWN;
      const top = y(h);
      ctx.fillRect(x - 0.5, top, 1, Math.max(1, y(l) - top));
      const open = y(Math.max(bar.o, c));
      ctx.fillRect(x - body / 2, open, body, Math.max(1, y(Math.min(bar.o, c)) - open));
    }
    ctx.globalAlpha = 1;
  }

  private dashed(y: number, color: string) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.setLineDash([10, 10]);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(this.plotW, y);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private pricePill(text: string, y: number, fill: string, ink: string, stroke?: string) {
    const { ctx } = this;
    const w = Math.max(52, Math.ceil(ctx.measureText(text).width) + 16);
    const x = this.w - w - 1;
    ctx.fillStyle = fill;
    ctx.fillRect(x, y - PILL_H / 2, w, PILL_H);
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.strokeRect(x + 0.5, y - PILL_H / 2 + 0.5, w - 1, PILL_H - 1);
    }
    ctx.fillStyle = ink;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x + w / 2, y + 0.5);
  }

  /**
   * Figma's order preview (1773:341108): a faint green box from the entry to
   * the take profit, a red one to the stop (or liquidation), each with a soft
   * inner glow, and a brighter band from the entry to the current price in the
   * colour of the result so far.
   */
  private drawPlanBoxes() {
    const { plan, ctx } = this;
    const last = this.bars.at(-1);
    if (!plan || !last) return;
    const entry = this.yOf(plan.entry ?? this.shownClose!);
    // The whole width of the chart, edge to edge.
    const x = 0;
    const W = this.plotW;
    const GREEN = "15,237,191";
    const RED = "246,61,109";
    const box = (to: number | null, rgb: string, near: number, far: number, glow: number, blur: number) => {
      if (to == null) return;
      const y = this.yOf(to);
      const top = Math.min(entry, y);
      const h = Math.abs(y - entry);
      if (h < 0.5) return;
      ctx.fillStyle = `rgba(${rgb},0.1)`;
      ctx.fillRect(x, top, W, h);
      const g = ctx.createLinearGradient(0, entry, 0, y);
      g.addColorStop(0, `rgba(${rgb},${near})`);
      g.addColorStop(1, `rgba(${rgb},${far})`);
      ctx.fillStyle = g;
      ctx.fillRect(x, top, W, h);
      this.innerGlow(x, top, W, h, `rgba(${rgb},${glow})`, blur);
    };
    box(plan.tp, GREEN, 0.1, 0.01, 0.25, 25);
    box(plan.sl ?? plan.liq, RED, 0.1, 0.01, 0.65, 14);
    ctx.fillStyle = "rgba(255,255,255,0.5)";
    ctx.fillRect(x, entry - 0.25, W, 0.5);
  }

  /**
   * An open position's result so far: a band from its entry to the current
   * price, brightest at the price, green in profit and red in loss.
   */
  private drawHeldBand() {
    const { held, ctx } = this;
    if (!held || !this.bars.length) return;
    const entry = this.yOf(held.entry);
    const now = this.yOf(this.shownClose!);
    const h = Math.abs(now - entry);
    if (h >= 0.5) {
      const rgb = held.pnlUsd >= 0 ? "15,237,191" : "246,61,109";
      const g = ctx.createLinearGradient(0, entry, 0, now);
      g.addColorStop(0, `rgba(${rgb},0.15)`);
      g.addColorStop(0.2, `rgba(${rgb},0.28)`);
      g.addColorStop(0.8, `rgba(${rgb},0.39)`);
      g.addColorStop(1, `rgba(${rgb},0.6)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, Math.min(entry, now), this.plotW, h);
    }
    ctx.fillStyle = "rgba(255,255,255,0.5)";
    ctx.fillRect(0, entry - 0.25, this.plotW, 0.5);
  }

  /** A CSS-style inset shadow: the glow of a stroke just outside the box, clipped to it. */
  private innerGlow(x: number, y: number, w: number, h: number, color: string, blur: number) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.shadowColor = color;
    ctx.shadowBlur = blur;
    ctx.strokeStyle = color;
    ctx.lineWidth = blur;
    ctx.strokeRect(x - blur / 2, y - blur / 2, w + blur, h + blur);
    ctx.restore();
  }

  private drawPlanLines(digits: number, labels: Label[]) {
    const { plan } = this;
    if (!plan) return;
    this.level("LIQ", plan.liq, plan.liqUsd, "#f63d6d", "#ffffff", digits, labels);
    this.level("SL", plan.sl, plan.slUsd, "#f63d6d", "#ffffff", digits, labels);
    this.level("TP", plan.tp, plan.tpUsd, "#0fedbe", "#212121", digits, labels);
    if (plan.entry != null) {
      this.level(plan.isLong ? "LONG" : "SHORT", plan.entry, null, "#ffffff", "#000000", digits, labels);
    }
  }

  /** A price level's dashed line now, and its tag (LIQ -$250.00) and pill for later. */
  private level(
    tag: string,
    price: number | null,
    amount: number | null,
    color: string,
    ink: string,
    digits: number,
    labels: Label[],
  ) {
    if (price == null || !(price > 0)) return;
    const real = this.yOf(price);
    // Off the chart: the tag waits at the edge with an arrow, without a line.
    const y = Math.max(PILL_H / 2, Math.min(this.plotH - PILL_H / 2, real));
    const off = Math.abs(real - y) > PILL_H / 2;
    if (!off) this.dashed(real, color);
    labels.push({
      y,
      pill: [price.toFixed(digits), color, ink],
      tag: [`${tag}${off ? (real < y ? " ↑" : " ↓") : ""}`, amount, color, ink, color],
    });
  }

  /**
   * Draws the labels, nudged apart where prices sit close together, so no
   * pill or tag covers another. Each keeps its order and stays on the chart.
   */
  private drawLabels(labels: Label[]) {
    if (!labels.length) return;
    labels.sort((a, b) => a.y - b.y);
    const top = PILL_H / 2;
    const bottom = this.plotH - PILL_H / 2;
    // Labels too close together form a stack, centred on where they belong;
    // stacks that then touch merge. Labels with room stay on their own line.
    type Stack = { ys: number[]; at: number };
    const place = (st: Stack) => {
      const n = st.ys.length;
      const mid = st.ys.reduce((sum, y, k) => sum + y - k * LABEL_GAP, 0) / n;
      st.at = Math.max(top, Math.min(bottom - (n - 1) * LABEL_GAP, mid));
    };
    const stacks: Stack[] = [];
    for (const l of labels) {
      const st: Stack = { ys: [l.y], at: l.y };
      place(st);
      stacks.push(st);
      while (stacks.length > 1) {
        const a = stacks[stacks.length - 2];
        const b = stacks[stacks.length - 1];
        if (a.at + a.ys.length * LABEL_GAP <= b.at) break;
        stacks.splice(-2, 2, { ys: [...a.ys, ...b.ys], at: 0 });
        place(stacks[stacks.length - 1]);
      }
    }
    let i = 0;
    for (const st of stacks) {
      st.ys.forEach((_, k) => {
        const l = labels[i++];
        const y = st.at + k * LABEL_GAP;
        this.ctx.font = `400 10px ${this.font}`;
        this.pricePill(l.pill[0], y, l.pill[1], l.pill[2]);
        if (l.tag) this.tag(l.tag[0], y, l.tag[1], l.tag[2], l.tag[3], l.tag[4]);
      });
    }
  }

  /** Figma's tag left of the price pill: the name on its colour, then the amount. */
  private tag(text: string, y: number, amount: number | null, color: string, ink: string, moneyColor: string) {
    const { ctx } = this;
    const money = amount == null ? "" : usd(amount);
    ctx.font = `500 10px ${this.font}`;
    const tagW = Math.ceil(ctx.measureText(text).width) + 16;
    ctx.font = `400 10px ${this.font}`;
    const w = tagW + (money ? Math.ceil(ctx.measureText(money).width) + 14 : 0);
    const right = Math.min(this.plotW, this.w - 53) - 15;
    const x = right - w;
    ctx.fillStyle = "#000";
    ctx.fillRect(x, y - PILL_H / 2, w, PILL_H);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y - PILL_H / 2 + 0.5, w - 1, PILL_H - 1);
    ctx.fillStyle = color;
    ctx.fillRect(x, y - PILL_H / 2, tagW, PILL_H);
    ctx.textAlign = "left";
    ctx.fillStyle = ink;
    ctx.font = `500 10px ${this.font}`;
    ctx.fillText(text, x + 8, y + 0.5);
    ctx.font = `400 10px ${this.font}`;
    if (money) {
      ctx.fillStyle = moneyColor;
      ctx.fillText(money, x + tagW + 6, y + 0.5);
    }
  }

  private drawCrosshair(digits: number) {
    const p = this.cursor;
    if (!p || p.x > this.plotW || p.y > this.plotH) return;
    const bar = this.nearest(p.x);
    if (!bar) return;
    const { ctx } = this;
    const x = this.xOf(bar.t);
    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, this.plotH);
    ctx.moveTo(0, p.y);
    ctx.lineTo(this.plotW, p.y);
    ctx.stroke();
    ctx.setLineDash([]);
    const edge = "rgba(255,255,255,0.4)";
    this.pricePill(this.priceAt(p.y).toFixed(digits), p.y, "#141414", "#ffffff", edge);
    const d = new Date(bar.t);
    const day = `${d.getDate()} ${month(d)}`;
    const text = this.step >= DAY ? `${day} ${d.getFullYear()}` : `${day} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    const w = Math.ceil(ctx.measureText(text).width) + 16;
    const left = Math.max(0, Math.min(this.plotW - w, x - w / 2));
    const top = this.plotH + (AXIS_H - PILL_H) / 2;
    ctx.fillStyle = "#141414";
    ctx.fillRect(left, top, w, PILL_H);
    ctx.strokeStyle = edge;
    ctx.strokeRect(left + 0.5, top + 0.5, w - 1, PILL_H - 1);
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.fillText(text, left + w / 2, top + PILL_H / 2 + 0.5);
  }
}
