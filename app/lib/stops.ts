import type { LocalNote, LocalPosition } from "./privacy/notes";
import { claimMessage, registerMessage, type StopBody } from "./stops-message";

const TOKEN_KEY = "winx.stop.tokens.v1";
const DECLINED_KEY = "winx.stop.declined.v1";

type TokenRow = { token: string; tp: string; sl: string };

export class StopSignatureDenied extends Error {
  constructor() {
    super("Stop signature was rejected");
    this.name = "StopSignatureDenied";
  }
}

type Sign = (message: string) => Promise<`0x${string}`>;

export type FiredNotice = {
  commitment: `0x${string}`;
  txHash: `0x${string}` | null;
  hasPayout: boolean;
};

export type ClaimedPayout = {
  positionCommitment: `0x${string}`;
  txHash: `0x${string}` | null;
  note: LocalNote;
};

function memory(): Storage | null {
  return typeof sessionStorage === "undefined" ? null : sessionStorage;
}

function readMap(): Record<string, TokenRow> {
  try {
    const raw = memory()?.getItem(TOKEN_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, TokenRow>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeMap(map: Record<string, TokenRow>) {
  memory()?.setItem(TOKEN_KEY, JSON.stringify(map));
}

export function remoteStopMatches(commitment: string, tp: string, sl: string) {
  const row = readMap()[commitment.toLowerCase()];
  return Boolean(row && row.tp === tp && row.sl === sl);
}

export function rememberDeclined(key: string) {
  const store = memory();
  if (!store) return;
  const cur = new Set((store.getItem(DECLINED_KEY) || "").split(",").filter(Boolean));
  cur.add(key);
  store.setItem(DECLINED_KEY, [...cur].join(","));
}

export function wasDeclined(key: string) {
  const raw = memory()?.getItem(DECLINED_KEY) || "";
  return raw.split(",").includes(key);
}

function forgetDeclined(key: string) {
  const store = memory();
  if (!store) return;
  const next = (store.getItem(DECLINED_KEY) || "").split(",").filter((k) => k && k !== key);
  store.setItem(DECLINED_KEY, next.join(","));
}

function bodyOf(pos: LocalPosition): StopBody {
  return {
    commitment: pos.commitment,
    marketId: pos.marketId,
    isLong: pos.isLong,
    leverage: pos.leverage,
    size: pos.size,
    margin: pos.margin,
    entryPrice: pos.entryPrice,
    posBlinding: pos.posBlinding,
    openedAt: pos.openedAt,
    fundingIndexEntry: pos.fundingIndexEntry || "0",
    ...(pos.takeProfitPrice ? { takeProfitPrice: pos.takeProfitPrice } : {}),
    ...(pos.stopLossPrice ? { stopLossPrice: pos.stopLossPrice } : {}),
  };
}

async function signOrDeny(sign: Sign, message: string) {
  try {
    return await sign(message);
  } catch {
    throw new StopSignatureDenied();
  }
}

export async function publishStop(address: `0x${string}`, sign: Sign, pos: LocalPosition) {
  const stop = bodyOf(pos);
  const signature = await signOrDeny(sign, registerMessage(address, stop));
  const res = await fetch("/api/stops", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address, signature, stop }),
  });
  const json = (await res.json().catch(() => ({}))) as { ok?: boolean; watchToken?: string; error?: string };
  if (!res.ok || !json.ok || !json.watchToken) {
    throw new Error(json.error || "Server did not take the stop");
  }
  const key = pos.commitment.toLowerCase();
  const map = readMap();
  map[key] = { token: json.watchToken, tp: pos.takeProfitPrice || "", sl: pos.stopLossPrice || "" };
  writeMap(map);
  forgetDeclined(`${key}|${pos.takeProfitPrice || ""}|${pos.stopLossPrice || ""}`);
}

export async function clearRemoteStop(commitment: string) {
  const key = commitment.toLowerCase();
  const row = readMap()[key];
  if (!row) return;
  try {
    const res = await fetch("/api/stops", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ commitment, watchToken: row.token }),
    });
    const json = (await res.json().catch(() => ({}))) as { deleted?: boolean; kept?: string };
    if (!json.deleted && json.kept !== "fired") return;
  } catch {
    return;
  }
  const map = readMap();
  delete map[key];
  writeMap(map);
}

export function remoteStopCommitments() {
  return Object.keys(readMap());
}

export async function heartbeatStops() {
  const beats = Object.entries(readMap()).map(([commitment, row]) => ({
    commitment,
    watchToken: row.token,
  }));
  if (beats.length === 0) return;
  try {
    const res = await fetch("/api/stops/heartbeat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ beats }),
    });
    const json = (await res.json().catch(() => ({}))) as { unknown?: string[] };
    if (!json.unknown?.length) return;
    const map = readMap();
    for (const commitment of json.unknown) delete map[commitment.toLowerCase()];
    writeMap(map);
  } catch {
    // The tab stays the closer until the next heartbeat lands.
  }
}

export async function peekFired(address: string): Promise<FiredNotice[]> {
  const res = await fetch(`/api/stops?address=${address}`);
  if (!res.ok) return [];
  const json = (await res.json().catch(() => ({}))) as { fired?: FiredNotice[] };
  return Array.isArray(json.fired) ? json.fired : [];
}

export async function claimPayouts(
  address: `0x${string}`,
  sign: Sign,
  commitments: string[],
): Promise<{ payouts: ClaimedPayout[]; ts: number; signature: `0x${string}` }> {
  const ts = Math.floor(Date.now() / 1000);
  const signature = await signOrDeny(sign, claimMessage(address, ts, commitments));
  const res = await fetch("/api/stops/claim", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address, signature, ts, commitments }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    payouts?: { positionCommitment: `0x${string}`; txHash: `0x${string}` | null; note: { commitment: string; amount: string; blinding: string; owner: string } }[];
    error?: string;
  };
  if (!res.ok || !json.payouts) throw new Error(json.error || "Could not recover the stop payout");
  return {
    ts,
    signature,
    payouts: json.payouts.map((row) => ({
      positionCommitment: row.positionCommitment,
      txHash: row.txHash,
      note: {
        commitment: row.note.commitment as `0x${string}`,
        amount: row.note.amount,
        blinding: row.note.blinding,
        owner: row.note.owner,
        leafIndex: 0,
        spent: false,
        pending: true,
        createdAt: Date.now(),
      },
    })),
  };
}

export async function ackFired(
  address: `0x${string}`,
  commitments: string[],
  proof?: { ts: number; signature: `0x${string}` },
) {
  const ts = proof?.ts ?? Math.floor(Date.now() / 1000);
  await fetch("/api/stops/ack", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      address,
      commitments,
      ts,
      ...(proof ? { signature: proof.signature } : {}),
    }),
  });
  const map = readMap();
  for (const commitment of commitments) delete map[commitment.toLowerCase()];
  writeMap(map);
}
