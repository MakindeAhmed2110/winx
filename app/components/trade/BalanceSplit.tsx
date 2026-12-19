import type { OneBalance } from "../../hooks/useOneBalance";
import { asUsdw } from "../../lib/currency-display";

const usd = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * The balance: everything an order here can draw on. In Private that includes
 * shielded money, so its two parts are listed under it. While one side can't be
 * read, the last visit's total stands in, dimmed, or else the side that is known.
 */
export function BalanceSplit({ money, known }: { money: OneBalance; known: boolean }) {
  const partial = money.privateUsd == null || money.publicUsd == null;
  const waiting = money.privateUsd == null && money.publicUsd == null;
  const standIn = partial ? money.lastTotal : null;
  const open = standIn ?? (waiting ? null : money.total);
  const more = partial && standIn == null ? " + …" : "";
  const show = (n: number | null) => (!known ? "—" : n == null ? "…" : `${asUsdw(usd(n))}${more}`);
  const dim = known && partial ? " opacity-60" : "";
  return (
    <div className="balance-split">
      <div className="balance-split-head">
        <span className="balance-split-key">
          <span>Balance</span>
        </span>
        <span className={`balance-split-value${dim}`}>
          {show(open == null ? null : open + (money.shieldedUsd ?? 0))}
        </span>
      </div>
      {money.shieldedUsd != null ? (
        <dl className="balance-split-rows">
          <div>
            <dt>Shielded</dt>
            <dd>{known ? asUsdw(usd(money.shieldedUsd)) : "—"}</dd>
          </div>
          <div>
            <dt>Unshielded</dt>
            <dd className={dim.trim()}>{show(open)}</dd>
          </div>
        </dl>
      ) : null}
    </div>
  );
}
