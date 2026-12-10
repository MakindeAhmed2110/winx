import { useEffect, useRef, useState, type PointerEvent } from "react";

/** A number remembered on this device (layout sizes), with its default. */
export function usePersistedNumber(key: string, fallback: number) {
  const [value, setValue] = useState(fallback);
  useEffect(() => {
    try {
      const saved = Number(window.localStorage.getItem(key));
      if (Number.isFinite(saved) && saved > 0) setValue(saved);
    } catch {
      // Storage blocked: keep the default.
    }
  }, [key]);
  const save = (next: number) => {
    setValue(next);
    try {
      window.localStorage.setItem(key, String(Math.round(next * 100) / 100));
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
 * it back to its default size. `axis="y"` resizes a height (drag down to grow);
 * `axis="x"` resizes the panel after the handle (drag left to grow).
 */
export function ResizeHandle({
  axis,
  value,
  onChange,
  limits,
  fallback,
  label,
  className = "",
}: {
  axis: "x" | "y";
  value: number;
  onChange: (value: number) => void;
  /** [min, max] for the size, read when a drag starts. */
  limits: () => [number, number];
  /** Size a double-click restores. */
  fallback: number;
  label: string;
  className?: string;
}) {
  const start = useRef<{ pos: number; value: number; min: number; max: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!dragging) return;
    document.documentElement.classList.add(axis === "y" ? "is-resizing-y" : "is-resizing-x");
    return () => document.documentElement.classList.remove("is-resizing-y", "is-resizing-x");
  }, [dragging, axis]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const [min, max] = limits();
    start.current = { pos: axis === "y" ? e.clientY : e.clientX, value, min, max: Math.max(min, max) };
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const s = start.current;
    if (!s) return;
    const delta = axis === "y" ? e.clientY - s.pos : s.pos - e.clientX;
    onChange(Math.min(s.max, Math.max(s.min, s.value + delta)));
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
      aria-valuenow={Math.round(value)}
      tabIndex={0}
      className={`resize-handle is-${axis} ${dragging ? "is-dragging" : ""} ${className}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => onChange(fallback)}
      onKeyDown={(e) => {
        // Arrow keys nudge by 16px (grow: down / left), Home resets.
        const step = e.shiftKey ? 64 : 16;
        const grow = axis === "y" ? "ArrowDown" : "ArrowLeft";
        const shrink = axis === "y" ? "ArrowUp" : "ArrowRight";
        if (e.key !== grow && e.key !== shrink && e.key !== "Home") return;
        e.preventDefault();
        if (e.key === "Home") return onChange(fallback);
        const [min, max] = limits();
        onChange(Math.min(Math.max(min, max), Math.max(min, value + (e.key === grow ? step : -step))));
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
