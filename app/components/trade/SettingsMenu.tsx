import { useEffect, useRef, useState } from "react";
import { demoActive, exitDemo } from "../../lib/demo-account";

const MOTION_KEY = "winx.reduceMotion";
const MOTION_CLASS = "winx-reduce-motion";
const GITHUB_URL = "https://github.com/MakindeAhmed2110/winx";

function readMotion(): boolean {
  try {
    return window.localStorage.getItem(MOTION_KEY) === "1";
  } catch {
    return false;
  }
}

/** True when the app's own Reduce motion setting is on (html.winx-reduce-motion). */
export function appReducesMotion(): boolean {
  return typeof document !== "undefined" && document.documentElement.classList.contains(MOTION_CLASS);
}

/**
 * The header gear's dropdown: Reduce motion (stops the app's animations,
 * remembered on this device), the demo account switch on the dev server, and
 * a link to the code. Same glass as the other menus; closes on a click
 * outside or Escape.
 */
export function SettingsMenu({ className = "" }: { className?: string } = {}) {
  const [open, setOpen] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const dev = import.meta.env.DEV;
  const demo = demoActive();

  // Apply the saved setting on load (the header is on every app page).
  useEffect(() => {
    const saved = readMotion();
    setReduceMotion(saved);
    document.documentElement.classList.toggle(MOTION_CLASS, saved);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const toggleMotion = () => {
    const next = !reduceMotion;
    setReduceMotion(next);
    document.documentElement.classList.toggle(MOTION_CLASS, next);
    try {
      window.localStorage.setItem(MOTION_KEY, next ? "1" : "0");
    } catch {
      // Applies for this visit even without storage.
    }
  };

  const toggleDemo = () => {
    if (demo) {
      exitDemo();
      return;
    }
    const url = new URL(window.location.href);
    url.searchParams.set("demo", "1");
    window.location.assign(url.toString());
  };

  return (
    <div ref={rootRef} className={`settings ${className}`}>
      <button
        type="button"
        className={`trade-settings-btn ${open ? "is-open" : ""}`}
        aria-label="Settings"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <img src="/logo/gear.svg" alt="" width={16} height={16} />
      </button>

      <div className={`settings-menu ${open ? "is-open" : ""}`} role="menu" aria-label="Settings">
        <p className="settings-heading">Preferences</p>
        <SettingSwitch
          label="Reduce motion"
          hint="Turns off the app's animations"
          on={reduceMotion}
          onToggle={toggleMotion}
          tabbable={open}
        />
        {dev ? (
          <>
            <p className="settings-heading">Developer</p>
            <SettingSwitch
              label="Demo account"
              hint="A pretend account; nothing is sent"
              on={demo}
              onToggle={toggleDemo}
              tabbable={open}
            />
          </>
        ) : null}
        <div className="settings-divider" aria-hidden />
        <a
          className="settings-item"
          role="menuitem"
          href={GITHUB_URL}
          target="_blank"
          rel="noreferrer"
          tabIndex={open ? 0 : -1}
          onClick={() => setOpen(false)}
        >
          <span>GitHub</span>
          <span aria-hidden>↗</span>
        </a>
      </div>
    </div>
  );
}

function SettingSwitch({
  label,
  hint,
  on,
  onToggle,
  tabbable,
}: {
  label: string;
  hint: string;
  on: boolean;
  onToggle: () => void;
  tabbable: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={on}
      tabIndex={tabbable ? 0 : -1}
      className="settings-item"
      onClick={onToggle}
    >
      <span className="settings-item-text">
        <span>{label}</span>
        <small>{hint}</small>
      </span>
      <span className={`settings-switch ${on ? "is-on" : ""}`} aria-hidden>
        <i />
      </span>
    </button>
  );
}
