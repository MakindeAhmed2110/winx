import { useEffect, useId, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { formatUsd } from "../lib/format";

/**
 * Figma popup shell, shared by the Deposit, Withdraw, Swap and Sell all
 * popups: a 403px card (350px on phones) centred over a black 60% backdrop.
 * Glass: black 22% under a purple haze, a 1px white 7% stroke and a 10px
 * blur, with 20px padding and 20px between the title, the body and the
 * actions.
 */
export function Popup({
  title,
  tag,
  busy = false,
  soft = false,
  onClose,
  children,
}: {
  title: string;
  /** Small red label beside the title (Sell all's "Warning"). */
  tag?: string;
  /** While busy, the backdrop and Escape don't close the popup. */
  busy?: boolean;
  /** Swap's haze is 10% instead of 20%. */
  soft?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const titleId = useId();

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  return createPortal(
    <div className="fig-popup" role="presentation">
      <button
        type="button"
        className="fig-popup-backdrop"
        aria-label="Close"
        tabIndex={-1}
        onClick={busy ? undefined : onClose}
      />
      <div
        className={`fig-popup-card ${soft ? "is-soft" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="fig-popup-title">
          <h2 id={titleId}>{title}</h2>
          {tag ? <span className="fig-popup-tag">{tag}</span> : null}
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** Figma info row: 20px tall, the label at 50%. */
export function PopupRow({
  label,
  tone,
  children,
}: {
  label: string;
  tone?: "up" | "down";
  children: ReactNode;
}) {
  return (
    <div className="fig-row">
      <span className="fig-row-key">
        <span>{label}</span>
      </span>
      <span className={`fig-row-value ${tone ? `is-${tone}` : ""}`}>{children}</span>
    </div>
  );
}

/**
 * Figma "Sell all popup" (502:31470): the warning, what will close, then
 * Cancel (white) and Sell all (red). Closes run one after another.
 */
export function SellAllPopup({
  count,
  pnl,
  busy,
  onCancel,
  onConfirm,
}: {
  count: number;
  pnl: number;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const up = pnl >= 0;
  return (
    <Popup title="Sell all" tag="Warning" busy={busy} onClose={onCancel}>
      <div className="fig-body">
        <div className="fig-note">
          <p>
            You&apos;re about to close all {count} open position{count === 1 ? "" : "s"} at market price.
            This can&apos;t be undone.
          </p>
          <span>Final prices may differ in fast markets.</span>
        </div>
        <div className="fig-rows">
          <PopupRow label="Positions to close">{count}</PopupRow>
          <PopupRow label="Unrealized P&L" tone={up ? "up" : "down"}>
            {`${up ? "+" : "-"}${formatUsd(Math.abs(pnl))}`}
          </PopupRow>
          <PopupRow label="Est. closing fees">$0.00</PopupRow>
        </div>
      </div>
      <div className="fig-actions">
        <button type="button" className="fig-btn" disabled={busy} onClick={onCancel}>
          <span>Cancel</span>
        </button>
        <button
          type="button"
          className="fig-btn is-danger"
          disabled={busy || count === 0}
          onClick={onConfirm}
        >
          <span>{busy ? "Closing…" : "Sell all"}</span>
        </button>
      </div>
    </Popup>
  );
}
