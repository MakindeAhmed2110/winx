import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * One selected-tab frame shared by a whole tab list. Render it inside the
 * list: it sits under the `aria-selected` tab and, when the selection changes,
 * slides and resizes to the new tab instead of each tab drawing its own frame.
 * The list needs `position: relative`; styles are `.tab-frame` in app.css.
 */
export function TabFrame({
  active,
}: {
  /** The selected tab's id, so the frame re-measures when it changes. */
  active: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [box, setBox] = useState<{ x: number; w: number } | null>(null);
  // No transition on the first placement, so the frame doesn't slide in from 0.
  const [ready, setReady] = useState(false);

  useLayoutEffect(() => {
    const list = ref.current?.parentElement;
    if (!list) return;
    const measure = () => {
      // A hidden page (kept mounted while another route shows) measures 0.
      // Forget the box then, so showing the page places the frame without a
      // slide from the list's left edge.
      if (!list.getClientRects().length) {
        setBox(null);
        setReady(false);
        return;
      }
      const tab = list.querySelector<HTMLElement>('[aria-selected="true"]');
      if (tab) setBox({ x: tab.offsetLeft, w: tab.offsetWidth });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [active]);

  useEffect(() => {
    if (!box || ready) return;
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, [box, ready]);

  return (
    <span
      ref={ref}
      aria-hidden
      className={`tab-frame ${ready ? "is-ready" : ""}`}
      style={box ? { width: box.w, transform: `translateX(${box.x}px)` } : { display: "none" }}
    />
  );
}
