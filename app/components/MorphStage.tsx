import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Matches the morph keyframes and height transition in app.css (.morph-*). */
const MORPH_MS = 420;

type Layer = { id: string; node: ReactNode; leaving: boolean };

/**
 * Smart-animate container: when `id` changes, the old contents blur and fade
 * out while the new ones come into focus, and the frame's height eases from
 * the old size to the new one (the order flow's cubic-bezier(0.22, 1, 0.36, 1)).
 * Size changes within the same view (rows loading, a search) ease the same way.
 * With `animate` off (while the page is still loading in) views swap and the
 * frame resizes at once, so entering a page never plays the tab-switch morph.
 */
export function MorphStage({
  id,
  className = "",
  animate = true,
  children,
}: {
  id: string;
  className?: string;
  animate?: boolean;
  children: ReactNode;
}) {
  const [layers, setLayers] = useState<Layer[]>([{ id, node: null, leaving: false }]);
  const [height, setHeight] = useState<number | null>(null);
  const [moving, setMoving] = useState(false);
  const currentRef = useRef<HTMLDivElement>(null);
  /** What the live view showed on the last commit, kept for its blur-out. */
  const shown = useRef<ReactNode>(children);

  // A new id: the old view becomes a leaving layer (frozen as last shown)
  // before the browser paints, and the new view comes in on top of it.
  const live = layers.find((layer) => !layer.leaving);
  const switching = live?.id !== id;
  useLayoutEffect(() => {
    if (!switching) return;
    if (!animate) {
      setLayers([{ id, node: null, leaving: false }]);
      return;
    }
    setLayers((prev) => [
      ...prev
        .filter((layer) => !layer.leaving)
        .map((layer) => ({ ...layer, node: shown.current, leaving: true })),
      { id, node: null, leaving: false },
    ]);
  }, [id, switching, animate]);

  useEffect(() => {
    if (!switching) shown.current = children;
  });

  useEffect(() => {
    if (!layers.some((layer) => layer.leaving)) return;
    const timer = window.setTimeout(
      () => setLayers((prev) => prev.filter((layer) => !layer.leaving)),
      MORPH_MS,
    );
    return () => window.clearTimeout(timer);
  }, [layers]);

  // The frame follows the live view's natural height.
  useLayoutEffect(() => {
    const el = currentRef.current;
    if (!el) return;
    // A hidden page (kept mounted while another route shows) measures 0. Drop
    // the fixed height then, so showing the page again doesn't ease from 0.
    const measure = () => setHeight(el.getClientRects().length ? el.offsetHeight : null);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [live?.id]);

  // Clip while the height eases, so the old view can't spill out of the frame.
  const lastHeight = useRef<number | null>(null);
  useEffect(() => {
    if (height == null) {
      lastHeight.current = null;
      setMoving(false);
      return;
    }
    const previous = lastHeight.current;
    lastHeight.current = height;
    if (!animate || previous == null || previous === height) return;
    setMoving(true);
    const timer = window.setTimeout(() => setMoving(false), MORPH_MS);
    return () => window.clearTimeout(timer);
  }, [height, animate]);

  const morphing = layers.some((layer) => layer.leaving);

  return (
    <div
      className={`morph-stage ${moving || morphing ? "is-moving" : ""} ${className}`}
      style={height == null || !animate ? undefined : { height }}
    >
      {layers.map((layer) =>
        layer.leaving ? (
          <div key={layer.id} className="morph-layer is-leaving" aria-hidden inert>
            {layer.node}
          </div>
        ) : (
          <div
            key={layer.id}
            ref={currentRef}
            className={`morph-layer ${morphing ? "is-entering" : ""}`}
          >
            {switching ? shown.current : children}
          </div>
        ),
      )}
    </div>
  );
}
