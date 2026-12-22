import { useEffect, useRef, useState, type PointerEvent } from "react";

/**
 * A panel size someone dragged, remembered on this device as a share of the
 * space it sits in (over 1 when that space scrolls), so it keeps its proportion on any window. Null
 * until they drag: the panel then follows the golden canon grid in app.css.
 */
export function usePersistedShare(key: string) {
  const [value, setValue] = useState<number | null>(null);
  useEffect(() => {
    try {
      const saved = Number(window.localStorage.getItem(key));
      if (saved > 0 && saved < 4) setValue(saved);
    } catch {
      // Storage blocked: stay on the grid.
    }
  }, [key]);
  const save = (next: number | null) => {
    setValue(next);
    try {
      if (next === null) window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, next.toFixed(5));
    } catch {
      // Applies for this visit even without storage.
    }
  };
  return [value, save] as const;
}

/**
 * Figma "Drag" (867:90806 horizontal, 867:91300 vertical): the 10px gap
 * between two panels, with a 16px DotsThree (or DotsThreeVertical) icon in
 * the middle. Hold and drag to resize the panel before it; double-click to put
 * it back on the golden canon grid. `axis="y"` resizes a height (drag down to grow);
 * `axis="x"` resizes the panel after the handle (drag left to grow).
 */
export function ResizeHandle({
  axis,
  measure,
  onChange,
  onReset,
  limits,
  label,
  className = "",
}: {
  axis: "x" | "y";
  /** The panel's size on screen now, in px. */
  measure: () => number;
  onChange: (px: number) => void;
  /** Double-click or Home: back to the default size. */
  onReset: () => void;
  /** [min, max] for the size, read when a drag starts. */
  limits: () => [number, number];
  label: string;
  className?: string;
}) {
  const start = useRef<{ pos: number; value: number; min: number; max: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  // Read out by screen readers; taken from the panel when the handle is focused.
  const [now, setNow] = useState<number>();
  const resize = (px: number) => {
    setNow(Math.round(px));
    onChange(px);
  };
  const reset = () => {
    onReset();
    requestAnimationFrame(() => setNow(Math.round(measure())));
  };

  useEffect(() => {
    if (!dragging) return;
    document.documentElement.classList.add(axis === "y" ? "is-resizing-y" : "is-resizing-x");
    return () => document.documentElement.classList.remove("is-resizing-y", "is-resizing-x");
  }, [dragging, axis]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const [min, max] = limits();
    start.current = { pos: axis === "y" ? e.clientY : e.clientX, value: measure(), min, max: Math.max(min, max) };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const s = start.current;
    if (!s) return;
    const delta = axis === "y" ? e.clientY - s.pos : s.pos - e.clientX;
    resize(Math.min(s.max, Math.max(s.min, s.value + delta)));
  };
  const end = () => {
    start.current = null;
    setDragging(false);
  };

  return (
    <div
      role="separator"
      aria-orientation={axis === "y" ? "horizontal" : "vertical"}
      aria-label={label}
      aria-valuenow={now}
      tabIndex={0}
      className={`resize-handle is-${axis} ${dragging ? "is-dragging" : ""} ${className}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onFocus={() => setNow(Math.round(measure()))}
      onDoubleClick={reset}
      onKeyDown={(e) => {
        // Arrow keys nudge by 16px (grow: down / left), Home resets.
        const step = e.shiftKey ? 64 : 16;
        const grow = axis === "y" ? "ArrowDown" : "ArrowLeft";
        const shrink = axis === "y" ? "ArrowUp" : "ArrowRight";
        if (e.key !== grow && e.key !== shrink && e.key !== "Home") return;
        e.preventDefault();
        if (e.key === "Home") return reset();
        const [min, max] = limits();
        resize(Math.min(Math.max(min, max), Math.max(min, measure() + (e.key === grow ? step : -step))));
      }}
    >
      <img
        src={axis === "y" ? "/icons/dots-three-16.svg" : "/icons/dots-three-vertical-16.svg"}
        alt=""
        aria-hidden
        width={16}
        height={16}
        draggable={false}
      />
    </div>
  );
}
