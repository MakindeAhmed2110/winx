import type { PublicClient } from "viem";
import { engineAbi } from "../abis";
import { addresses } from "../config";
import { backupAuthMessage, backupKeyMessage, isMainnetScope } from "./backup-auth";
import {
  loadStore,
  replaceNotesAndPositions,
  type LocalLimitOrder,
  type LocalNote,
  type LocalPosition,
} from "./notes";

type SignMessage = (message: string) => Promise<`0x${string}`>;

type RemoteBackup = {
  version: number;
  nonce: string;
  ciphertext: string;
};

export type BackupSyncResult = {
  uploaded: boolean;
  restored: boolean;
  skipped: boolean;
};

const keys = new Map<string, CryptoKey>();

function backupScope() {
  return addresses.vault.toLowerCase();
}
let queue: Promise<unknown> = Promise.resolve();

export class BackupSignatureDenied extends Error {
  constructor() {
    super("Backup signature was rejected");
    this.name = "BackupSignatureDenied";
  }
}

function bytesToB64(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function b64ToBytes(value: string) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: `0x${string}`) {
  const bytes = new Uint8Array((hex.length - 2) / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(2 + i * 2, 4 + i * 2), 16);
  }
  return bytes;
}

function importKey(raw: ArrayBuffer) {
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/**
 * The backup key is derived from one wallet signature. It is kept in this
 * browser (next to the notes it protects, which already live in
 * localStorage) so the wallet is asked once per wallet, not on every visit.
 */
const KEY_STORE = "winx.backupKey.v1:";

function savedKey(id: string): Uint8Array | null {
  try {
    const value = window.localStorage.getItem(KEY_STORE + id);
    return value ? b64ToBytes(value) : null;
  } catch {
    return null;
  }
}

function saveKey(id: string, raw: ArrayBuffer) {
  try {
    window.localStorage.setItem(KEY_STORE + id, bytesToB64(new Uint8Array(raw)));
  } catch {
    // Storage blocked: the wallet is asked again next visit.
  }
}

async function keyFor(address: string, signMessage: SignMessage, scope: string) {
  const id = `${address.toLowerCase()}:${scope}`;
  const cached = keys.get(id);
  if (cached) return cached;
  const stored = savedKey(id);
  if (stored) {
    const key = await importKey(stored.buffer as ArrayBuffer);
    keys.set(id, key);
    return key;
  }
  let signature: `0x${string}`;
  try {
    signature = await signMessage(backupKeyMessage(scope));
  } catch {
    throw new BackupSignatureDenied();
  }
  const raw = await crypto.subtle.digest("SHA-256", hexToBytes(signature));
  saveKey(id, raw);
  const key = await importKey(raw);
  keys.set(id, key);
  return key;
}

async function encrypt(
  key: CryptoKey,
  notes: LocalNote[],
  positions: LocalPosition[],
  limitOrders: LocalLimitOrder[],
) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify({ notes, positions, limitOrders }));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  return { nonce: bytesToB64(iv), ciphertext: bytesToB64(cipher) };
}

async function decrypt(key: CryptoKey, nonce: string, ciphertext: string) {
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64ToBytes(nonce) },
    key,
    b64ToBytes(ciphertext),
  );
  const parsed = JSON.parse(new TextDecoder().decode(plain)) as {
    notes?: LocalNote[];
    positions?: LocalPosition[];
    limitOrders?: LocalLimitOrder[];
  };
  return {
    notes: Array.isArray(parsed.notes) ? parsed.notes : [],
    positions: Array.isArray(parsed.positions) ? parsed.positions : [],
    limitOrders: Array.isArray(parsed.limitOrders) ? parsed.limitOrders : [],
  };
}

function unionNotes(local: LocalNote[], remote: LocalNote[]) {
  const map = new Map<string, LocalNote>();
  for (const note of remote) {
    if (!note?.commitment) continue;
    map.set(note.commitment.toLowerCase(), { ...note });
  }
  for (const note of local) {
    if (!note?.commitment) continue;
    const key = note.commitment.toLowerCase();
    const prev = map.get(key);
    if (!prev) {
      map.set(key, { ...note });
      continue;
    }
    map.set(key, {
      ...prev,
      ...note,
      spent: prev.spent || note.spent,
      spentBy: prev.spentBy || note.spentBy,
    });
  }
  return [...map.values()];
}

function unionPositions(local: LocalPosition[], remote: LocalPosition[]) {
  const map = new Map<string, LocalPosition>();
  for (const position of remote) {
    if (!position?.commitment) continue;
    map.set(position.commitment.toLowerCase(), { ...position });
  }
  for (const position of local) {
    if (!position?.commitment) continue;
    map.set(position.commitment.toLowerCase(), { ...position });
  }
  return [...map.values()];
}

async function dropClosed(positions: LocalPosition[], publicClient: PublicClient) {
  const open: LocalPosition[] = [];
  for (const position of positions) {
    try {
      const stillOpen = await publicClient.readContract({
        address: addresses.engine,
        abi: engineAbi,
        functionName: "positions",
        args: [position.commitment],
      });
      if (stillOpen) open.push(position);
    } catch {
      open.push(position);
    }
  }
  return open;
}

function unionLimitOrders(local: LocalLimitOrder[], remote: LocalLimitOrder[]) {
  const rank = (s: LocalLimitOrder["status"]) =>
    s === "filled" ? 3 : s === "cancelled" ? 2 : s === "filling" ? 1 : 0;
  const map = new Map<string, LocalLimitOrder>();
  for (const order of remote) {
    if (!order?.id) continue;
    map.set(order.id, { ...order });
  }
  for (const order of local) {
    if (!order?.id) continue;
    const prev = map.get(order.id);
    if (!prev || rank(order.status) >= rank(prev.status)) {
      map.set(order.id, { ...prev, ...order });
    }
  }
  return [...map.values()].sort((a, b) => b.createdAt - a.createdAt);
}

function sameRecords(
  a: { notes: LocalNote[]; positions: LocalPosition[]; limitOrders: LocalLimitOrder[] },
  b: { notes: LocalNote[]; positions: LocalPosition[]; limitOrders: LocalLimitOrder[] },
) {
  const pack = (records: {
    notes: LocalNote[];
    positions: LocalPosition[];
    limitOrders: LocalLimitOrder[];
  }) =>
    JSON.stringify({
      notes: [...records.notes].sort((x, y) => x.commitment.localeCompare(y.commitment)),
      positions: [...records.positions].sort((x, y) => x.commitment.localeCompare(y.commitment)),
      limitOrders: [...records.limitOrders].sort((x, y) => x.id.localeCompare(y.id)),
    });
  return pack(a) === pack(b);
}

async function fetchRemote(address: string, scope: string): Promise<RemoteBackup | "unconfigured"> {
  const scopeQuery = isMainnetScope(scope) ? `&scope=${scope}` : "";
  const res = await fetch(`/api/backup?address=${address}${scopeQuery}`);
  if (res.status === 503) return "unconfigured";
  if (!res.ok) throw new Error("Could not read the backup");
  return (await res.json()) as RemoteBackup;
}

async function syncOnce(args: {
  address: `0x${string}`;
  signMessage: SignMessage;
  publicClient: PublicClient;
  externalAddress?: `0x${string}`;
}): Promise<BackupSyncResult> {
  const scope = backupScope();
  const remote = await fetchRemote(args.address, scope);
  if (remote === "unconfigured") return { uploaded: false, restored: false, skipped: true };

  const key = await keyFor(args.address, args.signMessage, scope);
  const local = loadStore();
  const remoteRecords =
    remote.version > 0 && remote.ciphertext
      ? await decrypt(key, remote.nonce, remote.ciphertext)
      : {
          notes: [] as LocalNote[],
          positions: [] as LocalPosition[],
          limitOrders: [] as LocalLimitOrder[],
        };

  const notes = unionNotes(local.notes, remoteRecords.notes);
  const positions = await dropClosed(
    unionPositions(local.positions, remoteRecords.positions),
    args.publicClient,
  );
  const limitOrders = unionLimitOrders(local.limitOrders, remoteRecords.limitOrders);
  const merged = { notes, positions, limitOrders };
  const restored = !sameRecords(
    { notes: local.notes, positions: local.positions, limitOrders: local.limitOrders },
    merged,
  );
  if (restored) replaceNotesAndPositions(notes, positions, limitOrders);

  if (remote.version > 0 && sameRecords(remoteRecords, merged)) {
    return { uploaded: false, restored, skipped: false };
  }
  if (notes.length === 0 && positions.length === 0 && limitOrders.length === 0) {
    return { uploaded: false, restored, skipped: false };
  }

  const packed = await encrypt(key, notes, positions, limitOrders);
  const version = remote.version + 1;
  const digest = await sha256Hex(packed.ciphertext);
  let signature: `0x${string}`;
  try {
    signature = await args.signMessage(backupAuthMessage(args.address, version, digest, scope));
  } catch {
    throw new BackupSignatureDenied();
  }
  const res = await fetch("/api/backup", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      address: args.address,
      scope,
      externalAddress: args.externalAddress,
      version,
      nonce: packed.nonce,
      ciphertext: packed.ciphertext,
      signature,
    }),
  });
  if (res.status === 409) throw new Error("retry");
  if (!res.ok) throw new Error("Could not save the backup");
  return { uploaded: true, restored, skipped: false };
}

export function syncPrivateBackup(args: {
  address: `0x${string}`;
  signMessage: SignMessage;
  publicClient: PublicClient;
  externalAddress?: `0x${string}`;
}) {
  const run = queue.then(async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await syncOnce(args);
      } catch (err) {
        if (err instanceof Error && err.message === "retry") continue;
        throw err;
      }
    }
    throw new Error("Could not save the backup");
  });
  queue = run.catch(() => undefined);
  return run;
}
