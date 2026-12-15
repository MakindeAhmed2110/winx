import { useEffect, useState } from "react";
import { appReducesMotion } from "./SettingsMenu";

const SEEN_KEY = "winx.usdwNotice.dismissed";

/** Wait after the page is showing before it slides in. */
const SHOW_DELAY_MS = 1200;

const STEPS = [
  {
    title: "Where's $USDW?",
    coin: "usdw",
    body: "$USDW isn't ready yet. We're still building the systems around it, so it launches with an even better edge.",
  },
  {
    title: "Using $USDG for now",
    coin: "usdg",
    body: "Until $USDW is fully live, trading collateral is $USDG on Robinhood Chain. For now it pays for Private trades, up to $20 margin at 2x.",
  },
] as const;

function readDismissed(): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Figma "USDW notice" (component set 1371:1378): a two-step card pinned to the
 * bottom right of the desk. Close (×) or Close on step 2 hides it for good on
 * this device. Each step loops its own coin video (USDW, then USDG); both
 * are transparent VP9 WebM with a still poster while they load.
 */
export function UsdwNotice({ pageReady }: { pageReady: boolean }) {
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [step, setStep] = useState(0);
  // Reduce motion (OS or the app's own setting): show the still poster instead.
  const [motionOff, setMotionOff] = useState(false);

  useEffect(() => {
    // The coin video is heavy: nothing here loads until the page itself is in.
    if (!pageReady || readDismissed()) return;
    setMotionOff(
      appReducesMotion() || window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    );
    const t = window.setTimeout(() => setOpen(true), SHOW_DELAY_MS);
    return () => window.clearTimeout(t);
  }, [pageReady]);

  const dismiss = () => {
    try {
      window.localStorage.setItem(SEEN_KEY, "1");
    } catch {
      /* private mode: it just shows again next visit */
    }
    setLeaving(true);
  };

  if (!open) return null;
  const last = step === STEPS.length - 1;
  const { title, body, coin } = STEPS[step];

  return (
    <section
      role="dialog"
      aria-labelledby="usdw-notice-title"
      className={`usdw-notice ${leaving ? "is-leaving" : ""}`}
      onAnimationEnd={(e) => {
        if (leaving && e.target === e.currentTarget) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") dismiss();
      }}
    >
      {/* Keyed by coin so switching steps starts the other video fresh. */}
      <video
        key={coin}
        className="usdw-notice-coin"
        src={`/assets/${coin}-coin.webm`}
        poster={`/assets/${coin}-coin-poster.webp`}
        width={400}
        height={362}
        autoPlay={!motionOff}
        muted
        loop
        playsInline
        preload="auto"
        aria-hidden
      />

      <div className="usdw-notice-main">
        <div className="usdw-notice-top">
          <div className="usdw-notice-copy">
            <h2 id="usdw-notice-title" className="usdw-notice-title">
              {title}
            </h2>
            <p className="usdw-notice-body">{body}</p>
          </div>
          <button type="button" className="usdw-notice-x" aria-label="Close" onClick={dismiss}>
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
              <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="usdw-notice-actions">
          <button
            type="button"
            className="usdw-notice-btn usdw-notice-btn--ghost"
            onClick={() => setStep((s) => Math.max(0, s - 1))}
            style={{ visibility: step === 0 ? "hidden" : "visible" }}
            tabIndex={step === 0 ? -1 : 0}
          >
            Back
          </button>
          <div className="usdw-notice-dots" aria-label={`Step ${step + 1} of ${STEPS.length}`}>
            {STEPS.map((s, i) => (
              <span key={s.title} className={i === step ? "is-on" : ""} />
            ))}
          </div>
          <button
            type="button"
            className="usdw-notice-btn"
            onClick={() => (last ? dismiss() : setStep((s) => Math.min(STEPS.length - 1, s + 1)))}
          >
            {last ? "Close" : "Next"}
          </button>
        </div>
      </div>
    </section>
  );
}
