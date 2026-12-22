import { useEffect, useRef, useState, type PointerEvent } from "react";

type Props = {
  value: number;
  min?: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
  /** Shown after the value: "x" for leverage, "%" for a share. */
  unit?: string;
  /** The header's label and the input's accessible name. */
  label?: string;
  /** The "Leverage 20x" header row; the phone sheet shows the value elsewhere. */
  head?: boolean;
  /** Knob size in px: 16 on desktop (Figma), 19 on the phone sheet. */
  knob?: 16 | 19;
  /**
   * "overlay" (desktop, Figma): a blurred Overlay glow that lights whatever is
   * around the knob. "clipped" (phone sheet): a plain gradient kept inside the
   * slider's track band, so it and its pulse never reach other elements.
   */
  glow?: "overlay" | "clipped";
  /** The five tick values, when the even 0/25/50/75/100% split doesn't fit. */
  ticks?: readonly number[];
  /** Highest value the knob can reach, below max (e.g. 2x while USDW is capped). */
  cap?: number;
  /**
   * Desktop order panel (Figma 1684:163227): the value label and glow always
   * show at the knob, so the header has no value of its own.
   */
  lit?: boolean;
};

/** The ticks and the knob centre run from 8.5px to (width − 8.5px). */
const INSET = 8.5;
/**
 * Hard snap at the ticks (1x / 10x / 20x / 30x / 40x). Within DETENT px of a
 * tick the knob lands on it, and once there it holds until the pointer is
 * HOLD px away, so the round values are easy to hit and hard to slip off.
 * Values next to a tick stay reachable: leaving at HOLD px lands on them.
 */
const DETENT = 6;
/**
 * Landing on a tick swells the glow for about a second: up fast, hold, then
 * ease back. Uses the `scale` property (the glow's `translate` stays put).
 */
const PULSE_SCALE = 1.4;
const PULSE_MS = 1000;
/**
 * The knob is locked on the tick for the first half of the swell on desktop,
 * and for a shorter 200ms on the phone sheet (the clipped glow).
 */
const PULSE_LOCK_MS = PULSE_MS / 2;
const PULSE_LOCK_PHONE_MS = 200;
/**
 * A drag faster than this (px per ms) crosses ticks with no pulse and no lock.
 * 0.3 px/ms = 300 px/s. Speed is the distance the pointer covered in the last
 * SPEED_WINDOW ms, so it reacts at once and drops to 0 when the pointer stops.
 */
const FAST = 0.3;
const SPEED_WINDOW = 100;
/**
 * Landing on a tick only pulses if the pointer is still slow this long after
 * (and the knob is still on the tick), so the start of a fast flick doesn't
 * pulse either. The hard snap keeps the knob on the tick meanwhile.
 */
const PULSE_CONFIRM_MS = 60;
/**
 * Overlay glow: during the swell a second Overlay glow fades in on top of the
 * first, which pushes lit things (track, text, the field) further into pink
 * for a more vibrant flash. Overlay over the black backing is still black, so
 * the panel gets no haze. This is its peak strength (0–1).
 */
const PULSE_BOOST = 0.3;
const HOLD = 11;
/** Grab distance around the knob centre. The knob is 16px; this is a bit more. */
const HIT = 12;
/** Figma trims text boxes to cap height; this keeps boxes the same size here. */
const TRIM = "[text-box:trim-both_cap_alphabetic]";
/** Overlay of the #e390ff fill on a #d9d9d9 tick, for ticks under the fill. */
const TICK = "#d9d9d9";
const TICK_UNDER_FILL = "#f7deff";
/** The glow and the value label fade in while the knob is held. */
const FADE = "transition-opacity duration-150 ease-out motion-reduce:transition-none";
/** A tap on the track glides the knob to the spot (the order flow's ease-out). */
const GLIDE_EASE = "duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none";
/** Dragging and arrow keys still snap value to value, easing over each step. */
const SNAP_EASE = "duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none";
/**
 * Overlay glow (desktop), Figma: 58.63 x 108.27, #e390ff, blur 10, Overlay
 * blend, centred on the knob with its middle 14.85px above the knob centre.
 * It lights whatever is under it (track, ticks, text, the Size field) and
 * vanishes over black.
 *
 * Overlay needs an opaque base, but the order panel is only 82% black (it
 * shows the blurred page through), so over the bare panel the glow would show
 * as a pink haze. A black backing sits behind the panel's content (negative
 * z-index in the panel's stacking context) under the glow, so the base there is solid
 * black, as in Figma. The panel is already black here, so the backing itself
 * doesn't show. Nothing between the glow and the panel may form a stacking
 * context, or the blend would be isolated from the content around it. (A
 * z-index on the glow itself is fine; it only lifts it above the scale text.)
 */
const GLOW_W = 58.63;
const GLOW_H = 108.27;
/** Glow top relative to the area top: knob centre (11) − 14.85 − half the height. */
const GLOW_TOP = 11 - 14.85 - GLOW_H / 2;
/** How far the black backing reaches past the glow box (blur 10 fades out by ~30px). */
const BACKING = 30;
/**
 * Clipped glow (phone sheet): a lavender radial gradient centred on the knob,
 * clipped to the slider's 25px track band with soft top and bottom edges. No
 * blur filter or blend mode, so it is cheap to move and to scale.
 */
const CLIP_GLOW = 64;
const CLIP_GLOW_TOP = 11 - CLIP_GLOW / 2;

/**
 * Figma "Slider" (Type=Leverage, 867:91393), 56px tall: header 9, gap 10,
 * track area 25, gap 4, scale 8. The five ticks are evenly spaced across the
 * track (1x / 10x / 20x / 30x / 40x at 0 / 25 / 50 / 75 / 100%), so values map
 * piecewise between them. Tap anywhere on the track and the knob glides to
 * that exact value (no snapping to ticks), then follows if you keep dragging.
 * Dragging snaps the knob value to value, easing over each snap. While held, a glow and a value label show at it.
 * A hidden native range input keeps keyboard and screen readers.
 */
export function LeverageSlider({
  value,
  min = 1,
  max,
  step = 1,
  onChange,
  unit = "x",
  label = "Leverage",
  head = true,
  knob = 16,
  glow = "overlay",
  ticks,
  cap,
  lit = false,
}: Props) {
  /** Grab distance: a bit more than the knob's half width. */
  const hit = knob === 16 ? HIT : 14;
  // Ticks at 0 / 25 / 50 / 75 / 100% of the max. A short range (e.g. 1x–2x
  // when paying in USDW) would repeat values, so only distinct ones are kept
  // and the ticks space evenly across what's left.
  const marks = ticks?.length ? [...ticks] : [
    ...new Set([
      min,
      ...[0.25, 0.5, 0.75].map((f) => Math.min(max, Math.max(min + step, Math.round(max * f)))),
      max,
    ]),
  ];
  /** Segments between ticks (4 at full range). */
  const segs = Math.max(1, marks.length - 1);
  /** The knob stops at the cap; the scale still runs to max. */
  const top = Math.min(max, cap ?? max);
  const clamp = (v: number) => Math.min(top, Math.max(min, v));

  /** Value → position along the track (0–1). */
  const posOf = (v: number) => {
    const c = clamp(v);
    for (let i = 0; i < segs; i++) {
      if (c <= marks[i + 1]) {
        const span = marks[i + 1] - marks[i] || 1;
        return (i + (c - marks[i]) / span) / segs;
      }
    }
    return 1;
  };
  /** Position along the track (0–1) → stepped value. */
  const valueAt = (p: number) => {
    const q = Math.min(1, Math.max(0, p)) * segs;
    const seg = Math.min(segs - 1, Math.floor(q));
    const raw = marks[seg] + (q - seg) * (marks[seg + 1] - marks[seg]);
    return clamp(Math.round(raw / step) * step);
  };
  /** The latest value, also between renders during a fast drag. */
  const current = useRef(value);
  current.current = value;
  const glowRef = useRef<HTMLDivElement>(null);
  const boostRef = useRef<HTMLDivElement>(null);
  const backingRef = useRef<HTMLDivElement>(null);
  /** Swell the glow on a tick: up fast, hold, then ease back. */
  const pulse = () => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const up = "cubic-bezier(0.22, 1, 0.36, 1)";
    const down = "cubic-bezier(0.65, 0, 0.35, 1)";
    const swell = (from: Keyframe, peak: Keyframe): Keyframe[] => [
      { ...from, easing: up },
      { ...peak, offset: 0.15 },
      { ...peak, offset: 0.55, easing: down },
      from,
    ];
    const big = String(PULSE_SCALE);
    const runs: [HTMLDivElement | null, Keyframe[]][] =
      glow === "clipped"
        ? [[glowRef.current, swell({ scale: "1", opacity: 0.7 }, { scale: big, opacity: 1 })]]
        : [
            [glowRef.current, swell({ scale: "1" }, { scale: big })],
            // The backing swells too, so no haze shows past the glow.
            [backingRef.current, swell({ scale: "1" }, { scale: big })],
            // The boost's own opacity follows `held`, so the swell fades it in
            // with filter: opacity() instead, keeping the blur.
            [
              boostRef.current,
              swell(
                { scale: "1", filter: "blur(10px) opacity(0)" },
                { scale: big, filter: `blur(10px) opacity(${PULSE_BOOST})` },
              ),
            ],
          ];
    for (const [el, frames] of runs) {
      if (!el) continue;
      el.getAnimations().forEach((a) => {
        if (a.id === "tick-pulse") a.cancel();
      });
      const a = el.animate(frames, { duration: PULSE_MS });
      a.id = "tick-pulse";
    }
  };
  /** The clipped glow's pulse animates its opacity, so it stops on release. */
  const stopPulse = () => {
    if (glow !== "clipped") return;
    glowRef.current?.getAnimations().forEach((a) => {
      if (a.id === "tick-pulse") a.cancel();
    });
  };
  const change = (v: number) => {
    if (v === current.current) return;
    current.current = v;
    onChange(v);
    window.clearTimeout(pending.current);
    if (!marks.includes(v) || speedNow() >= FAST) return;
    pending.current = window.setTimeout(() => {
      if (!dragging.current || current.current !== v || speedNow() >= FAST) return;
      pulse();
      lockUntil.current =
        performance.now() + (glow === "clipped" ? PULSE_LOCK_PHONE_MS : PULSE_LOCK_MS);
    }, PULSE_CONFIRM_MS);
  };
  /** Recent pointer positions, for the drag speed. */
  const samples = useRef<{ x: number; t: number }[]>([]);
  const track = (x: number) => {
    const now = performance.now();
    const kept = samples.current.filter((s) => now - s.t <= SPEED_WINDOW);
    kept.push({ x, t: now });
    samples.current = kept;
  };
  /** px/ms over the last SPEED_WINDOW ms; falls to 0 once the pointer stops. */
  const speedNow = () => {
    const now = performance.now();
    const recent = samples.current.filter((s) => now - s.t <= SPEED_WINDOW);
    if (recent.length < 2) return 0;
    let dist = 0;
    for (let i = 1; i < recent.length; i++) dist += Math.abs(recent[i].x - recent[i - 1].x);
    return dist / Math.max(16, now - recent[0].t);
  };
  /** A tick pulse waiting on PULSE_CONFIRM_MS. */
  const pending = useRef(0);
  useEffect(() => () => window.clearTimeout(pending.current), []);
  /** Until this time (performance.now()) the knob ignores the pointer. */
  const lockUntil = useRef(0);
  /** Position (0–1) → value, with the hard snap at the ticks. */
  const snapAt = (p: number) => {
    const travel = (areaRef.current?.offsetWidth ?? 0) - INSET * 2;
    const tick = Math.round(Math.min(1, Math.max(0, p)) * segs);
    const px = Math.abs(p - tick / segs) * travel;
    const onTick = current.current === marks[tick];
    if (travel > 0 && px <= (onTick ? HOLD : DETENT)) return clamp(marks[tick]);
    return valueAt(p);
  };
  /** x of position p (0–1), as the centre of a tick or the knob. */
  const at = (p: number) => `calc(${INSET}px + (100% - ${INSET * 2}px) * ${p})`;

  const areaRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const dragging = useRef(false);
  const [held, setHeld] = useState(false);
  /** Whether the label and glow show. */
  const shown = held || lit;
  /** True from a tap on the track until the pointer moves: the knob glides. */
  const [glide, setGlide] = useState(false);
  /** Pointer-to-knob-centre offset, so grabbing the knob off-centre doesn't jump it. */
  const grabOffset = useRef(0);

  const posAt = (clientX: number) => {
    const r = areaRef.current?.getBoundingClientRect();
    if (!r || r.width <= INSET * 2) return 0;
    return (clientX - r.left - INSET) / (r.width - INSET * 2);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const r = areaRef.current?.getBoundingClientRect();
    if (!r) return;
    // No focus on a pointer press: focusing the hidden input lit the keyboard
    // focus ring around the knob (the extra "pressed" frame). Keyboard users
    // still get the ring when they tab to it.
    e.preventDefault();
    const knobX = r.left + INSET + (r.width - INSET * 2) * posOf(value);
    const onKnob = Math.abs(e.clientX - knobX) <= hit;
    dragging.current = true;
    grabOffset.current = onKnob ? knobX - e.clientX : 0;
    samples.current = [];
    track(e.clientX);
    setHeld(true);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (!onKnob) {
      // A tap on the track: go to the exact value under the pointer, gliding.
      setGlide(true);
      change(snapAt(posAt(e.clientX)));
    }
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    // Dragging follows the pointer 1:1, so the glide stops as soon as it moves.
    if (glide) setGlide(false);
    track(e.clientX);
    // Locked on a tick for the start of its pulse (PULSE_LOCK_MS).
    if (performance.now() < lockUntil.current) return;
    const pos = Math.min(1, Math.max(0, posAt(e.clientX + grabOffset.current)));
    change(snapAt(pos));
  };
  const endDrag = () => {
    dragging.current = false;
    lockUntil.current = 0;
    window.clearTimeout(pending.current);
    stopPulse();
    setHeld(false);
  };
  /**
   * Moving parts glide after a tap and ease from snap to snap otherwise
   * (dragging, arrow keys); opacity keeps fading either way.
   */
  const ease = glide ? GLIDE_EASE : SNAP_EASE;
  const slide = `transition-[left,width,opacity] ${ease}`;
  const slideOnly = `transition-[left,width] ${ease}`;

  const p = posOf(value);
  const scale = `text-[11px] uppercase leading-none tracking-[-0.22px] text-white/50 ${TRIM}`;

  return (
    <div className="flex w-full flex-col gap-2.5">
      {/* `leverage-slider-head` is hidden inside the mobile order sheet. */}
      {head ? (
        <div className="leverage-slider-head flex h-[9px] items-center justify-between text-[12px] uppercase tracking-[-0.24px]">
          <span className={`text-white/50 ${TRIM}`}>{label}</span>
          {lit ? null : (
            <span className={`tabular-nums text-white ${TRIM}`}>
              {value}
              {unit}
            </span>
          )}
        </div>
      ) : null}

      <div className="flex flex-col gap-1">
        <div
          ref={areaRef}
          className={`group relative h-[25px] touch-none select-none ${held ? "cursor-grabbing" : "cursor-pointer"}`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
        >
          {/* Track: gray 20% over the near-black panel, kept opaque (#2c2c2c),
              as it looks on Figma's black. */}
          <div className="absolute inset-x-0 top-[9px] h-1 overflow-hidden bg-[#2c2c2c]">
            {/* Figma Fill: #e390ff with Overlay blend over the track, up to the
                knob centre, done with background-blend-mode over a copy of the
                track. The result is about rgb(78, 50, 88), as in Figma. */}
            <div
              className={`absolute inset-y-0 left-0 bg-[#2c2c2c] ${lit ? "bg-[linear-gradient(#ee63fc,#ee63fc)]" : "bg-[linear-gradient(#e390ff,#e390ff)]"} bg-blend-overlay ${slideOnly}`}
              style={{ width: at(p) }}
            />
            {/* Ticks are clipped to the 4px track, as in Figma. */}
            {marks.map((_, i) => (
              <span
                key={i}
                aria-hidden
                className="absolute inset-y-0 w-px"
                style={{
                  left: `calc(${at(i / segs)} - 0.5px)`,
                  backgroundColor: i / segs <= p ? TICK_UNDER_FILL : TICK,
                }}
              />
            ))}
            {/* Track stroke, drawn above the fill as in Figma. */}
            <div className="pointer-events-none absolute inset-0 border border-white/10" />
          </div>

          {/* Value label, over the scale row while the knob is held, centred on
              the knob by a zero-width flex anchor. The label, glow and knob are
              lifted with z-index above the scale row, which comes later. */}
          <div
            aria-hidden
            className={`pointer-events-none absolute top-6 z-[1] flex w-0 justify-center ${slideOnly}`}
            style={{ left: at(p) }}
          >
            <div className="relative flex h-[19px] shrink-0 items-center px-2">
              <div
                className={`absolute inset-0 ${lit ? "bg-[rgba(238,99,252,0.6)]" : "bg-[rgba(227,144,255,0.4)]"} shadow-[0_0_27.6px_rgba(238,99,252,0.3)] backdrop-blur-[1.5px] ${FADE} ${shown ? "opacity-100" : "opacity-0"}`}
              />
              <span
                className={`relative whitespace-nowrap text-[11px] uppercase leading-none tracking-[-0.22px] text-white ${TRIM} ${FADE} ${shown ? "opacity-100" : "opacity-0"}`}
              >
                {value}
                {unit}
              </span>
            </div>
          </div>

          {glow === "clipped" ? (
            // Clipped to the slider band and faded at its top and bottom edges;
            // shown while held (70%) and swelling on ticks.
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0 overflow-hidden [mask-image:linear-gradient(transparent,#000_30%,#000_70%,transparent)]"
            >
              <div
                ref={glowRef}
                className={`absolute -translate-x-1/2 bg-[radial-gradient(closest-side,rgba(227,144,255,0.55),rgba(227,144,255,0.18)_55%,transparent)] ${slide} ${shown ? "opacity-70" : "opacity-0"}`}
                style={{ left: at(p), top: CLIP_GLOW_TOP, width: CLIP_GLOW, height: CLIP_GLOW }}
              />
            </div>
          ) : (
            <>
              {/* Black backing for the glow, behind the panel's content. */}
              <div
                ref={backingRef}
                aria-hidden
                className={`pointer-events-none absolute -z-10 -translate-x-1/2 bg-black blur-[10px] ${slide} ${shown ? "opacity-100" : "opacity-0"}`}
                style={{
                  left: at(p),
                  top: GLOW_TOP - BACKING,
                  width: GLOW_W + BACKING * 2,
                  height: GLOW_H + BACKING * 2,
                }}
              />
              {/* The glow, above the track, the label and the text around it.
                  Toned down to 70% while held (softer than Figma's full strength). */}
              <div
                ref={glowRef}
                aria-hidden
                className={`pointer-events-none absolute z-[2] -translate-x-1/2 ${lit ? "bg-[#ee63fc]" : "bg-[#e390ff]"} mix-blend-overlay blur-[10px] ${slide} ${lit ? "opacity-100" : held ? "opacity-70" : "opacity-0"}`}
                style={{ left: at(p), top: GLOW_TOP, width: GLOW_W, height: GLOW_H }}
              />
              {/* Extra glow, only seen while it swells on a tick (see PULSE_BOOST). */}
              <div
                ref={boostRef}
                aria-hidden
                className={`pointer-events-none absolute z-[2] -translate-x-1/2 ${lit ? "bg-[#ee63fc]" : "bg-[#e390ff]"} mix-blend-overlay ${slide} ${shown ? "opacity-100" : "opacity-0"}`}
                style={{
                  left: at(p),
                  top: GLOW_TOP,
                  width: GLOW_W,
                  height: GLOW_H,
                  filter: "blur(10px) opacity(0)",
                }}
              />
            </>
          )}

          {/* Knob: 16px square, 1px white stroke inside, 10px white centre
              (19px with a 12px centre on the phone), centred on the track. */}
          <div
            aria-hidden
            className={`pointer-events-none absolute z-[3] -translate-x-1/2 border border-white group-has-[input:focus-visible]:shadow-[0_0_0_3px_rgba(255,255,255,0.35)] ${
              knob === 16 ? "top-[3px] size-4 p-0.5" : "top-[1.5px] size-[19px] p-[2.5px]"
            } ${slideOnly}`}
            style={{ left: at(p) }}
          >
            <div className="size-full bg-white" />
          </div>

          <input
            ref={inputRef}
            type="range"
            className="sr-only"
            min={min}
            max={top}
            step={step}
            value={value}
            aria-label={label}
            aria-valuetext={`${value}${unit}`}
            onChange={(e) => onChange(Number(e.target.value))}
          />
        </div>

        {/* Figma lays the scale out with justify-between over 1px frames, 4px in
            from each side: 1x is left-aligned, 40x right-aligned and the rest are
            centred on their frames. */}
        <div aria-hidden className="relative h-2">
          {/* Steps past the cap are struck through: on the scale, out of reach. */}
          {marks.map((m, i) =>
            // The lit label sits right on the chosen step.
            lit && m === value ? null : i === 0 ? (
              <span key={m} className={`absolute top-0 left-1 ${scale} ${m > top ? "line-through" : ""}`}>{m}{unit}</span>
            ) : i === marks.length - 1 ? (
              <span key={m} className={`absolute top-0 right-1 ${scale} ${m > top ? "line-through" : ""}`}>{m}{unit}</span>
            ) : (
              <span
                key={m}
                className={`absolute top-0 -translate-x-1/2 ${scale} ${m > top ? "line-through" : ""}`}
                style={{ left: `calc(4.5px + (100% - 9px) * ${i / segs})` }}
              >
                {m}
                {unit}
              </span>
            ),
          )}
        </div>
      </div>
    </div>
  );
}
