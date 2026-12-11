import { addresses } from "../config";

function noteKey() {
  return `winx.notes.v1.${addresses.vault.toLowerCase()}`;
}

function payoutKey() {
  return `winx.payout-backup.v1.${addresses.vault.toLowerCase()}`;
}

export type NoteSpendReason = "withdraw" | "trade";

export type LocalNote = {
  commitment: `0x${string}`;
  amount: string;
  blinding: string;
  owner: string;
  leafIndex: number;
  spent: boolean;
  /** True until the vault confirms the commitment (shield/close insert). */
  pending?: boolean;
  /** How the note was spent — withdraw to wallet, or open a trade. */
  spentBy?: NoteSpendReason;
  createdAt: number;
};

export type LocalPosition = {
  commitment: `0x${string}`;
  noteCommitment: `0x${string}`;
  marketId: number;
  isLong: boolean;
  leverage: number;
  size: string;
  margin: string;
  entryPrice: string;
  posBlinding: string;
  openedAt: string;
  /** Funding index locked at open (usually 0 on this deploy). */
  fundingIndexEntry?: string;
  /** Optional private off-chain Take Profit trigger price (1e8 scaled). */
  takeProfitPrice?: string;
  /** Optional private off-chain Stop Loss trigger price (1e8 scaled). */
  stopLossPrice?: string;
  createdAt: number;
};

export type LimitOrderStatus = "open" | "filling" | "filled" | "cancelled";

export type LocalLimitOrder = {
  id: string;
  noteCommitment: `0x${string}`;
  marketId: number;
  isLong: boolean;
  leverage: number;
  margin: string;
  size: string;
  /** 1e8 oracle-scaled limit price. */
  limitPrice: string;
  /** Optional TP/SL carried onto the opened position upon fill (1e8 scaled). */
  takeProfitPrice?: string;
  stopLossPrice?: string;
  status: LimitOrderStatus;
  createdAt: number;
  filledAt?: number;
  fillPrice?: string;
  txHash?: `0x${string}`;
  positionCommitment?: `0x${string}`;
};

type Store = {
  leaves: `0x${string}`[];
  notes: LocalNote[];
  positions: LocalPosition[];
  limitOrders: LocalLimitOrder[];
};

function empty(): Store {
  return { leaves: [], notes: [], positions: [], limitOrders: [] };
}

export function loadStore(): Store {
  if (typeof window === "undefined") return empty();
  try {
    const raw = localStorage.getItem(noteKey());
    if (!raw) return empty();
    const store = { ...empty(), ...JSON.parse(raw) } as Store;
    return backfillSpentBy(store);
  } catch {
    return empty();
  }
}

/** Tag older spent notes as Trade when a local position still references them. */
function backfillSpentBy(store: Store): Store {
  const traded = new Set(
    store.positions.map((p) => p.noteCommitment.toLowerCase()),
  );
  let dirty = false;
  for (const n of store.notes) {
    if (!n.spent || n.spentBy) continue;
    if (!traded.has(n.commitment.toLowerCase())) continue;
    n.spentBy = "trade";
    dirty = true;
  }
  if (dirty) save(store);
  return store;
}

function save(store: Store) {
  localStorage.setItem(noteKey(), JSON.stringify(store));
}

export function addNote(note: LocalNote) {
  const store = loadStore();
  const exists = store.notes.some(
    (n) => n.commitment.toLowerCase() === note.commitment.toLowerCase(),
  );
  if (!exists) {
    store.notes.unshift(note); // newest / live first
    if (
      !note.pending &&
      !store.leaves.some((c) => c.toLowerCase() === note.commitment.toLowerCase())
    ) {
      store.leaves.push(note.commitment);
    }
  } else {
    const n = store.notes.find(
      (x) => x.commitment.toLowerCase() === note.commitment.toLowerCase(),
    );
    if (n) Object.assign(n, note);
  }
  save(store);
  // Durable backup so a later crash/resync can't strand a close payout.
  backupPayoutNote(note);
  return store;
}

/** Extra copy of close/open payout notes (blinding + amount) for recovery. */
export function backupPayoutNote(note: LocalNote) {
  if (typeof window === "undefined" || note.spent) return;
  try {
    const raw = localStorage.getItem(payoutKey());
    const list: LocalNote[] = raw ? (JSON.parse(raw) as LocalNote[]) : [];
    const i = list.findIndex(
      (n) => n.commitment.toLowerCase() === note.commitment.toLowerCase(),
    );
    if (i >= 0) list[i] = note;
    else list.unshift(note);
    localStorage.setItem(payoutKey(), JSON.stringify(list.slice(0, 50)));
  } catch {
    // ignore quota / private mode
  }
}

/** Re-import any backed-up live notes missing from the main store. */
export function restorePayoutBackups(): number {
  if (typeof window === "undefined") return 0;
  try {
    const raw = localStorage.getItem(payoutKey());
    if (!raw) return 0;
    const list = JSON.parse(raw) as LocalNote[];
    if (!Array.isArray(list) || list.length === 0) return 0;
    const store = loadStore();
    let added = 0;
    for (const note of list) {
      if (!note?.commitment || note.spent) continue;
      // Restored notes stay pending until hydrate confirms isLiveNote.
      const exists = store.notes.some(
        (n) => n.commitment.toLowerCase() === note.commitment.toLowerCase(),
      );
      if (exists) continue;
      store.notes.unshift({ ...note, pending: true });
      if (!store.leaves.some((c) => c.toLowerCase() === note.commitment.toLowerCase())) {
        store.leaves.push(note.commitment);
      }
      added += 1;
    }
    if (added > 0) save(store);
    return added;
  } catch {
    return 0;
  }
}

export function markNoteSpent(
  commitment: `0x${string}`,
  spentBy: NoteSpendReason = "trade",
) {
  const store = loadStore();
  const n = store.notes.find(
    (x) => x.commitment.toLowerCase() === commitment.toLowerCase(),
  );
  if (n) {
    n.spent = true;
    n.spentBy = spentBy;
  }
  save(store);
  return store;
}

export function addPosition(pos: LocalPosition) {
  const store = loadStore();
  store.positions.push(pos);
  save(store);
  return store;
}

/** Replace notes, positions, and optionally limit orders from a decrypted backup. Leaf list stays local. */
export function replaceNotesAndPositions(
  notes: LocalNote[],
  positions: LocalPosition[],
  limitOrders?: LocalLimitOrder[],
) {
  const store = loadStore();
  store.notes = notes;
  store.positions = positions;
  if (limitOrders) store.limitOrders = limitOrders;
  save(store);
  return store;
}

export function addLimitOrder(order: LocalLimitOrder) {
  const store = loadStore();
  store.limitOrders.unshift(order);
  save(store);
  return store;
}

export function updateLimitOrder(id: string, patch: Partial<LocalLimitOrder>) {
  const store = loadStore();
  const o = store.limitOrders.find((x) => x.id === id);
  if (o) Object.assign(o, patch);
  save(store);
  return store;
}

export function cancelLimitOrder(id: string) {
  return updateLimitOrder(id, { status: "cancelled" });
}

export function reservedNoteCommitments(store?: Store): Set<string> {
  const s = store ?? loadStore();
  return new Set(
    s.limitOrders
      .filter((o) => o.status === "open" || o.status === "filling")
      .map((o) => o.noteCommitment.toLowerCase()),
  );
}

export function availableLiveNotes(): LocalNote[] {
  const store = loadStore();
  const reserved = reservedNoteCommitments(store);
  return store.notes.filter(
    (n) => !n.spent && !n.pending && !reserved.has(n.commitment.toLowerCase()),
  );
}

export function removePosition(commitment: `0x${string}`) {
  const store = loadStore();
  store.positions = store.positions.filter(
    (p) => p.commitment.toLowerCase() !== commitment.toLowerCase(),
  );
  save(store);
  return store;
}

export function updatePositionTpSl(
  commitment: `0x${string}`,
  tpSl: { takeProfitPrice?: string; stopLossPrice?: string },
) {
  const store = loadStore();
  const pos = store.positions.find(
    (p) => p.commitment.toLowerCase() === commitment.toLowerCase(),
  );
  if (pos) {
    if (tpSl.takeProfitPrice) pos.takeProfitPrice = tpSl.takeProfitPrice;
    else delete pos.takeProfitPrice;
    if (tpSl.stopLossPrice) pos.stopLossPrice = tpSl.stopLossPrice;
    else delete pos.stopLossPrice;
  }
  save(store);
  return store;
}

export function liveNotes(): LocalNote[] {
  return loadStore().notes.filter((n) => !n.spent && !n.pending);
}

export function setNoteLeafIndex(commitment: `0x${string}`, leafIndex: number) {
  const store = loadStore();
  const n = store.notes.find(
    (x) => x.commitment.toLowerCase() === commitment.toLowerCase(),
  );
  if (n) n.leafIndex = leafIndex;
  save(store);
  return store;
}

export function confirmNote(commitment: `0x${string}`, leafIndex?: number) {
  const store = loadStore();
  const n = store.notes.find(
    (x) => x.commitment.toLowerCase() === commitment.toLowerCase(),
  );
  if (n) {
    n.pending = false;
    if (leafIndex != null) n.leafIndex = leafIndex;
  }
  save(store);
  return store;
}

export function dropPendingNote(commitment: `0x${string}`) {
  const store = loadStore();
  const n = store.notes.find(
    (x) => x.commitment.toLowerCase() === commitment.toLowerCase(),
  );
  if (n?.pending && !n.spent) {
    store.notes = store.notes.filter(
      (x) => x.commitment.toLowerCase() !== commitment.toLowerCase(),
    );
    save(store);
  }
  return store;
}

/** JSON blob for backup / download (notes + positions + leaf list). */
export function exportStoreJson(): string {
  const store = loadStore();
  return `${JSON.stringify(
    {
      version: 1,
      exportedAt: new Date().toISOString(),
      key: KEY,
      notes: store.notes,
      positions: store.positions,
      limitOrders: store.limitOrders,
      leaves: store.leaves,
    },
    null,
    2,
  )}\n`;
}

export function downloadNotesFile(filename?: string) {
  if (typeof window === "undefined") return;
  const blob = new Blob([exportStoreJson()], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download =
    filename ?? `winx-notes-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadSingleNote(note: LocalNote) {
  if (typeof window === "undefined") return;
  const blob = new Blob(
    [
      `${JSON.stringify(
        {
          version: 1,
          exportedAt: new Date().toISOString(),
          note,
        },
        null,
        2,
      )}\n`,
    ],
    { type: "application/json" },
  );
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `winx-note-${note.commitment.slice(2, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export function leafBigints(): bigint[] {
  return loadStore().leaves.map((c) => BigInt(c));
}

/** Replace merkle leaf list and optionally rewritten notes (e.g. after vault resync). */
export function replaceLeaves(leaves: `0x${string}`[], notes?: LocalNote[]) {
  const store = loadStore();
  store.leaves = leaves;
  if (notes) store.notes = notes;
  save(store);
  return store;
}
