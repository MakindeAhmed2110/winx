import { useEffect, useRef, useState } from "react";

const MOTION_KEY = "winx.reduceMotion";
const MOTION_CLASS = "winx-reduce-motion";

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
 * remembered on this device). Same glass as the other menus; closes on a
 * click outside or Escape.
 */
export function SettingsMenu({ className = "" }: { className?: string } = {}) {
  const [open, setOpen] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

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
