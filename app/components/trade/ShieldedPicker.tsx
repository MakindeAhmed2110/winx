import { formatUnits, parseUnits } from "viem";
import { USDG_MAX_MARGIN } from "../../lib/usdg-cap";
import type { LocalNote } from "../../lib/privacy/notes";

const SHOWN = 6;

/**
 * Shielded amounts this wallet can trade with, largest first. An order looks for
 * a note of exactly its margin (findLiveMarginNote in useTradeDesk). The opening
 * proof can also return change from a larger note, but orders don't use that yet.
 */
export function tradableNotes(notes: LocalNote[], reserved: Set<string>, address: string | undefined) {
  if (!address) return [];
  const owner = BigInt(address).toString();
  return notes
    .filter(
      (note) =>
        !note.spent &&
        !note.pending &&
        note.blinding &&
        note.blinding !== "0" &&
        BigInt(note.amount) > 0n &&
        (!note.owner || note.owner === owner) &&
        !reserved.has(note.commitment.toLowerCase()),
    )
    .sort((a, b) => (BigInt(a.amount) < BigInt(b.amount) ? 1 : -1));
}

/**
 * Private orders: pick shielded money to trade with. The order then spends that
 * note and skips the public deposit into the vault.
 */
export function ShieldedPicker({
  notes,
  reserved,
  address,
  sizeUsd,
  onPick,
  className = "",
}: {
  notes: LocalNote[];
  reserved: Set<string>;
  address: string | undefined;
  sizeUsd: string;
  /** The exact margin, and whether it only fits at 1x. An empty margin unpicks. */
  onPick: (margin: string, oneX: boolean) => void;
  className?: string;
}) {
  const list = tradableNotes(notes, reserved, address);
  // Two notes of the same size are the same choice.
  const amounts = [...new Set(list.map((note) => note.amount))].slice(0, SHOWN);
  if (amounts.length === 0) return null;

  let size = "";
  try {
    size = parseUnits(sizeUsd || "0", 6).toString();
  } catch {
    // Half-typed amount: nothing is picked.
  }
  const picked = amounts.includes(size);

  return (
    <div className={`shielded-pick ${className}`}>
      <div className="shielded-pick-row" role="group" aria-label="Trade with shielded money">
        <span>Shielded</span>
        {amounts.map((amount) => {
          const oneX = BigInt(amount) > parseUnits(String(USDG_MAX_MARGIN), 6);
          const on = amount === size;
          const dollars = Math.floor(Number(amount) / 1e4) / 100;
          return (
            <button
              key={amount}
              type="button"
              aria-pressed={on}
              className={on ? "is-on" : ""}
              onClick={() => (on ? onPick("", false) : onPick(formatUnits(BigInt(amount), 6), oneX))}
            >
              ${dollars.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              {oneX ? " at 1x" : ""}
            </button>
          );
        })}
      </div>
      <p>
        {picked
          ? "Uses this whole shielded amount, with no public deposit."
          : "Tap an amount to trade with money that's already shielded."}
      </p>
    </div>
  );
}
