import type { OneBalance } from "../../hooks/useOneBalance";
import { asUsdw } from "../../lib/currency-display";

const usd = (n: number) =>
  `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * The balance: shielded and unshielded money together, with the two listed
 * under it. Orders use either, in both modes. While one side can't be
 * read, the last visit's total stands in, dimmed, or else the side that is known.
 */
export function BalanceSplit({
  money,
  known,
  panel = false,
  onUnshield,
  unshieldBusy = false,
}: {
  money: OneBalance;
  known: boolean;
  /** The desktop panel's look (Figma 1684:163156). */
  panel?: boolean;
  /** Shows Unshield beside the shielded money. */
  onUnshield?: () => void;
  unshieldBusy?: boolean;
}) {
  const partial = money.privateUsd == null || money.publicUsd == null;
  const waiting = money.privateUsd == null && money.publicUsd == null;
  const standIn = partial ? money.lastTotal : null;
  const open = standIn ?? (waiting ? null : money.total);
  const more = partial && standIn == null ? " + …" : "";
  const show = (n: number | null) => (!known ? "—" : n == null ? "…" : `${asUsdw(usd(n))}${more}`);
  const dim = known && partial ? " opacity-60" : "";
  return (
    <div className={`balance-split${panel ? " is-panel" : ""}`}>
      <div className="balance-split-head">
        <span className="balance-split-key">
          <span>{panel ? "Available" : "Balance"}</span>
        </span>
        <span className={`balance-split-value${dim}`}>
          {show(open == null ? null : open + (money.shieldedUsd ?? 0))}
        </span>
      </div>
      {/* Always both rows, so the layout never changes while money loads. */}
      <dl className="balance-split-rows">
          <div>
            <dt>Shielded</dt>
            <dd>
              {onUnshield && known && (money.shieldedUsd ?? 0) > 0 ? (
                <button
                  type="button"
                  className="balance-split-unshield"
                  disabled={unshieldBusy}
                  title="Move all your shielded money to your wallet. The blockchain will show it."
                  onClick={onUnshield}
                >
                  Unshield
                </button>
              ) : null}
              {!known ? "—" : money.shieldedUsd == null ? "…" : asUsdw(usd(money.shieldedUsd))}
            </dd>
          </div>
          <div>
            <dt>Unshielded</dt>
            <dd className={dim.trim()}>{show(open)}</dd>
          </div>
      </dl>
    </div>
  );
}
