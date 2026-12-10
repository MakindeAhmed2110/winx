import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createOrderLight, GLOW_REACH, type OrderLight } from "../../lib/order-light-gl";
import { snapshot, warmSnapshot } from "../../lib/page-snapshot";

/**
 * The desktop Place order button and its light, after swipe-to-send's send
 * button: one wall clock for the whole sequence, cubic easing for every timed
 * change, a glow that follows the pointer at swipe-to-send's own rates, and
 * a spring for the rebound so it lands with weight.
 *
 *  Hover / hold   a green glow gathers round the button; held, it keeps
 *                 building.
 *  Click          the label turns to "Checking" and the button picks up a
 *                 slight colour split and shimmer while the order goes in.
 *  Success        the split grows and the button sinks a little into the
 *                 background, dimming, the content round it drawn in with
 *                 it; the panel itself (frame, background, outline) stays
 *                 exactly where it is.
 *  Rebound        it springs back a touch past rest and settles, and a ring
 *                 runs out from it across the panel, bending it as it
 *                 passes.
 *
 * All of it is drawn by one WebGL2 canvas over the order panel (see
 * order-light-gl.ts). The button and, on success, the panel's contents are
 * handed to it as pictures and the page's own copies step aside until it
 * hands back. Without WebGL2, or with reduced motion, the button keeps a
 * plain CSS glow and only its label changes.
 */

type Phase = "idle" | "working" | "suck" | "release" | "return" | "handoff";

const WORKING_LABEL = "Checking";

/** Canvas margin round the order panel, for the ring's light, CSS px. */
const MARGIN = 110;
const DPR_CAP = 1.5;
/** Clear border round the button in its picture, layout px. */
const PIC_PAD = 4;

/** Glow targets, as swipe-to-send's press value. */
const HOVER_GLOW = 0.55;
const HOLD_GLOW = 1;
const WORK_GLOW = 1;
const SUCK_GLOW = 1.5;
/** Follow rates per 60 fps frame: quick to light on hover, slower to build
    while held (swipe-to-send's 0.028), quicker to let go (its 0.1). */
const RISE_HOVER = 0.07;
const RISE_HOLD = 0.03;
const FALL = 0.1;

/** Click: label crossfade and the split coming in. */
const WORK_IN = 0.28;
/** Least time the click state shows before success. */
const MIN_WORK = 0.55;
const CHROMA_WORK = 2.2;
const CHROMA_BREATH = 0.8;
const BREATH = 1.1;
const WOBBLE = 0.7;
/** Success: the pull in, and the colour split it puts in the label alone
    (px each way), full by halfway in and held to the end of the pull; the
    click's split over the whole button is gone by then. On the rebound
    the label comes back together over LABEL_OUT s, once. */
const SUCK = 0.62;
const LABEL_SPLIT = 5;
const LABEL_OUT = 0.45;
const PEAK = 0.06;
/** The return from the pull: critically damped, so it eases back to rest
    without ever swinging past it, settled in ~0.7s. */
const SPRING_HZ = 1.7;
/** The ring: one wave run out from the button's outline at an even pace,
    RING_MAX px in RIPPLE s, at one strength until it fades over its last
    stretch. */
const RIPPLE = 1.5;
const RING_MAX = 180;
const RING_FADE = 0.4;
/** Pictures fading off over the page's own copies at the end. */
const HANDOFF = 0.2;
/** A failed order letting go of the click state. */
const RETURN = 0.3;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
/** Cubic ease-in-out, as swipe-to-send uses throughout. */
const ease = (v: number) => {
  const x = clamp01(v);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
const now = () => performance.now() / 1000;

/** The return: from 1 at rest velocity straight down to 0, never below. */
const OMEGA = 2 * Math.PI * SPRING_HZ;
const springAt = (r: number) => (1 + OMEGA * r) * Math.exp(-OMEGA * r);

/** The ring's distance out from the button's outline and its strength, u
    of the way through: an even pace, in at once, out over its last stretch. */
const ringAt = (u: number): [number, number] =>
  u >= 1 ? [0, 0] : [RING_MAX * u, clamp01(u * 10) * (1 - ease((u - (1 - RING_FADE)) / RING_FADE))];

/** Under-damped spring for the press dip on the page's own button. */
type Spring = { d: number; v: number; to: number };
const STIFF = 420;
const DAMP = 13;
function stepSpring(s: Spring, dt: number) {
  const h = 1 / 240;
  for (let left = Math.min(dt, 0.1); left > 1e-6; left -= h) {
    const k = Math.min(h, left);
    s.v += (-STIFF * (s.d - s.to) - DAMP * s.v) * k;
    s.d += s.v * k;
  }
}
const settled = (s: Spring) => Math.abs(s.d - s.to) < 0.0004 && Math.abs(s.v) < 0.004;

type Frame = {
  show: number;
  scene: number;
  chroma: number;
  label: number;
  wobble: number;
  suck: number;
  ring: [number, number];
  fade: number;
};

const restFrame = (): Frame => ({ show: 0, scene: 0, chroma: 0, label: 0, wobble: 0, suck: 0, ring: [0, 0], fade: 1 });

type Seq = {
  phase: Phase;
  t0: number;
  result: "ok" | "fail" | null;
  /** The panel picture: asked for on success. */
  snap: "none" | "pending" | "ready" | "failed";
  picture: HTMLCanvasElement | null;
  /** The panel picture is on screen in place of the panel's contents. */
  scene: boolean;
  suckAt: number;
  releaseAt: number;
  returnAt: number;
  handoffAt: number;
  /** The split when the click state ended. */
  chromaFrom: number;
  /** Label in the picture: 0 the resting label, 1 "Checking". */
  mix: number;
  swapped: boolean;
};

const idleSeq = (): Seq => ({
  phase: "idle",
  t0: 0,
  result: null,
  snap: "none",
  picture: null,
  scene: false,
  suckAt: 0,
  releaseAt: 0,
  returnAt: 0,
  handoffAt: 0,
  chromaFrom: 0,
  mix: 0,
  swapped: false,
});

type Geo = {
  /** Canvas pixels per CSS px. */
  dpr: number;
  btn: [number, number, number, number];
  pic: [number, number];
  scope: [number, number, number, number];
  /** The button's laid-out size. */
  bw: number;
  bh: number;
};

const prefersReduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

export function LensOrderButton({
  label,
  disabled,
  dim,
  ariaBusy,
  onRun,
  onRunningChange,
  className = "",
  style,
}: {
  /** Label at rest. */
  label: string;
  /** No new run can start (the running one carries on). */
  disabled: boolean;
  /** Shown at 45%, as Figma's disabled button. Ignored while running. */
  dim: boolean;
  ariaBusy?: boolean;
  /** Places the order; resolves true when it went through. */
  onRun: () => Promise<boolean>;
  /** Told when a run starts and when the button is back at rest. */
  onRunningChange?: (running: boolean) => void;
  className?: string;
  style?: CSSProperties;
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const btn = useRef<HTMLButtonElement>(null);
  const text = useRef<HTMLSpanElement>(null);
  const seq = useRef<Seq>(idleSeq());
  const dip = useRef<Spring>({ d: 0, v: 0, to: 0 });
  const light = useRef<OrderLight | null | undefined>(undefined);
  const overlay = useRef<HTMLCanvasElement | null>(null);
  const pic = useRef<HTMLCanvasElement | null>(null);
  const picKey = useRef("");
  const press = useRef(0);
  const hovered = useRef(false);
  const focused = useRef(false);
  const held = useRef(false);
  const raf = useRef(0);
  const last = useRef(0);
  /** The label in the picture: the resting label at the click, then the
      live one once it has been pulled out of sight. */
  const runLabel = useRef(label);
  const labelNow = useRef(label);
  labelNow.current = label;
  const off = useRef(disabled);
  off.current = disabled;
  const onRunning = useRef(onRunningChange);
  onRunning.current = onRunningChange;

  const scopeOf = (b: HTMLElement) => b.closest<HTMLElement>("[data-lens-scope]") ?? b.parentElement ?? b;

  useEffect(
    () => () => {
      cancelAnimationFrame(raf.current);
      const b = btn.current;
      if (b) delete scopeOf(b).dataset.lensHide;
      if (seq.current.phase !== "idle") onRunning.current?.(false);
      light.current?.dispose();
      overlay.current?.remove();
      light.current = undefined;
      overlay.current = null;
    },
    [],
  );

  /** The overlay, made on first use. Null: plain CSS instead. */
  const ensureLight = () => {
    if (light.current !== undefined) return light.current;
    if (typeof document === "undefined" || prefersReduced()) {
      light.current = null;
      return null;
    }
    const c = document.createElement("canvas");
    c.className = "order-light";
    c.setAttribute("aria-hidden", "true");
    document.body.appendChild(c);
    const l = createOrderLight(c);
    if (!l) {
      c.remove();
      light.current = null;
      return null;
    }
    overlay.current = c;
    light.current = l;
    btn.current?.setAttribute("data-gl", "");
    warmSnapshot();
    return l;
  };

  /** Places the canvas over the panel and measures the button in it. */
  const measure = (): Geo | null => {
    const b = btn.current;
    const c = overlay.current;
    if (!b || !c) return null;
    const sr = scopeOf(b).getBoundingClientRect();
    const br = b.getBoundingClientRect();
    const ox = Math.floor(sr.left - MARGIN);
    const oy = Math.floor(sr.top - MARGIN);
    const w = Math.ceil(sr.right + MARGIN) - ox;
    const h = Math.ceil(sr.bottom + MARGIN) - oy;
    const set = (k: "left" | "top" | "width" | "height", v: number) => {
      const px = `${v}px`;
      if (c.style[k] !== px) c.style[k] = px;
    };
    set("left", ox);
    set("top", oy);
    set("width", w);
    set("height", h);
    const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
    const W = Math.round(w * dpr);
    const H = Math.round(h * dpr);
    if (c.width !== W) c.width = W;
    if (c.height !== H) c.height = H;
    const bw = b.offsetWidth || br.width;
    const bh = b.offsetHeight || br.height;
    const hw = br.width / 2;
    const hh = br.height / 2;
    return {
      dpr,
      btn: [br.left + hw - ox, br.top + hh - oy, hw, hh],
      pic: [(hw * (bw + PIC_PAD * 2)) / bw, (hh * (bh + PIC_PAD * 2)) / bh],
      scope: [sr.left - ox, sr.top - oy, sr.right - ox, sr.bottom - oy],
      bw,
      bh,
    };
  };

  /** The button as the light sees it: white, with the label crossfading. */
  const paintButton = (geo: Geo, mix: number) => {
    const l = light.current;
    if (!l) return;
    const m = Math.round(clamp01(mix) * 40) / 40;
    const scale = Math.min(3, geo.dpr * 1.5);
    const key = `${geo.bw}x${geo.bh}@${scale}|${runLabel.current}|${m}`;
    if (key === picKey.current) return;
    picKey.current = key;
    const p = (pic.current ??= document.createElement("canvas"));
    const fw = geo.bw + PIC_PAD * 2;
    const fh = geo.bh + PIC_PAD * 2;
    const W = Math.round(fw * scale);
    const H = Math.round(fh * scale);
    if (p.width !== W) p.width = W;
    if (p.height !== H) p.height = H;
    const ctx = p.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.setTransform(W / fw, 0, 0, H / fh, 0, 0);
    ctx.fillStyle = "#fff";
    ctx.fillRect(PIC_PAD, PIC_PAD, geo.bw, geo.bh);
    const cs = text.current ? getComputedStyle(text.current) : null;
    ctx.font = cs ? `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}` : "600 11px Orbitron, sans-serif";
    if ("letterSpacing" in ctx) {
      const ls = cs?.letterSpacing && cs.letterSpacing !== "normal" ? cs.letterSpacing : "0px";
      (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = ls;
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "#000";
    const cap = ctx.measureText("H").actualBoundingBoxAscent || 8;
    const x = PIC_PAD + geo.bw / 2;
    const y = PIC_PAD + geo.bh / 2 + cap / 2;
    if (m < 1) {
      ctx.globalAlpha = 1 - m;
      ctx.fillText(runLabel.current.toUpperCase(), x, y);
    }
    if (m > 0) {
      ctx.globalAlpha = m;
      ctx.fillText(WORKING_LABEL.toUpperCase(), x, y);
    }
    ctx.globalAlpha = 1;
    l.setButton(p);
  };

  const setPhaseBoth = (p: Phase) => {
    seq.current.phase = p;
    setPhase(p);
  };

  /** The page's own button and panel contents back, the pictures still on top. */
  const handBack = (s: Seq, t: number) => {
    const b = btn.current;
    if (b) {
      delete b.dataset.lens;
      delete scopeOf(b).dataset.lensHide;
    }
    s.handoffAt = t;
    setPhaseBoth("handoff");
  };

  const tick = () => {
    raf.current = 0;
    const t = now();
    const dt = Math.min(0.1, Math.max(0, t - last.current));
    last.current = t;
    const s = seq.current;
    const l = light.current;
    const v = restFrame();

    const idleGlow =
      !off.current && held.current ? HOLD_GLOW : !off.current && (hovered.current || focused.current) ? HOVER_GLOW : 0;
    let glowTo = idleGlow;

    if (s.phase === "working") {
      const since = t - s.t0;
      const on = ease(since / WORK_IN);
      s.mix = on;
      v.show = 1;
      v.chroma = (CHROMA_WORK + CHROMA_BREATH * Math.sin((2 * Math.PI * since) / BREATH)) * on;
      v.wobble = WOBBLE * on;
      glowTo = WORK_GLOW + 0.08 * Math.sin((2 * Math.PI * since) / BREATH);
      if (!l) {
        // Plain button: nothing to play, back to rest once it is known.
        if (s.result && since >= WORK_IN) {
          seq.current = idleSeq();
          setPhase("idle");
          onRunning.current?.(false);
        }
      } else if (s.result === "ok" && s.snap !== "pending" && since >= MIN_WORK) {
        s.suckAt = t;
        s.chromaFrom = v.chroma;
        const b = btn.current;
        if (s.snap === "ready" && s.picture && b) {
          l.setPanel(s.picture);
          scopeOf(b).dataset.lensHide = "";
          s.scene = true;
        }
        setPhaseBoth("suck");
      } else if (s.result === "fail" && since >= WORK_IN) {
        s.returnAt = t;
        s.chromaFrom = v.chroma;
        setPhaseBoth("return");
      }
    }
    if (s.phase === "suck") {
      const u = (t - s.suckAt) / SUCK;
      v.show = 1;
      v.scene = s.scene ? 1 : 0;
      v.suck = ease(u);
      v.chroma = s.chromaFrom * (1 - ease(u * 2.5));
      v.label = LABEL_SPLIT * ease(u * 2);
      v.wobble = WOBBLE * (1 - ease(u * 2));
      glowTo = SUCK_GLOW;
      // Out of sight at the heart of the pull, the label goes back to rest.
      if (!s.swapped && v.suck > 0.85) {
        s.swapped = true;
        s.mix = 0;
        runLabel.current = labelNow.current;
      }
      if (u >= 1 + PEAK / SUCK) {
        s.releaseAt = t;
        setPhaseBoth("release");
      }
    }
    if (s.phase === "release") {
      const r = t - s.releaseAt;
      v.show = 1;
      v.scene = s.scene ? 1 : 0;
      v.suck = springAt(r);
      v.label = LABEL_SPLIT * (1 - ease(r / LABEL_OUT));
      v.ring = ringAt(r / RIPPLE);
      if (r >= RIPPLE && Math.abs(v.suck) < 0.004) {
        v.suck = 0;
        v.label = 0;
        v.ring = [0, 0];
        handBack(s, t);
      }
    }
    if (s.phase === "return") {
      const r = (t - s.returnAt) / RETURN;
      v.show = 1;
      v.chroma = s.chromaFrom * (1 - ease(r));
      s.mix = 1 - ease(r);
      if (r >= 1) {
        v.chroma = 0;
        s.mix = 0;
        handBack(s, t);
      }
    }
    if (s.phase === "handoff") {
      const r = (t - s.handoffAt) / HANDOFF;
      v.show = 1;
      v.scene = s.scene ? 1 : 0;
      v.fade = 1 - ease(r);
      if (r >= 1) {
        seq.current = idleSeq();
        setPhase("idle");
        onRunning.current?.(false);
        v.show = 0;
        v.scene = 0;
      }
    }

    // The glow follows its target at swipe-to-send's rates, the same at any frame rate.
    const rising = glowTo > press.current;
    const rate = rising ? (seq.current.phase === "idle" && glowTo > HOVER_GLOW ? RISE_HOLD : RISE_HOVER) : FALL;
    press.current += (glowTo - press.current) * (1 - Math.pow(1 - rate, dt * 60));
    if (!rising && press.current < 0.002 && glowTo === 0) press.current = 0;

    // Press dip on the page's own button; the pictures follow its box.
    const sp = dip.current;
    sp.to = held.current && seq.current.phase === "idle" && !off.current ? -0.018 : 0;
    stepSpring(sp, dt);
    const b = btn.current;
    if (b) b.style.transform = Math.abs(sp.d) < 1e-4 ? "" : `scale(${1 + sp.d})`;

    const c = overlay.current;
    const busy = seq.current.phase !== "idle";
    const lit = press.current > 0.002;
    if (l && c) {
      if (busy || lit) {
        const geo = measure();
        if (geo) {
          if (v.show > 0) paintButton(geo, s.mix);
          c.style.display = "block";
          const whole = v.scene > 0 || v.ring[1] > 0;
          const pad = GLOW_REACH + 4;
          l.draw(
            {
              time: t,
              btn: geo.btn,
              pic: geo.pic,
              scope: geo.scope,
              press: press.current,
              show: v.show,
              scene: v.scene,
              chroma: v.chroma,
              label: v.label,
              wobble: v.wobble,
              suck: v.suck,
              ring: v.ring,
              fade: v.fade,
            },
            whole
              ? undefined
              : [geo.btn[0] - geo.btn[2] - pad, geo.btn[1] - geo.btn[3] - pad, (geo.btn[2] + pad) * 2, (geo.btn[3] + pad) * 2],
          );
        }
      } else if (c.style.display !== "none") {
        l.clear();
        c.style.display = "none";
      }
    }

    if (busy || lit || glowTo > 0 || !settled(sp)) raf.current = requestAnimationFrame(tick);
  };

  const kick = () => {
    if (raf.current) return;
    last.current = now();
    raf.current = requestAnimationFrame(tick);
  };

  const run = () => {
    if (seq.current.phase !== "idle" || disabled) return;
    const t0 = now();
    const l = ensureLight();
    seq.current = { ...idleSeq(), phase: "working", t0 };
    runLabel.current = label;
    onRunning.current?.(true);
    setPhase("working");
    const b = btn.current;
    if (l && b) {
      // The picture takes the button's place in this same frame.
      b.dataset.lens = "";
      cancelAnimationFrame(raf.current);
      raf.current = 0;
      last.current = t0;
      tick();
    } else {
      kick();
    }

    const settle = (ok: boolean) => {
      const cur = seq.current;
      if (cur.phase === "idle") return;
      cur.result = ok ? "ok" : "fail";
      const scope = btn.current ? scopeOf(btn.current) : null;
      if (ok && light.current && scope) {
        // The panel as it stands now the order is in, without the button.
        cur.snap = "pending";
        const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
        void snapshot(scope, dpr, (clone) => {
          clone.style.background = "transparent";
          clone.style.boxShadow = "none";
          clone.style.backdropFilter = "none";
          clone.querySelectorAll<HTMLElement>("[data-lens-button]").forEach((el) => {
            el.style.visibility = "hidden";
          });
        }).then((picture) => {
          if (seq.current !== cur) return;
          cur.picture = picture;
          cur.snap = picture ? "ready" : "failed";
        });
      }
      kick();
    };
    onRun().then(settle, () => settle(false));
  };

  const hover = (on: boolean) => {
    hovered.current = on;
    if (on) ensureLight();
    kick();
  };
  const hold = (down: boolean) => {
    held.current = down;
    kick();
  };

  const running = phase !== "idle";
  const fallbackLit = running && light.current === null;

  return (
    <button
      ref={btn}
      type="button"
      data-lens-button=""
      data-phase={phase}
      className={`lens-btn group relative flex h-7 w-full items-center justify-center px-6 backdrop-blur-[5.4px] ${
        dim && !running ? "cursor-not-allowed opacity-45" : running ? "cursor-progress" : ""
      } ${fallbackLit ? "is-lit" : ""} ${className}`}
      style={style}
      disabled={disabled && !running}
      aria-busy={ariaBusy || running}
      aria-disabled={running || undefined}
      onPointerEnter={() => hover(true)}
      onPointerLeave={() => {
        hover(false);
        hold(false);
      }}
      onPointerDown={(e) => {
        if (e.button === 0 && !running && !disabled) hold(true);
      }}
      onPointerUp={() => hold(false)}
      onPointerCancel={() => hold(false)}
      onFocus={(e) => {
        focused.current = e.currentTarget.matches(":focus-visible");
        if (focused.current) ensureLight();
        kick();
      }}
      onBlur={() => {
        focused.current = false;
        kick();
      }}
      onClick={run}
    >
      {/* Without WebGL2 (or with reduced motion): Figma's teal glow, in CSS. */}
      <span aria-hidden className="lens-btn-glow" />
      <span aria-hidden className="lens-btn-fill" />
      <span aria-hidden className="lens-btn-inner" />
      <span
        ref={text}
        className="relative font-display text-[11px] font-semibold uppercase tracking-[0.88px] text-black [text-box:trim-both_cap_alphabetic]"
      >
        {fallbackLit ? WORKING_LABEL : label}
      </span>
    </button>
  );
}
