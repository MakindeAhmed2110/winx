import type { OneBalance } from "../../hooks/useOneBalance";
import { asUsdw } from "../../lib/currency-display";

const usd = (n: number | null) =>
  n == null ? "…" : `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The one balance: a single dollar total. */
export function BalanceSplit({ money, known }: { money: OneBalance; known: boolean }) {
  const partial = money.privateUsd == null || money.publicUsd == null;
  return (
    <div className="balance-split">
      <div className="balance-split-head">
        <span className="balance-split-key">
          <span>Balance</span>
        </span>
        <span className="balance-split-value">{!known ? "—" : partial ? "…" : asUsdw(usd(money.total))}</span>
      </div>
    </div>
  );
}
