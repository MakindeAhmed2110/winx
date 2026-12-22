import type { PublicClient } from "viem";
import { vaultAbi } from "../abis";
import { addresses } from "../config";
import { createHasher, toHex32 } from "./commitments";
import type { LocalNote } from "./notes";

/**
 * Shielded notes this wallet could trade with, smallest first. The list in this
 * browser also holds notes of other wallets, and ones an open limit order uses.
 * Pending ones are left out unless asked for: their shield may not have landed.
 */
export function tradableNotes(
  notes: LocalNote[],
  reserved: Set<string>,
  address: string | undefined,
  withPending = false,
): LocalNote[] {
  if (!address) return [];
  const owner = BigInt(address).toString();
  return notes
    .filter(
      (note) =>
        !note.spent &&
        (withPending || !note.pending) &&
        note.blinding &&
        note.blinding !== "0" &&
        BigInt(note.amount) > 0n &&
        (!note.owner || note.owner === owner) &&
        !reserved.has(note.commitment.toLowerCase()),
    )
    .sort((a, b) => (BigInt(a.amount) < BigInt(b.amount) ? -1 : 1));
}

/** The same notes as the money plans see them (lib/one-balance.ts). */
export const noteBits = (notes: LocalNote[], reserved: Set<string>, address: string | undefined) =>
  tradableNotes(notes, reserved, address).map((note) => ({ id: note.commitment as string, usd: Number(note.amount) / 1e6 }));

/**
 * The smallest of `notes` (as tradableNotes sorts them) that covers `margin`
 * and that the vault still holds unspent. The opening proof returns what's left
 * as a new shielded note. One proof spends one note, so notes are not combined.
 * Throws when the network doesn't answer: "don't know" must not read as "none".
 */
export async function findTradingNote(
  client: Pick<PublicClient, "readContract">,
  notes: LocalNote[],
  margin: bigint,
): Promise<LocalNote | null> {
  const enough = notes.filter((note) => BigInt(note.amount) >= margin);
  if (enough.length === 0) return null;
  const h = await createHasher();
  const owner = (note: LocalNote) => BigInt(note.owner || "0");
  for (const note of enough) {
    // The vault can't tell which note was spent, only that its nullifier was used.
    const spentAt = (scope: `0x${string}`) =>
      client.readContract({
        address: addresses.vault,
        abi: vaultAbi,
        functionName: "isSpentNullifier",
        args: [toHex32(h.noteNullifier(owner(note), BigInt(note.blinding), BigInt(scope)))],
      });
    const [live, traded, withdrawn] = await Promise.all([
      client.readContract({
        address: addresses.vault,
        abi: vaultAbi,
        functionName: "isLiveNote",
        args: [note.commitment],
      }),
      spentAt(addresses.engine),
      spentAt(addresses.vault),
    ]);
    if (live && !traded && !withdrawn) return note;
  }
  return null;
}
