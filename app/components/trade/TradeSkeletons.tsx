import type { CSSProperties, ReactNode } from "react";
import type { RevealPhase } from "../../lib/page-ready";

/**
 * Class for a container whose children stay invisible under a skeleton until
 * the page is ready, then fade in once (only while revealing, so the panels'
 * own animations and transitions are left alone afterwards).
 */
export const skelHost = (phase: RevealPhase) =>
  `skel-host${phase === "loading" ? "" : " is-ready"}${phase === "revealing" ? " is-revealing" : ""}`;

/** The shimmer overlay. Fades out on reveal, then leaves the DOM so the shimmer stops. */
export function SkeletonCover({ phase, children }: { phase: RevealPhase; children: ReactNode }) {
  if (phase === "done") return null;
  return (
    <div className="skel-cover" aria-hidden>
      {children}
    </div>
  );
}

/** One shimmering block. Tailwind sets its position (see .skel-bone in app.css). */
export function Bone({ className = "", style }: { className?: string; style?: CSSProperties }) {
  const positioned = className.split(" ").includes("absolute") ? "" : "relative ";
  return <span className={`skel-bone ${positioned}${className}`} style={style} />;
}

/** Figma ticker: pair and price; on desktop the stats strip beside them. */
export function TickerSkeleton() {
  return (
    <div className="flex h-full items-center justify-between gap-6">
      <div className="flex shrink-0 items-center gap-2.5">
        <Bone className="size-7 rounded-full" />
        <Bone className="h-5 w-28" />
      </div>
      <div className="flex flex-col items-end gap-1.5 lg:hidden">
        <Bone className="h-5 w-28" />
        <Bone className="h-3 w-16" />
      </div>
      <div className="hidden min-w-0 flex-1 items-center justify-end gap-[18px] overflow-hidden lg:flex">
        {[72, 64, 56, 64, 72, 96].map((w, i) => (
          <div key={i} className="flex shrink-0 flex-col gap-1.5">
            <Bone className="h-2.5 w-12" />
            <Bone className="h-3.5" style={{ width: w }} />
          </div>
        ))}
      </div>
    </div>
  );
}

const CANDLES = Array.from({ length: 34 }, (_, i) => ({
  bottom: 40 + Math.sin(i / 3.2) * 16 + Math.sin(i / 1.3) * 4,
  height: 6 + ((i * 7) % 11),
}));

/** Figma chart: candles, the price axis on the right, the date-range bar along the bottom. */
export function ChartSkeleton() {
  return (
    <div className="flex h-full w-full flex-col">
      <div className="flex min-h-0 flex-1">
        <div className="relative min-w-0 flex-1">
          {CANDLES.map((c, i) => (
            <Bone
              key={i}
              className="absolute w-[1.3%]"
              style={{ left: `${2 + i * 2.85}%`, bottom: `${c.bottom}%`, height: `${c.height}%` }}
            />
          ))}
        </div>
        <div className="flex w-16 shrink-0 flex-col justify-between py-5 pr-3 pl-2">
          {Array.from({ length: 9 }, (_, i) => (
            <Bone key={i} className="h-2.5 w-full" />
          ))}
        </div>
      </div>
      <div className="flex items-center gap-3 px-3 py-2.5">
        {Array.from({ length: 7 }, (_, i) => (
          <Bone key={i} className="h-3 w-7" />
        ))}
      </div>
    </div>
  );
}

const BOOK_ROWS = [62, 48, 70, 55, 66, 44, 58, 72, 50];

function BookRows({ flip }: { flip?: boolean }) {
  const rows = flip ? [...BOOK_ROWS].reverse() : BOOK_ROWS;
  return (
    <div className="flex flex-col gap-2.5">
      {rows.map((w, i) => (
        <div key={i} className="flex items-center gap-2.5 px-5">
          <span className="flex flex-1">
            <Bone className="h-3" style={{ width: `${w}%` }} />
          </span>
          <span className="flex flex-1">
            <Bone className="h-3" style={{ width: `${w - 12}%` }} />
          </span>
          <span className="flex flex-1 justify-end">
            <Bone className="h-3" style={{ width: `${w - 6}%` }} />
          </span>
        </div>
      ))}
    </div>
  );
}

/** Order book: sits straight on the market card (no frame of its own). */
export function BookSkeleton({ tabs = true }: { tabs?: boolean }) {
  return (
    <div className="flex h-full w-full flex-col gap-[18px] overflow-hidden p-2.5">
      {tabs ? (
        <div className="flex items-center gap-4 pb-2.5 shadow-[0_1px_0_rgba(255,255,255,0.06)]">
          <Bone className="h-3 w-20" />
          <Bone className="h-3 w-12" />
        </div>
      ) : null}
      <div className="flex items-center justify-between">
        <Bone className="h-5 w-14" />
        <Bone className="h-5 w-14" />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
        <BookRows />
        <div className="flex items-center justify-between px-5 py-2 shadow-[0_1px_0_rgba(255,255,255,0.06),0_-1px_0_rgba(255,255,255,0.06)]">
          <Bone className="h-4 w-24" />
          <Bone className="h-3 w-16" />
        </div>
        <BookRows flip />
      </div>
    </div>
  );
}

/** Phones: the Chart / Order book / Trades tab strip. */
export function PaneTabsSkeleton() {
  return (
    <div className="flex h-full items-center">
      {[38, 62, 44].map((w, i) => (
        <span key={i} className="flex flex-1 justify-center">
          <Bone className="h-2.5" style={{ width: `${w}%` }} />
        </span>
      ))}
    </div>
  );
}

const TRADE_ROWS = [58, 46, 66, 52, 70, 44, 60, 50, 64, 48, 56, 68, 42, 62, 54, 66, 46, 58];

/** Phones, Trades pane: price, size and time columns. */
export function TradesSkeleton() {
  return (
    <div className="flex h-full w-full flex-col gap-[18px] overflow-hidden p-2.5">
      <div className="flex items-center gap-2.5 px-5">
        {["Price", "Size", "Time"].map((h) => (
          <span key={h} className={`flex flex-1 ${h === "Time" ? "justify-end" : ""}`}>
            <Bone className="h-2.5 w-10" />
          </span>
        ))}
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden">
        {TRADE_ROWS.map((w, i) => (
          <div key={i} className="flex items-center gap-2.5 px-5">
            <span className="flex flex-1">
              <Bone className="h-3" style={{ width: `${w}%` }} />
            </span>
            <span className="flex flex-1">
              <Bone className="h-3" style={{ width: `${w - 14}%` }} />
            </span>
            <span className="flex flex-1 justify-end">
              <Bone className="h-3 w-12" />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

const PANEL = "bg-black/[0.82] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)]";

export function PositionsSkeleton() {
  return (
    <div className={`flex h-full min-h-[220px] w-full flex-col overflow-hidden ${PANEL}`}>
      <div className="flex items-center gap-4 px-5 py-3 shadow-[0_1px_0_rgba(255,255,255,0.08)]">
        {[64, 48, 56, 72].map((w, i) => (
          <Bone key={i} className="h-3" style={{ width: w }} />
        ))}
      </div>
      <div className="hidden items-center gap-6 px-5 py-3 lg:flex">
        {Array.from({ length: 8 }, (_, i) => (
          <Bone key={i} className="h-2.5 flex-1" />
        ))}
      </div>
      <div className="flex flex-col gap-3 px-5 py-2">
        {[0, 1, 2].map((i) => (
          <Bone key={i} className="h-9 w-full" />
        ))}
      </div>
    </div>
  );
}

export function OrderFormSkeleton() {
  return (
    <div className={`flex h-full w-full flex-col overflow-hidden py-2.5 ${PANEL}`}>
      <div className="flex items-center gap-6 px-5 py-3.5 shadow-[0_1px_0_rgba(255,255,255,0.08)]">
        <Bone className="h-3 w-14" />
        <Bone className="h-3 w-10" />
        <Bone className="h-3 w-14" />
      </div>
      <div className="flex flex-col gap-3.5 px-5 pt-4">
        <Bone className="h-11 w-full" />
        <div className="flex items-center justify-between">
          <Bone className="h-3 w-16" />
          <Bone className="h-3 w-24" />
        </div>
        <div className="flex items-center justify-between">
          <Bone className="h-3 w-24" />
          <Bone className="h-3 w-10" />
        </div>
        <Bone className="h-2 w-full" />
        <div className="flex justify-between">
          {Array.from({ length: 5 }, (_, i) => (
            <Bone key={i} className="h-2.5 w-6" />
          ))}
        </div>
        <Bone className="h-11 w-full" />
        <Bone className="h-11 w-full" />
        <div className="flex flex-col gap-2.5 pt-3 shadow-[0_-1px_0_rgba(255,255,255,0.08)]">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center justify-between">
              <Bone className="h-3 w-24" />
              <Bone className="h-3 w-20" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Phone dock: Long / Short placeholders, inside the row's own padding. */
export function DockSidesSkeleton() {
  return (
    <div className="grid h-full grid-cols-2 gap-[5px] px-1 py-[3px]">
      <Bone className="h-full" />
      <Bone className="h-full" />
    </div>
  );
}
