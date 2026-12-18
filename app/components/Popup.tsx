import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { isAddress } from "viem";
import { formatUsd } from "../lib/format";

/**
 * Figma popup shell, shared by the Deposit, Withdraw, Swap and Close all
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
  /** Small red label beside the title (e.g. a "Warning"). */
  tag?: string;
  /** While busy, the backdrop and Escape don't close the popup. */
  busy?: boolean;
  /** Deposit, Withdraw and Swap: a solid card under a 10% haze. */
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

/** Pulls the first wallet address out of pasted text (a link, a QR result, spaces). */
function findAddress(text: string) {
  return text.match(/0x[0-9a-fA-F]{40}/)?.[0] ?? text.replace(/\s+/g, "");
}

/**
 * Wallet address box for the Send windows: the whole width to type in, a
 * Paste button, and a line under it that says whether the address is whole.
 */
export function AddressField({
  value,
  onChange,
  network,
  readOnly = false,
}: {
  value: string;
  onChange: (value: string) => void;
  /** Named in the placeholder, e.g. "Robinhood Chain". */
  network: string;
  readOnly?: boolean;
}) {
  const inputId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [pasteFailed, setPasteFailed] = useState(false);
  const valid = isAddress(value);
  const status = !value
    ? pasteFailed
      ? "Press and hold in the box to paste"
      : null
    : valid
      ? null
      : !/^0x[0-9a-fA-F]*$/.test(value)
        ? "An address starts with 0x, then letters a–f and numbers"
        : value.length < 42
          ? `Incomplete: ${value.length} of 42 characters`
          : value.length > 42
            ? `Too long: ${value.length} of 42 characters`
            : "This address doesn't check out. Copy it again";

  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      setPasteFailed(false);
      onChange(findAddress(text));
    } catch {
      // Some browsers block reading the clipboard; fall back to the keyboard's paste.
      setPasteFailed(true);
      inputRef.current?.focus();
    }
  };

  return (
    <div className={`fig-address ${value && !valid ? "is-wrong" : ""} ${valid ? "is-ok" : ""}`}>
      <div className="fig-address-head">
        <label htmlFor={inputId}>Wallet address</label>
        {readOnly ? null : value ? (
          <button type="button" onClick={() => onChange("")}>
            Clear
          </button>
        ) : (
          <button type="button" onClick={() => void paste()}>
            Paste
          </button>
        )}
      </div>
      {/* A text area so a whole address wraps onto a second line and can be
          read back in full; Enter doesn't add a line. */}
      <textarea
        ref={inputRef}
        id={inputId}
        rows={value.length > 26 ? 2 : 1}
        value={value}
        readOnly={readOnly}
        onChange={(event) => onChange(findAddress(event.target.value))}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        placeholder={`0x… on ${network}`}
        spellCheck={false}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        enterKeyHint="done"
        aria-invalid={Boolean(value && !valid)}
      />
      {status ? <p className="fig-address-status">{status}</p> : null}
    </div>
  );
}

export type CloseAllItem = {
  /** Stable key (the position's commitment). */
  id: string;
  /** e.g. "BTC-PERP Long". */
  asset: string;
  /** Unrealized P&L in USD, and as a % of the margin. */
  pnl: number;
  pct: number;
};

const SKIP_WARNING_KEY = "winx.closeAll.skipWarning";
const skipWarning = () => {
  try {
    return window.localStorage.getItem(SKIP_WARNING_KEY) === "1";
  } catch {
    return false;
  }
};

const signedUsd = (n: number) => `${n >= 0 ? "+" : "-"}${formatUsd(Math.abs(n))}`;

/**
 * Figma "Close all" (929:202484) and its "Warning_Close all" (929:202681).
 * The first card picks which positions to close: the totals and the buttons
 * on the left, a tickable list on the right (all ticked to start). Close all
 * then asks for confirmation in the warning card, unless "Don't show this
 * message again" was ticked before. Cancel on the warning goes back to the
 * list. Closes run one after another.
 */
export function CloseAllPopup({
  items,
  busy,
  onCancel,
  onConfirm,
}: {
  items: CloseAllItem[];
  busy: boolean;
  onCancel: () => void;
  onConfirm: (ids: string[]) => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(() => new Set(items.map((i) => i.id)));
  const [step, setStep] = useState<"pick" | "warn">("pick");
  const [dontAsk, setDontAsk] = useState(false);
  // Positions that closed (or vanished) drop out of the selection.
  const live = items.filter((i) => picked.has(i.id));
  const count = live.length;
  const pnl = live.reduce((sum, i) => sum + i.pnl, 0);
  const allOn = count > 0 && count === items.length;
  const titleId = useId();

  const close = () => {
    if (busy) return;
    if (step === "warn") setStep("pick");
    else onCancel();
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const toggle = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleAll = () => setPicked(allOn ? new Set() : new Set(items.map((i) => i.id)));
  const confirm = () => onConfirm(live.map((i) => i.id));
  const ask = () => {
    if (count === 0) return;
    if (skipWarning()) confirm();
    else setStep("warn");
  };

  // The list's own 2px scrollbar (Figma's white thumb on a 10% rail).
  const listRef = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ top: number; size: number } | null>(null);
  /** Rows hidden above / below: those edges fade out under a gradient mask. */
  const [edges, setEdges] = useState({ above: false, below: false });
  const measure = () => {
    const el = listRef.current;
    if (!el) return;
    const above = el.scrollTop > 1;
    const below = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    setEdges((prev) => (prev.above === above && prev.below === below ? prev : { above, below }));
    if (el.scrollHeight <= el.clientHeight + 1) return setThumb(null);
    const size = el.clientHeight / el.scrollHeight;
    setThumb({ size, top: (el.scrollTop / el.scrollHeight) * 100 });
  };
  useEffect(measure, [items.length, step]);

  return createPortal(
    <div className="fig-popup" role="presentation">
      <button
        type="button"
        className="fig-popup-backdrop"
        aria-label="Close"
        tabIndex={-1}
        onClick={busy ? undefined : close}
      />
      {step === "pick" ? (
        <div className="fig-popup-card is-close-all" role="dialog" aria-modal="true" aria-labelledby={titleId}>
          <div className="close-all-main">
            <div className="fig-popup-title">
              <h2 id={titleId}>Close all</h2>
            </div>
            <div className="close-all-foot">
              <div className="close-all-sum">
                <div className="fig-rows">
                  <PopupRow label="Unrealized P&L" tone={count ? (pnl >= 0 ? "up" : "down") : undefined}>
                    {count ? signedUsd(pnl) : "—"}
                  </PopupRow>
                  <PopupRow label="Positions to close">{count}</PopupRow>
                  <PopupRow label="Est. closing fees">$0.00</PopupRow>
                </div>
                <i className="close-all-divider" aria-hidden />
              </div>
              <div className="fig-actions">
                <button type="button" className="fig-btn is-glass" disabled={busy} onClick={onCancel}>
                  <span>Cancel</span>
                </button>
                <button type="button" className="fig-btn" disabled={busy || count === 0} onClick={ask}>
                  <span>{busy ? "Closing…" : "Close all"}</span>
                </button>
              </div>
            </div>
          </div>
          <i className="close-all-split" aria-hidden />
          <div className="close-all-table">
            <label className="close-all-row is-head">
              <input
                type="checkbox"
                className="fig-check"
                checked={allOn}
                ref={(el) => {
                  if (el) el.indeterminate = count > 0 && !allOn;
                }}
                onChange={toggleAll}
                disabled={busy || items.length === 0}
                aria-label="Select all positions"
              />
              <span>{allOn ? "All assets" : "Asset"}</span>
              <span>Unrealized P&L</span>
            </label>
            <div
              className={`close-all-scroll ${edges.above ? "has-above" : ""} ${edges.below ? "has-below" : ""}`}
            >
            <div ref={listRef} className="close-all-list" onScroll={measure}>
              {items.length === 0 ? <p className="close-all-empty">No open positions.</p> : null}
              {items.map((item) => (
                <label key={item.id} className="close-all-row">
                  <input
                    type="checkbox"
                    className="fig-check"
                    checked={picked.has(item.id)}
                    onChange={() => toggle(item.id)}
                    disabled={busy}
                  />
                  <span>{item.asset}</span>
                  <span className={item.pnl >= 0 ? "is-up" : "is-down"}>
                    {`${item.pnl < 0 ? "-" : ""}${formatUsd(Math.abs(item.pnl))} (${item.pct.toFixed(1)}%)`}
                  </span>
                </label>
              ))}
            </div>
              {/* Progressive blur at the edges rows scroll under. */}
              <i className="close-all-blur is-top" aria-hidden />
              <i className="close-all-blur is-bottom" aria-hidden />
            </div>
          </div>
          <div className="close-all-rail" aria-hidden>
            {thumb ? (
              <span style={{ height: `${thumb.size * 100}%`, top: `${thumb.top}%` }} />
            ) : null}
          </div>
        </div>
      ) : (
        <div className="fig-popup-card is-close-warn" role="alertdialog" aria-modal="true" aria-labelledby={titleId}>
          <div className="close-warn-body">
            <img src="/icons/warning-circle-106.svg" alt="" aria-hidden width={106} height={106} />
            <div className="close-warn-copy" id={titleId}>
              <p>
                You&apos;re about to close {count === items.length ? "all " : ""}
                {count} open position{count === 1 ? "" : "s"} at market price. This can&apos;t be undone.
              </p>
              <p>Are you sure you&apos;d like to proceed?</p>
            </div>
          </div>
          <div className="close-warn-foot">
            <i className="close-all-divider" aria-hidden />
            <label className="close-warn-skip">
              <input
                type="checkbox"
                className="fig-check"
                checked={dontAsk}
                onChange={(e) => setDontAsk(e.target.checked)}
                disabled={busy}
              />
              <span>Don&apos;t show this message again</span>
            </label>
            <div className="fig-actions">
              <button type="button" className="fig-btn is-glass" disabled={busy} onClick={() => setStep("pick")}>
                <span>Cancel</span>
              </button>
              <button
                type="button"
                className="fig-btn"
                disabled={busy || count === 0}
                onClick={() => {
                  if (dontAsk) {
                    try {
                      window.localStorage.setItem(SKIP_WARNING_KEY, "1");
                    } catch {
                      /* private mode: ask again next time */
                    }
                  }
                  confirm();
                }}
              >
                <span>{busy ? "Closing…" : "Confirm"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
