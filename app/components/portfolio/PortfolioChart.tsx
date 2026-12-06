import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import type { CurveSampler } from "../../lib/portfolio-curve";
import { appReducesMotion } from "../trade/SettingsMenu";
import type { EquitySample } from "../../lib/portfolio-history";

function niceStep(span: number): number {
  const raw = span / 4;
  if (raw <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / exp;
  const nice = [1, 2, 2.5, 5, 10].find((step) => step >= fraction) ?? 10;
  return nice * exp;
}

function axisLabel(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1000) {
    const k = value / 1000;
    const digits = Number.isInteger(k) ? 0 : 1;
    return `${k.toFixed(digits)}K`;
  }
  if (abs >= 100) return Math.round(value).toLocaleString("en-US");
  return value.toLocaleString("en-US", { maximumFractionDigits: abs >= 10 ? 0 : 2 });
}

function timeLabel(t: number, span: number): string {
  const date = new Date(t);
  if (span <= 2 * 86_400_000) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

function scaleOf(values: number[]): { lo: number; hi: number } {
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (max - min < Math.max(1, max * 0.012)) {
    return { lo: 0, hi: Math.max(max * 1.18, 1) };
  }
  const pad = Math.max((max - min) * 0.22, 1);
  return { lo: Math.max(0, min - pad * 0.35), hi: max + pad };
}

function smoothPath(coords: readonly (readonly [number, number])[]): string {
  if (coords.length === 0) return "";
  if (coords.length === 1) return `M${coords[0]![0].toFixed(1)} ${coords[0]![1].toFixed(1)}`;
  const n = coords.length;
  const slopes: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const dx = coords[i + 1]![0] - coords[i]![0] || 1;
    slopes.push((coords[i + 1]![1] - coords[i]![1]) / dx);
  }
  const tangent = slopes.map((slope, index) => {
    if (index === 0) return slope;
    const prev = slopes[index - 1] ?? slope;
    if (prev * slope <= 0) return 0;
    return (prev + slope) / 2;
  });
  tangent.push(slopes[slopes.length - 1] ?? 0);
  for (let i = 0; i < n - 1; i += 1) {
    const slope = slopes[i] ?? 0;
    if (Math.abs(slope) < 1e-6) {
      tangent[i] = 0;
      tangent[i + 1] = 0;
      continue;
    }
    const a = (tangent[i] ?? 0) / slope;
    const b = (tangent[i + 1] ?? 0) / slope;
    const size = a * a + b * b;
    if (size > 9) {
      const scale = 3 / Math.sqrt(size);
      tangent[i] = scale * a * slope;
      tangent[i + 1] = scale * b * slope;
    }
  }
  let path = `M${coords[0]![0].toFixed(1)} ${coords[0]![1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const from = coords[i]!;
    const to = coords[i + 1]!;
    const dx = to[0] - from[0];
    const c1x = from[0] + dx / 3;
    const c1y = from[1] + (tangent[i] ?? 0) * (dx / 3);
    const c2x = to[0] - dx / 3;
    const c2y = to[1] - (tangent[i + 1] ?? 0) * (dx / 3);
    path += ` C${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${to[0].toFixed(1)} ${to[1].toFixed(1)}`;
  }
  return path;
}

/** What the chart shows: a series and the window it's drawn in (time and value). */
type View = { start: number; end: number; lo: number; hi: number; points: EquitySample[]; sample: CurveSampler };

/** The series' value at time t (linear between samples, held at the ends). */
function valueAt(points: EquitySample[], t: number): number {
  if (points.length === 0) return 0;
  if (t <= points[0]!.t) return points[0]!.v;
  for (let i = 1; i < points.length; i += 1) {
    const b = points[i]!;
    if (t <= b.t) {
      const a = points[i - 1]!;
      const f = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t);
      return a.v + (b.v - a.v) * f;
    }
  }
  return points[points.length - 1]!.v;
}

const MORPH_MS = 800;
const easeInOut = (x: number) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
const lerp = (a: number, b: number, f: number) => a + (b - a) * f;

/**
 * The chart part-way (f, 0..1) from view a to view b: a camera zooming from
 * one window to the other. The time window's length moves on a log scale, so
 * 1D -> 1M zooms at an even pace rather than all at the end, and the line is
 * both curves blended by f. At f = 0 this is exactly a and at f = 1 exactly b.
 */
function blendView(a: View, b: View, f: number): View {
  if (f <= 0) return a;
  if (f >= 1) return b;
  const end = lerp(a.end, b.end, f);
  const span = Math.exp(lerp(Math.log(Math.max(1, a.end - a.start)), Math.log(Math.max(1, b.end - b.start)), f));
  return {
    start: end - span,
    end,
    ...valueWindow(a, b, f),
    points: b.points,
    sample: (t, round) => lerp(a.sample(t, round), b.sample(t, round), f),
  };
}

/**
 * The value window part-way (f) from a to b. Scales that mostly overlap (a new
 * range, fresh data) move straight across, as before. Scales far apart (All
 * vs Unshielded) would just slide past each other, so the camera instead pulls
 * back to take in both and then closes in on the new one, the same zoom out
 * and in the time axis gives. It's a curve through the window spanning both,
 * so it starts at exactly a and ends at exactly b.
 */
function valueWindow(a: View, b: View, f: number): { lo: number; hi: number } {
  const overlap = Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo);
  const smaller = Math.min(a.hi - a.lo, b.hi - b.lo) || 1;
  if (overlap / smaller >= 0.5) {
    return { lo: lerp(a.lo, b.lo, f), hi: lerp(a.hi, b.hi, f) };
  }
  const lo = Math.min(a.lo, b.lo);
  const hi = Math.max(a.hi, b.hi);
  const g = 1 - f;
  return {
    lo: g * g * a.lo + 2 * f * g * lo + f * f * b.lo,
    hi: g * g * a.hi + 2 * f * g * hi + f * f * b.hi,
  };
}

type Zoom = { from: View; to: View; f: number };

/**
 * Smart-animates the chart from exactly what's on screen to the new view
 * (switching All / Shielded / Unshielded, the range, or fresh data). The line,
 * the gridlines and both axes move together, eased in and out, so changing
 * range zooms in or out rather than swapping charts.
 */
function useZoom(target: View): Zoom {
  const [zoom, setZoom] = useState<Zoom>({ from: target, to: target, f: 1 });
  const shown = useRef(zoom);
  // The running zoom reads its destination from here every frame, so fresh
  // data can retarget it without restarting it.
  const latest = useRef(target);
  latest.current = target;
  const running = useRef<{ window: string; raf: number } | null>(null);
  // The window is compared to the minute, so the clock moving on between
  // renders doesn't count as a new view.
  const minute = (t: number) => Math.round(t / 60_000);
  const window_ = `${minute(target.start)}|${minute(target.end)}`;
  const key = `${window_}|${target.lo}|${target.hi}|${target.points.map((p) => p.v).join(",")}`;

  useEffect(() => {
    const reduce =
      typeof window !== "undefined" &&
      (window.matchMedia("(prefers-reduced-motion: reduce)").matches || appReducesMotion());
    if (reduce) {
      if (running.current) cancelAnimationFrame(running.current.raf);
      running.current = null;
      shown.current = { from: target, to: target, f: 1 };
      setZoom(shown.current);
      return;
    }
    // Live updates (the demo account ticks several times a second) over the
    // same window just retarget the zoom already under way. Restarting it on
    // each one would bring it to a standstill and ease it off again every
    // tick, so a range switch would stutter.
    if (running.current && running.current.window === window_) return;
    if (running.current) cancelAnimationFrame(running.current.raf);
    // Start from whatever is on screen, even part-way through another zoom.
    const now = shown.current;
    const from = blendView(now.from, now.to, now.f);
    const began = performance.now();
    const run = { window: window_, raf: 0 };
    running.current = run;
    const tick = (time: number) => {
      const g = Math.min(1, (time - began) / MORPH_MS);
      shown.current = { from, to: latest.current, f: easeInOut(g) };
      setZoom(shown.current);
      if (g < 1) run.raf = requestAnimationFrame(tick);
      else if (running.current === run) running.current = null;
    };
    shown.current = { from, to: target, f: 0 };
    run.raf = requestAnimationFrame(tick);
    // `key` captures every value of target.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(
    () => () => {
      if (running.current) cancelAnimationFrame(running.current.raf);
      running.current = null;
    },
    [],
  );

  return zoom;
}

function ticksOf(lo: number, hi: number): number[] {
  const step = niceStep(hi - lo || 1);
  const ticks: number[] = [];
  for (let value = Math.ceil(lo / step) * step; value <= hi + step * 0.01; value += step) {
    ticks.push(Number(value.toFixed(6)));
  }
  return ticks;
}

function timesOf(view: View): { t: number; text: string }[] {
  const span = Math.max(1, view.end - view.start);
  return Array.from({ length: 4 }, (_, index) => {
    const t = view.start + (span * index) / 3;
    return { t, text: timeLabel(t, span) };
  });
}

/**
 * Labels from the old and new axis, merged: one on both stays, the rest fade
 * out (old) or in (new) with the zoom.
 */
function mergeMarks<T>(
  from: T[],
  to: T[],
  id: (mark: T) => string,
  f: number,
): { mark: T; key: string; opacity: number }[] {
  const out = new Map<string, { mark: T; key: string; opacity: number }>();
  for (const mark of from) out.set(id(mark), { mark, key: id(mark), opacity: 1 - f });
  for (const mark of to) {
    const key = id(mark);
    const both = out.get(key);
    out.set(key, { mark, key, opacity: both ? 1 : f });
  }
  return [...out.values()].filter((item) => item.opacity > 0.001);
}

/** Width of a rounded step on screen (viewBox units): one of 95 sample gaps, as before. */
const ROUND = (900 - 20) / 95;
/** Gap between drawn points (viewBox units); fine enough that each rounded step is a smooth S. */
const DRAW_STEP = 2;

export function PortfolioChart({
  points,
  start,
  end,
  sample,
  breakdown,
}: {
  points: EquitySample[];
  start: number;
  end: number;
  /** The curve at any time; without it the samples are joined in straight lines. */
  sample?: CurveSampler;
  /** Total / shielded / unshielded USDW at a time, for the hover tooltip. */
  breakdown?: (t: number) => { total: number; shielded: number; unshielded: number };
}) {
  /** Pointer over the plot: its share of the width and the plot's size on screen. */
  const [hover, setHover] = useState<{ frac: number; w: number; h: number } | null>(null);
  const gradientId = useId().replace(/:/g, "");
  const width = 900;
  const height = 320;
  const source = points.length > 1 ? points : [{ t: start, v: 0 }, { t: end, v: 0 }];
  const zoom = useZoom({
    start,
    end,
    ...scaleOf(source.map((point) => point.v)),
    points: source,
    sample: sample ?? ((t) => valueAt(source, t)),
  });
  const view = blendView(zoom.from, zoom.to, zoom.f);
  const { lo, hi } = view;
  const span = Math.max(1, view.end - view.start);
  const ceiling = hi - lo || 1;
  const xOf = (t: number) => 8 + ((t - view.start) / span) * (width - 20);
  const yOf = (value: number) => 16 + (1 - (value - lo) / ceiling) * (height - 32);
  // The line is drawn from the curve itself at a fixed spacing on screen, and
  // each cash step is rounded over the same width on screen (ROUND) at every
  // zoom, so corners keep their size while the chart zooms in or out.
  const roundMs = (ROUND / (width - 20)) * span;
  const coords: (readonly [number, number])[] = [];
  for (let x = 8; x <= width - 12 + 0.001; x += DRAW_STEP) {
    const t = view.start + ((x - 8) / (width - 20)) * span;
    coords.push([x, yOf(view.sample(t, roundMs))] as const);
  }
  // Green while the line on screen ends higher than it starts, red otherwise.
  const up = (coords[coords.length - 1]?.[1] ?? 0) <= (coords[0]?.[1] ?? 0);
  const stroke = up ? "#0fedbf" : "#f63d6d";
  const line = smoothPath(coords);
  const last = coords[coords.length - 1] ?? [width - 12, height / 2];
  const first = coords[0] ?? [8, height - 16];
  const area = `${line} L${last[0].toFixed(1)} ${height} L${first[0].toFixed(1)} ${height} Z`;
  // Both axes are drawn through the moving window, so their labels slide with
  // the zoom; labels only on the old or new axis fade out or in.
  const ticks = mergeMarks(ticksOf(zoom.from.lo, zoom.from.hi), ticksOf(zoom.to.lo, zoom.to.hi), String, zoom.f)
    .map((item) => ({ ...item, y: yOf(item.mark) }))
    .filter((item) => item.y >= 0 && item.y <= height);
  const labels = mergeMarks(
    timesOf(zoom.from),
    timesOf(zoom.to),
    (mark) => `${Math.round(mark.t / 60_000)}|${mark.text}`,
    zoom.f,
  ).map((item) => ({ ...item, at: (item.mark.t - view.start) / span }));
  // While the time window moves (a range switch), the dates slide off the
  // left edge under a gradient mask. Only a real sideways move counts: live
  // balance updates (the demo account ticks constantly) also re-run the zoom,
  // but over the same window, so they leave the mask off. The strength eases
  // toward its target at a capped rate instead of following the zoom's
  // progress, so a zoom restarted part-way (fresh data mid-switch) can't snap
  // it off and on. It is 0 once the chart settles.
  const windowShift =
    Math.max(Math.abs(zoom.from.start - zoom.to.start), Math.abs(zoom.from.end - zoom.to.end)) /
    Math.max(1, zoom.to.end - zoom.to.start);
  const sliding = zoom.f < 1 && windowShift > 0.005;
  const maskState = useRef({ value: 0, at: 0 });
  const nowMs = typeof performance === "undefined" ? 0 : performance.now();
  if (!sliding) {
    maskState.current = { value: 0, at: nowMs };
  } else {
    const { value, at } = maskState.current;
    const step = Math.min(100, Math.max(0, nowMs - at)) / (MORPH_MS * 0.25);
    const target = zoom.f < 0.7 ? 1 : 0;
    const next = value + Math.max(-step, Math.min(step, target - value));
    maskState.current = { value: next, at: nowMs };
  }
  const xMask = maskState.current.value;

  // Hover: the point on the line under the pointer, and Figma's "Chart
  // tooltip" beside it with that moment's date, time and balance split.
  let tip: null | {
    x: number;
    y: number;
    left: number;
    top: number;
    date: string;
    time: string;
    rows: [string, number][];
  } = null;
  if (hover) {
    const svgX = Math.min(width - 12, Math.max(8, hover.frac * width));
    const t = view.start + ((svgX - 8) / (width - 20)) * span;
    const value = view.sample(t, roundMs);
    const x = (svgX / width) * hover.w;
    const y = (yOf(value) / height) * hover.h;
    const split = breakdown?.(t);
    const date = new Date(t);
    // Beside the point, flipped to the other side near an edge (200 x 101 in Figma).
    const TIP_W = 200;
    const TIP_H = 101;
    const left = x + 16 + TIP_W <= hover.w ? x + 16 : x - 16 - TIP_W;
    const top = y - 12 - TIP_H >= 0 ? y - 12 - TIP_H : Math.min(hover.h - TIP_H, y + 12);
    tip = {
      x,
      y,
      left,
      top,
      date: date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }),
      time: date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }),
      rows: split
        ? [
            ["Total", split.total],
            ["Shielded", split.shielded],
            ["Unshielded", split.unshielded],
          ]
        : [["Total", value]],
    };
  }
  const usdw = (v: number) =>
    `${Math.max(0, v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDW`;

  return (
    <div className="portfolio-chart">
      <div className="portfolio-chart-plot">
        <div className="portfolio-chart-stage">
          <div className="portfolio-chart-canvas">
            <div className="portfolio-chart-y" aria-hidden="true">
              {ticks.map((tick) => (
                <span key={tick.key} style={{ top: `${(tick.y / height) * 100}%`, opacity: tick.opacity }}>
                  {axisLabel(tick.mark)}
                </span>
              ))}
            </div>
            <div
              className="portfolio-chart-line"
              onPointerMove={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                if (r.width <= 0) return;
                setHover({ frac: (e.clientX - r.left) / r.width, w: r.width, h: r.height });
              }}
              onPointerLeave={() => setHover(null)}
            >
            <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={stroke} stopOpacity="0.34" />
                  <stop offset="72%" stopColor={stroke} stopOpacity="0.08" />
                  <stop offset="100%" stopColor={stroke} stopOpacity="0" />
                </linearGradient>
              </defs>
              {/* Desktop follows Figma (app.css): 10% gridlines, a 1.65px line and
                  no area fill or end dot. */}
              {ticks.map((tick) => (
                <line
                  key={tick.key}
                  className="portfolio-chart-grid"
                  x1="0"
                  x2={width}
                  y1={tick.y}
                  y2={tick.y}
                  stroke="rgba(255,255,255,0.08)"
                  strokeWidth="1"
                  opacity={tick.opacity}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              <path className="portfolio-chart-area" d={area} fill={`url(#${gradientId})`} />
              <path
                className="portfolio-chart-stroke"
                d={line}
                fill="none"
                stroke={stroke}
                strokeWidth="2.4"
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            {tip ? (
              <>
                <span
                  className="portfolio-chart-hover-dot"
                  style={{ left: tip.x, top: tip.y, "--now": stroke } as CSSProperties}
                  aria-hidden="true"
                />
                <div className="portfolio-chart-tip" style={{ left: tip.left, top: tip.top }} role="status">
                  <div className="portfolio-chart-tip-row">
                    <span>{tip.date}</span>
                    <span>{tip.time}</span>
                  </div>
                  <i className="portfolio-chart-tip-divider" aria-hidden="true" />
                  {tip.rows.map(([label, v]) => (
                    <div key={label} className="portfolio-chart-tip-row">
                      <span>{label}</span>
                      <span>{usdw(v)}</span>
                    </div>
                  ))}
                </div>
              </>
            ) : null}
            </div>
          </div>
          <div className="portfolio-chart-x">
            {/* Each date sits at its place in time (first at the left edge, last
                at the right, like space-between), so it moves with the zoom. */}
            <div
              className="portfolio-chart-x-track"
              style={xMask > 0 ? ({ "--x-mask": xMask.toFixed(3) } as CSSProperties) : undefined}
            >
              <span className="portfolio-chart-x-sizer" aria-hidden="true">
                0
              </span>
              {labels.map((label) => (
                <span
                  key={label.key}
                  style={{
                    left: `${label.at * 100}%`,
                    transform: `translateX(${-Math.min(1, Math.max(0, label.at)) * 100}%)`,
                    opacity: label.opacity,
                  }}
                >
                  {label.mark.text}
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
