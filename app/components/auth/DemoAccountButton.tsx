import { useEffect, useRef, useState } from "react";
import { DEMO_ADDRESS, exitDemo, resetDemo } from "../../lib/demo-account";

/** Header account button while the demo account (`?demo=1`) is on. */
export function DemoAccountButton() {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="winx-account" ref={menuRef}>
      <button
        type="button"
        className="winx-account-trigger"
        aria-expanded={open}
        aria-haspopup="menu"
        title="Demo account"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="winx-account-addr">{`${DEMO_ADDRESS.slice(0, 6)}…${DEMO_ADDRESS.slice(-4)}`}</span>
        <img src="/icons/caret-down-16.svg" alt="" width={16} height={16} />
      </button>

      {open ? (
        <div className="winx-account-menu" role="menu">
          <div className="winx-account-menu-addr" title={DEMO_ADDRESS}>
            <span>Demo account: nothing here is real</span>
            {`${DEMO_ADDRESS.slice(0, 10)}…${DEMO_ADDRESS.slice(-8)}`}
          </div>
          <button
            type="button"
            className="winx-account-disconnect"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              void resetDemo();
            }}
          >
            Reset demo account
          </button>
          <button type="button" className="winx-account-disconnect" role="menuitem" onClick={exitDemo}>
            Exit demo
          </button>
        </div>
      ) : null}
    </div>
  );
}
