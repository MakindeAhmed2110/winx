import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * In-place blur morph, as on the order ticket's price field: when `morphKey`
 * changes, what was showing blurs out exactly where it was while the new
 * content blurs in over it (.blur-morph in app.css). Changes that keep the same
 * key (live price ticks) just update, with no animation.
 */
export function BlurMorph({
  morphKey,
  className = "",
  variant = "soft",
  children,
}: {
  morphKey: string;
  className?: string;
  /** soft: the price field's 4px / 240ms. stage: the Markets tab switch's 12px / 420ms. */
  variant?: "soft" | "stage";
  children: ReactNode;
}) {
  const stage = variant === "stage" ? " is-stage" : "";
  const [key, setKey] = useState(morphKey);
  const [ghost, setGhost] = useState<{ key: string; node: ReactNode } | null>(null);
  /** What the last commit showed, kept for the blur-out. */
  const last = useRef<ReactNode>(children);
  if (key !== morphKey) {
    setGhost({ key, node: last.current });
    setKey(morphKey);
  }
  useEffect(() => {
    last.current = children;
  });
  // Hidden copies (the phone list on desktop) never fire animationend, so the
  // blur-out also ends on a timer just past its 240ms.
  useEffect(() => {
    if (!ghost) return;
    const timer = window.setTimeout(() => setGhost(null), stage ? 500 : 320);
    return () => window.clearTimeout(timer);
  }, [ghost, stage]);

  return (
    <span className={`blur-morph ${className}`}>
      <span key={morphKey} className={ghost ? `blur-morph-in${stage}` : undefined}>
        {children}
      </span>
      {ghost ? (
        <span
          key={`ghost-${ghost.key}`}
          className={`blur-morph-ghost${stage}`}
          aria-hidden
          onAnimationEnd={() => setGhost(null)}
        >
          {ghost.node}
        </span>
      ) : null}
    </span>
  );
}
