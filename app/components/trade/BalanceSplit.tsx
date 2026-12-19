import type { OneBalance } from "../../hooks/useOneBalance";
import { asUsdw } from "../../lib/currency-display";

const usd = (n: number | null) =>
  n == null ? "…" : `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The one balance: a single dollar total. While one side can't be read, the other still shows. */
export function BalanceSplit({ money, known }: { money: OneBalance; known: boolean }) {
  const partial = money.privateUsd == null || money.publicUsd == null;
  const waiting = money.privateUsd == null && money.publicUsd == null;
  // The last visit's total stands in until both sides have answered.
  const text = !known
    ? "—"
    : partial && money.lastTotal != null
      ? asUsdw(usd(money.lastTotal))
      : waiting
        ? "…"
        : `${asUsdw(usd(money.total))}${partial ? " + …" : ""}`;
  return (
    <div className="balance-split">
      <div className="balance-split-head">
        <span className="balance-split-key">
          <span>Balance</span>
        </span>
        <span className={`balance-split-value${known && partial ? " opacity-60" : ""}`}>{text}</span>
      </div>
    </div>
  );
}
