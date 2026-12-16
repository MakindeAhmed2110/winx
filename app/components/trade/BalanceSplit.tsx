import { useState } from "react";
import type { OneBalance } from "../../hooks/useOneBalance";

const usd = (n: number | null) =>
  n == null ? "…" : `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * The one balance: a single dollar total that opens to show where the money
 * is. Not in Figma; same type as the order form's rows.
 */
export function BalanceSplit({ money, known }: { money: OneBalance; known: boolean }) {
  const [open, setOpen] = useState(false);
  const partial = money.privateUsd == null || money.publicUsd == null;
  return (
    <div className="balance-split">
      <button
        type="button"
        className={`balance-split-head ${open ? "is-open" : ""}`}
        aria-expanded={open}
        disabled={!known}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="balance-split-key">
          <span>Balance</span>
          <img src="/icons/caret-down-20.svg" alt="" width={20} height={20} />
        </span>
        <span className="balance-split-value">{!known ? "—" : partial ? "…" : usd(money.total)}</span>
      </button>
      {open && known ? (
        <dl className="balance-split-rows">
          <div>
            <dt>In Private · USDG</dt>
            <dd>{usd(money.privateUsd)}</dd>
          </div>
          <div>
            <dt>In Public · USDC</dt>
            <dd>{usd(money.publicUsd)}</dd>
          </div>
          {money.shieldedUsd > 0 ? (
            <div>
              <dt>Shielded · not moved</dt>
              <dd>{usd(money.shieldedUsd)}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </div>
  );
}
