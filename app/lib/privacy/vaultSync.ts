import { parseAbiItem, type PublicClient } from "viem";
import { addresses } from "../config";
import { vaultAbi } from "../abis";
import { createHasher, toHex32 } from "./commitments";
import { rootOf } from "./merkle";
import { confirmNote, loadStore, replaceLeaves, type LocalNote } from "./notes";

/** Mainnet vault creation block. History scans start here. */
export const VAULT_SYNC_FROM_BLOCK = BigInt(
  import.meta.env.VITE_VAULT_FROM_BLOCK || "135588881",
);

/** Mainnet answers one event over millions of blocks. A refused window is halved and retried. */
const LOG_SPAN = 5_000_000n;
const MIN_LOG_SPAN = 2_000n;

const shieldedEvent = parseAbiItem(
  "event Shielded(bytes32 indexed commitment, uint32 indexed collateralId, uint256 amount, address indexed from)",
);
const noteInsertedEvent = parseAbiItem("event NoteInserted(bytes32 indexed commitment)");
const noteSpentEvent = parseAbiItem(
  "event NoteSpent(bytes32 indexed nullifier, bytes32 changeCommitment)",
);

type LeafHit = {
  commitment: `0x${string}`;
  blockNumber: bigint;
  logIndex: number;
};

const ZERO =
  "0x0000000000000000000000000000000000000000000000000000000000000000" as const;

function uniqLeaves(hits: LeafHit[]): `0x${string}`[] {
  hits.sort((a, b) => {
    if (a.blockNumber !== b.blockNumber) return a.blockNumber < b.blockNumber ? -1 : 1;
    return a.logIndex - b.logIndex;
  });
  const leaves: `0x${string}`[] = [];
  const seen = new Set<string>();
  for (const h of hits) {
    const key = h.commitment.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    leaves.push(h.commitment);
  }
  return leaves;
}

async function logsInRange(
  from: bigint,
  to: bigint,
  fetch: (from: bigint, to: bigint) => Promise<LeafHit[]>,
): Promise<LeafHit[]> {
  try {
    return await fetch(from, to);
  } catch (err) {
    const width = to - from + 1n;
    if (width <= MIN_LOG_SPAN) {
      try {
        return await fetch(from, to);
      } catch (retryErr) {
        const detail = retryErr instanceof Error ? retryErr.message : String(retryErr);
        throw new Error(`Vault log scan failed for blocks ${from}-${to}: ${detail}`, {
          cause: err,
        });
      }
    }
    const mid = from + (to - from) / 2n;
    const left = await logsInRange(from, mid, fetch);
    const right = await logsInRange(mid + 1n, to, fetch);
    return left.concat(right);
  }
}

async function logsInChunks(
  fromStart: bigint,
  latest: bigint,
  fetch: (from: bigint, to: bigint) => Promise<LeafHit[]>,
): Promise<LeafHit[]> {
  const hits: LeafHit[] = [];
  let from = fromStart;
  while (from <= latest) {
    const to = from + LOG_SPAN - 1n > latest ? latest : from + LOG_SPAN - 1n;
    hits.push(...(await logsInRange(from, to, fetch)));
    from = to + 1n;
  }
  return hits;
}

function applyIndices(leaves: `0x${string}`[], notes: LocalNote[]): LocalNote[] {
  const indexByCommitment = new Map(leaves.map((c, i) => [c.toLowerCase(), i]));
  return notes.map((n) => {
    const idx = indexByCommitment.get(n.commitment.toLowerCase());
    return idx === undefined ? n : { ...n, leafIndex: idx };
  });
}

async function leavesFromLogs(client: PublicClient, latest: bigint) {
  const hits = await logsInChunks(VAULT_SYNC_FROM_BLOCK, latest, async (fromBlock, toBlock) => {
    const base = { address: addresses.vault, fromBlock, toBlock } as const;
    const [shielded, inserted, spent] = await Promise.all([
      client.getLogs({ ...base, event: shieldedEvent }),
      client.getLogs({ ...base, event: noteInsertedEvent }),
      client.getLogs({ ...base, event: noteSpentEvent }),
    ]);
    const chunk: LeafHit[] = [];
    const add = (log: { blockNumber: bigint | null; logIndex: number | null }, commitment?: `0x${string}`) => {
      if (!commitment || commitment === ZERO) return;
      chunk.push({ commitment, blockNumber: log.blockNumber ?? 0n, logIndex: log.logIndex ?? 0 });
    };
    for (const log of shielded) add(log, log.args.commitment);
    for (const log of inserted) add(log, log.args.commitment);
    for (const log of spent) add(log, log.args.changeCommitment);
    return chunk;
  });
  return uniqLeaves(hits);
}

export type VaultTree = {
  leaves: `0x${string}`[];
  notes: LocalNote[];
  /** The vault root these leaves add up to. Prove against this one. */
  root: `0x${string}`;
};

let hasher: ReturnType<typeof createHasher> | null = null;

/**
 * Every vault leaf in on-chain order. A list is used, and saved, only when it
 * adds up to the vault's own root: the right length alone can hide a wrong
 * order or a leaf that was never inserted.
 *
 * `expect` is a note that was just inserted. Nodes can lag a block behind the
 * one that confirmed it, so wait until it shows up.
 */
export async function resyncVaultLeaves(client: PublicClient, expect?: `0x${string}`): Promise<VaultTree> {
  const h = await (hasher ??= createHasher());
  const wanted = expect?.toLowerCase();
  const has = (list: `0x${string}`[]) => !wanted || list.some((c) => c.toLowerCase() === wanted);
  let cause: unknown;

  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
    try {
      const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
      const vault = { address: addresses.vault, abi: vaultAbi, blockNumber } as const;
      const [next, root] = await Promise.all([
        client.readContract({ ...vault, functionName: "nextLeafIndex" }),
        client.readContract({ ...vault, functionName: "currentRoot" }),
      ]);
      const count = Number(next);
      const matches = async (list: `0x${string}`[]) =>
        list.length === count && has(list) && toHex32(await rootOf(list.map(BigInt), h)) === root.toLowerCase();

      const known = loadStore().leaves;
      let leaves: `0x${string}`[] | null = null;
      if (await matches(known)) leaves = known;
      else if (expect && (await matches([...known, expect]))) leaves = [...known, expect];
      else {
        const scanned = await leavesFromLogs(client, blockNumber);
        if (await matches(scanned)) leaves = scanned;
      }
      if (!leaves) continue;

      // Read the store again: notes may have changed while the chain answered.
      const notes = applyIndices(leaves, loadStore().notes);
      replaceLeaves(leaves, notes);
      return { leaves, notes, root };
    } catch (err) {
      cause = err;
    }
  }
  throw new Error("Couldn't match the vault's notes with the chain. Your funds are safe. Try again in a minute.", {
    cause,
  });
}

/** Finds the place of a note that was just shielded or paid out, and marks it confirmed. */
export async function appendLeafAfterInsert(
  client: PublicClient,
  commitment: `0x${string}`,
): Promise<number> {
  const { leaves } = await resyncVaultLeaves(client, commitment);
  const index = leaves.findIndex((c) => c.toLowerCase() === commitment.toLowerCase());
  confirmNote(commitment, index);
  return index;
}
