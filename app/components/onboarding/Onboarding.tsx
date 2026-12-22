import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type FormEvent,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { loadSourceBalances } from "../../lib/hyperliquid/funding";
import { ONBOARDING_POPUP, onboardingProgress, saveOnboardingProgress } from "../../lib/onboarding";
import { usePrivyStatus } from "../auth/privy-status";
import { SettingsMenu } from "../trade/SettingsMenu";
import { ART, Coin, Ticket } from "./OnboardingArt";
import { OnboardingAuth, type EmailLogin, type OnboardingSession } from "./OnboardingAuth";
import { useVisuals, type VisualStep } from "./useVisuals";
import "./onboarding.css";

const EMAIL = 0;
const CODE = 1;
const TRADE = 2;
const SHIELD = 3;
const VAULT = 4;
const ADD = 5;

const STEPS: VisualStep[] = [
  { vis: "butterfly", show: 1 },
  { vis: "butterfly", show: 1 },
  { vis: "butterfly", show: 0 }, // only the butterfly's smoke
  { vis: "eyes" },
  { vis: "vault" },
  { vis: "butterfly", show: 0 },
];

const CODE_LENGTH = 6;
const RESEND_SECONDS = 30;

function errorText(err: unknown) {
  const text = err instanceof Error ? err.message : String(err);
  if (/invalid.*(code|combination)|incorrect/i.test(text)) return "That code isn't right. Check it and try again.";
  if (/expired/i.test(text)) return "That code has expired. Send a new one.";
  if (/too many|rate limit/i.test(text)) return "Too many tries. Wait a minute and try again.";
  if (/invalid.*email|email.*invalid/i.test(text)) return "That email doesn't look right.";
  if (/fetch|network/i.test(text)) return "No connection. Check your internet and try again.";
  return text || "Something went wrong. Try again.";
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function Arrow() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden>
      <path d="M13.5 8h-11M7 3.5 2.5 8 7 12.5" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

function watchPopup(onChange: () => void) {
  const query = window.matchMedia(ONBOARDING_POPUP);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** The page remounts once when Privy's chunk arrives: don't pop up twice. */
let popped = false;

/**
 * The first thing a new visitor sees: sign in by email, three screens about
 * Winx, then the address to add money to. Full screen on a phone, a window
 * over the dashboard from 1024px. See lib/onboarding.ts for who gets it.
 */
export default function Onboarding({ onDone }: { onDone: () => void }) {
  const privyStatus = usePrivyStatus();
  // Kept for this tab: the page remounts once when Privy's own chunk arrives,
  // and phones may reload it while you fetch the code from your mail.
  const [saved] = useState(onboardingProgress);
  const asked = saved?.asked ?? false;
  // A code can't be checked after a reload, so that starts from the email again.
  const [step, setStep] = useState(saved?.step === CODE && !asked ? EMAIL : (saved?.step ?? EMAIL));
  const [back, setBack] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const popup = useSyncExternalStore(watchPopup, () => window.matchMedia(ONBOARDING_POPUP).matches);
  const [popIn] = useState(!popped);
  useEffect(() => {
    popped = true;
  }, []);

  const [session, setSession] = useState<OnboardingSession>({ ready: false, authenticated: false, address: undefined });
  const login = useRef<EmailLogin | null>(null);
  const onLogin = useCallback((next: EmailLogin | null) => {
    login.current = next;
  }, []);

  const go = useCallback(
    (next: number) => {
      setBack(next < step);
      setStep(next);
    },
    [step],
  );

  const finish = useCallback(() => {
    saveOnboardingProgress(null);
    setLeaving(true);
    window.setTimeout(onDone, 500);
  }, [onDone]);

  // The saved session decides where to start: someone already signed in isn't
  // new, and someone whose session ended midway has to sign in again.
  const settled = useRef(false);
  useEffect(() => {
    if (settled.current || !session.ready) return;
    settled.current = true;
    if (asked) {
      if (session.authenticated && step < TRADE) go(TRADE);
    } else if (session.authenticated && step < TRADE) finish();
    else if (!session.authenticated && step >= TRADE) go(EMAIL);
  }, [session, step, asked, go, finish]);

  /* ---------- Email and code ---------- */
  const [email, setEmail] = useState(saved?.email ?? "");
  useEffect(() => {
    if (!leaving) saveOnboardingProgress({ step, asked, email: step <= CODE ? email : "" });
  }, [step, asked, email, leaving]);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wait, setWait] = useState(0);
  const emailInput = useRef<HTMLInputElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setWait((s) => s - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [wait]);

  async function run(task: (calls: EmailLogin) => Promise<void>) {
    if (busy) return;
    if (!login.current) {
      setError("Still connecting. Try again in a moment.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await task(login.current);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const sendCode = () =>
    run(async (calls) => {
      await calls.sendCode(email.trim());
      setCode("");
      setWait(RESEND_SECONDS);
      go(CODE);
      codeInput.current?.focus({ preventScroll: true });
    });

  const verifyCode = (value: string) =>
    run(async (calls) => {
      try {
        await calls.verifyCode(value);
      } catch (err) {
        setCode("");
        throw err;
      }
      codeInput.current?.blur();
      go(TRADE);
    });

  const emailOk = /^\S+@\S+\.\S+$/.test(email.trim());
  const canContinue = !busy && (step === EMAIL ? emailOk : code.length === CODE_LENGTH);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canContinue) return;
    if (step === EMAIL) void sendCode();
    else if (step === CODE) void verifyCode(code);
  }

  function changeEmail() {
    setError(null);
    setCode("");
    go(EMAIL);
    emailInput.current?.focus({ preventScroll: true });
  }

  /* ---------- Add money ---------- */
  const { address } = session;
  const [copied, setCopied] = useState(false);
  const [showFull, setShowFull] = useState(false);
  const [received, setReceived] = useState(0);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (step !== ADD || !address) return;
    let stopped = false;
    const read = () => {
      if (document.hidden) return;
      loadSourceBalances(address)
        .then((list) => {
          if (!stopped) setReceived(list.reduce((sum, item) => sum + item.usd, 0));
        })
        .catch(() => {
          // The next read tries again.
        });
    };
    read();
    const timer = window.setInterval(read, 8_000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [step, address]);

  async function copyAddress() {
    if (!address) return;
    if (await copyText(address)) setCopied(true);
    // Copying is blocked here: show the whole address so it can be selected.
    else setShowFull(true);
  }

  /* ---------- Moving through the screens ---------- */
  const next = useCallback(() => {
    if (step >= TRADE && step < ADD) go(step + 1);
  }, [step, go]);
  const previous = useCallback(() => {
    if (step > TRADE) go(step - 1);
    else if (step === CODE && !busy) go(EMAIL);
  }, [step, busy, go]);

  // On a computer you can start typing straight away.
  useEffect(() => {
    if (popup && step === EMAIL) emailInput.current?.focus({ preventScroll: true });
    // Only as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && popup && !busy) {
        finish();
        return;
      }
      if (event.target instanceof HTMLInputElement) return;
      if (event.key === "ArrowRight") next();
      else if (event.key === "ArrowLeft") previous();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, previous, popup, busy, finish]);

  // A tap goes forward; a swipe goes either way.
  const press = useRef<{ x: number; y: number } | null>(null);
  const onControl = (target: EventTarget) =>
    target instanceof Element && target.closest("button, input, label, .settings, .o-full") !== null;
  const onPointerDown = (event: PointerEvent) => {
    const start = event.isPrimary && event.button === 0 && !onControl(event.target);
    press.current = start ? { x: event.clientX, y: event.clientY } : null;
  };
  const onPointerUp = (event: PointerEvent) => {
    const from = press.current;
    press.current = null;
    if (!from || onControl(event.target)) return;
    const dx = event.clientX - from.x;
    const dy = event.clientY - from.y;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
      if (dx < 0) next();
      else previous();
    } else if (Math.hypot(dx, dy) < 12) {
      next();
    }
  };

  /* ---------- Live backgrounds ---------- */
  const numR = useRef<HTMLParagraphElement>(null);
  const numL = useRef<HTMLParagraphElement>(null);
  const tagR = useRef<HTMLDivElement>(null);
  const tagL = useRef<HTMLDivElement>(null);
  // The eyes look left (-1) or right (1). The number on that side blurs and
  // its label reads Shielded; the other side stays clear and Unshielded.
  const onLook = useCallback((look: number) => {
    for (const [side, num, tag] of [
      [1, numR.current, tagR.current],
      [-1, numL.current, tagL.current],
    ] as const) {
      const x = Math.min(Math.max((look * side - 0.15) / 0.7, 0), 1);
      const k = x * x * (3 - 2 * x);
      num?.style.setProperty("--b", `${(9.2 * k).toFixed(2)}px`);
      tag?.classList.toggle("o-shielded", k > 0.5);
    }
  }, []);
  const { attach, ready } = useVisuals(STEPS[step], onLook);
  const [refs] = useState(() => ({
    butterfly: attach("butterfly"),
    eyes: attach("eyes"),
    vault: attach("vault"),
  }));
  // The other two load while you wait for the code, not on the first paint.
  const [loadRest, setLoadRest] = useState(step > EMAIL);
  if (step > EMAIL && !loadRest) setLoadRest(true);
  const visual = (name: VisualStep["vis"]) =>
    `o-vis${STEPS[step].vis === name ? " o-on" : ""}${ready[name] ? " o-ready" : ""}`;

  /* ---------- Fit the 412 px design to the screen ---------- */
  const device = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = device.current;
    if (!el) return;
    let scale = 1;
    let width = 0;
    const typing = () =>
      document.activeElement instanceof HTMLInputElement && el.contains(document.activeElement);
    const fit = () => {
      // Some phones shrink the page for the keyboard. Keep the layout as it was.
      if (typing() && el.clientWidth === width) return;
      width = el.clientWidth;
      scale = Math.min(width / 412, el.clientHeight / 760);
      el.style.setProperty("--s", String(scale));
      el.style.setProperty("--W", String(width / scale));
      el.style.setProperty("--H", String(el.clientHeight / scale));
    };
    // Lift the form over the on-screen keyboard.
    const lift = () => {
      const view = window.visualViewport;
      const ui = el.querySelector(".o-ui");
      const covered =
        view && ui && typing() ? ui.getBoundingClientRect().bottom - view.offsetTop - view.height : 0;
      el.style.setProperty("--lift", `${covered > 60 ? covered / scale : 0}px`);
    };
    const refit = () => {
      fit();
      lift();
    };
    refit();
    const observer = new ResizeObserver(refit);
    observer.observe(el);
    const onBlur = () => window.setTimeout(refit, 60);
    window.visualViewport?.addEventListener("resize", lift);
    window.visualViewport?.addEventListener("scroll", lift);
    el.addEventListener("focusin", lift);
    el.addEventListener("focusout", onBlur);
    return () => {
      observer.disconnect();
      window.visualViewport?.removeEventListener("resize", lift);
      window.visualViewport?.removeEventListener("scroll", lift);
      el.removeEventListener("focusin", lift);
      el.removeEventListener("focusout", onBlur);
    };
  }, []);

  const screen = (on: boolean, extra = "") => `o-screen ${extra}${on ? " o-on" : ""}${back ? " o-back" : ""}`;
  const intro = step >= TRADE && step <= VAULT;
  // Stays on its last dot while it fades out.
  const shownDot = Math.min(Math.max(step, TRADE), VAULT);
  const place = (left: number, top: number, r: string) => ({ left, top, "--r": r }) as CSSProperties;
  const pair = (d: string, transformOrigin: string) => ({ "--d": d, transformOrigin }) as CSSProperties;

  return createPortal(
    <div className={`o-modal${popIn ? " is-new" : ""}${leaving ? " is-leaving" : ""}`}>
    <main
      ref={device}
      className={`o-device${leaving ? " is-leaving" : ""}`}
      role={popup ? "dialog" : undefined}
      aria-modal={popup || undefined}
      aria-label="Welcome to Winx"
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
    >
      {privyStatus === "ready" ? <OnboardingAuth onSession={setSession} onLogin={onLogin} /> : null}

      <div className="o-poster" />
      {privyStatus !== "loading" ? (
        <iframe
          ref={refs.butterfly}
          className={visual("butterfly")}
          title=""
          tabIndex={-1}
          aria-hidden
          src="/onboarding/visuals/butterfly.html?embed&oy=-0.09&show=1"
        />
      ) : null}
      {privyStatus !== "loading" && loadRest ? (
        <>
          <iframe
            ref={refs.eyes}
            className={visual("eyes")}
            title=""
            tabIndex={-1}
            aria-hidden
            src="/onboarding/visuals/eyes.html?embed&ey=0.235&es=auto&t0=1.4"
          />
          <iframe
            ref={refs.vault}
            className={visual("vault")}
            title=""
            tabIndex={-1}
            aria-hidden
            src="/onboarding/visuals/vault.html?embed&t0=0&hold=1"
          />
        </>
      ) : null}

      <div className="o-ui">
        {/* Email and Enter code: one section, only the input changes */}
        <section
          className={screen(step <= CODE, "o-s-auth")}
          data-mode={step === EMAIL ? "email" : "code"}
          aria-label="Sign in"
        >
          <div className="o-fade" />
          <div className="o-floor" />
          <div className="o-pane">
            <form className="o-form" onSubmit={submit} noValidate>
              <h1 className="o-title o-orb o-trim">Welcome to winx</h1>
              <div className="o-fields">
                <div className="o-inputs">
                  <label className="o-field o-sat" data-field="email">
                    <input
                      ref={emailInput}
                      type="email"
                      autoComplete="email"
                      autoCapitalize="none"
                      spellCheck={false}
                      enterKeyHint="next"
                      placeholder="Your email"
                      aria-label="Your email"
                      tabIndex={step === EMAIL ? 0 : -1}
                      value={email}
                      readOnly={busy}
                      onChange={(event) => {
                        setEmail(event.target.value);
                        setError(null);
                      }}
                    />
                  </label>
                  <label className="o-field o-sat" data-field="code">
                    <input
                      ref={codeInput}
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      enterKeyHint="done"
                      placeholder="Enter code"
                      aria-label="Enter code"
                      tabIndex={step === CODE ? 0 : -1}
                      value={code}
                      readOnly={busy}
                      onChange={(event) => {
                        const value = event.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH);
                        setCode(value);
                        setError(null);
                        if (value.length === CODE_LENGTH && value !== code) void verifyCode(value);
                      }}
                    />
                  </label>
                </div>
                <button type="submit" className="o-go" disabled={!canContinue}>
                  {!busy ? "Continue" : step === EMAIL ? "Sending…" : "Checking…"}
                </button>
              </div>
            </form>
            <div className="o-under-form o-sat">
              {error ? (
                <p className="o-err" role="alert">
                  {error}
                </p>
              ) : step === CODE ? (
                <p>Code sent to {email.trim()}</p>
              ) : null}
              {step === CODE ? (
                <div className="o-links">
                  <button type="button" disabled={busy} onClick={changeEmail}>
                    Change email
                  </button>
                  <button type="button" disabled={busy || wait > 0} onClick={() => void sendCode()}>
                    {wait > 0 ? `New code in ${wait}s` : "Send a new code"}
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        </section>

        <section className={screen(step === TRADE, "o-intro")} aria-label="Trade perp markets privately">
          <div className="o-fade-bottom" />
          <div className="o-pane">
            <Ticket />
            <h2 className="o-title o-orb o-trim o-rise" style={{ top: "calc(100% - 167.19px)", width: 286.172 }}>
              Trade perp markets privately
            </h2>
          </div>
        </section>

        <section className={screen(step === SHIELD, "o-intro")} aria-label="Private trades are shielded">
          <div className="o-fade-bottom" />
          <div className="o-pane">
            <div className="o-numpair" style={pair(".35s", "278px 367px")}>
              <p ref={numR} className="o-price o-sat" style={place(207.45, 371.03, "-3.77deg")}>
                $184.50
              </p>
              <div ref={tagR} className="o-tag o-primary o-orb" style={place(349.94, 362.39, "-3.77deg")}>
                <span className="o-w-s">Shielded</span>
                <span className="o-w-u">Unshielded</span>
              </div>
            </div>
            <div className="o-numpair" style={pair(".7s", "126px 455px")}>
              <p ref={numL} className="o-price o-sat" style={place(189.73, 472.44, "13.66deg")}>
                $67.25
              </p>
              <div ref={tagL} className="o-tag o-primary o-orb" style={place(62.69, 438.93, "13.66deg")}>
                <span className="o-w-s">Shielded</span>
                <span className="o-w-u">Unshielded</span>
              </div>
            </div>
            <h2 className="o-title o-orb o-trim o-rise" style={{ top: "calc(100% - 233.4px)", width: 387.246 }}>
              Private trades are shielded and are only public when unshielded.
            </h2>
          </div>
        </section>

        <section className={screen(step === VAULT, "o-intro")} aria-label="All leveraged private trades are by our own vault">
          <div className="o-fade-bottom" />
          <div className="o-pane">
            <h2 className="o-title o-orb o-trim o-rise" style={{ top: "calc(100% - 208.58px)", width: 330.918 }}>
              All leveraged private trades are by our own vault
            </h2>
          </div>
        </section>

        <section className={screen(step === ADD, "o-s-add")} aria-label="Add money">
          <div className="o-blur" />
          <div className="o-pane">
            <Coin />
            <h2 className="o-title o-orb o-trim o-rise">Add money to get started</h2>
            {/* Winx only reads USDG on Robinhood Chain. Sent on Ethereum, it would not show up. */}
            <p className="o-sub o-orb o-rise">
              For private trading:
              <br />
              Add USDG on Robinhood Chain
            </p>
            <div className="o-form">
              <div className="o-addr o-sat">
                <label>
                  Address
                  <img className="o-addr-coin" src="/assets/usdg.png" alt="USDG" />
                </label>
                <div className={showFull ? "o-full" : undefined}>
                  <span>
                    {!address
                      ? "Creating your wallet…"
                      : showFull
                        ? address
                        : `${address.slice(0, 6)}...${address.slice(-4)}`}
                  </span>
                </div>
              </div>
              <div className="o-btns">
                <button type="button" className="o-copy" disabled={!address} onClick={() => void copyAddress()}>
                  {copied ? "Copied" : "Copy address"}
                </button>
                <button type="button" className="o-later" onClick={finish}>
                  {received > 0 ? "Start trading" : "Do it later"}
                </button>
              </div>
              {received > 0 ? (
                <p className="o-got o-sat" role="status">
                  ${received.toFixed(2)} is in your wallet
                </p>
              ) : null}
            </div>
          </div>
        </section>

        <header className={`o-header${step === ADD ? " o-up" : ""}`}>
          <span className="o-logo" role="img" aria-label="Winx Perp">
            <img className="o-mark" src={`${ART}/logo-mark.svg`} alt="" />
            <span className="o-word">
              <img src={`${ART}/logo-winx.svg`} alt="" />
              <span className="o-perp">PERP</span>
            </span>
          </span>
          {popup ? (
            <button type="button" className="o-close" aria-label="Close" disabled={busy} onClick={finish}>
              <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden>
                <path d="m3.5 3.5 9 9m0-9-9 9" stroke="currentColor" strokeWidth="1.25" />
              </svg>
            </button>
          ) : (
            <SettingsMenu />
          )}
        </header>

        {/* Screens 1 to 3: where you are, and an arrow either way. A tap anywhere also goes on. */}
        <p className={`o-hint o-sat${intro ? " o-on" : ""}`}>{popup ? "Click to continue" : "Touch screen to continue"}</p>
        <nav className={`o-pager${intro ? " o-on" : ""}`} aria-label="Introduction" inert={!intro}>
          <button type="button" className="o-arrow" aria-label="Back" disabled={step <= TRADE} onClick={previous}>
            <Arrow />
          </button>
          {[TRADE, SHIELD, VAULT].map((target, i) => (
            <button
              key={target}
              type="button"
              className={`o-dot${shownDot === target ? " o-on" : ""}`}
              aria-label={`Screen ${i + 1} of 3`}
              aria-current={shownDot === target ? "step" : undefined}
              onClick={() => go(target)}
            >
              <span>
                <b>{i + 1}</b>
              </span>
            </button>
          ))}
          <button type="button" className="o-arrow o-forward" aria-label="Next" onClick={next}>
            <Arrow />
          </button>
        </nav>
      </div>
    </main>
    </div>,
    document.body,
  );
}
