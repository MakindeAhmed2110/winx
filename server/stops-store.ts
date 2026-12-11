import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { StopBody } from "../app/lib/stops-message.ts";

export type StopPayout = {
  commitment: string;
  amount: string;
  blinding: string;
  owner: string;
};

export type StopRecord = StopBody & {
  commitment: string;
  ownerAddress: string;
  watchToken: string;
  status: "armed" | "firing" | "fired";
  lastSeen: number;
  retryAt: number;
  updatedAt: number;
  lastError?: string;
  txHash?: string;
  payout?: StopPayout;
};

type FileShape = { stops: StopRecord[] };

const filePath = path.join(process.cwd(), ".data", "stops.json");

let chain: Promise<unknown> = Promise.resolve();
/** A close left in "firing" by a restart should be tried again. Only once per process. */
let resumed = false;

function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function readAll(): Promise<StopRecord[]> {
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as FileShape;
    const stops = Array.isArray(parsed.stops) ? parsed.stops : [];
    if (!resumed) {
      let dirty = false;
      for (const stop of stops) {
        if (stop.status === "firing") {
          stop.status = "armed";
          dirty = true;
        }
      }
      if (dirty) await writeAll(stops);
      resumed = true;
    }
    return stops;
  } catch {
    return [];
  }
}

async function writeAll(stops: StopRecord[]) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify({ stops }), "utf8");
  await rm(filePath, { force: true });
  await rename(tmp, filePath);
}

export function newWatchToken() {
  return randomBytes(32).toString("hex");
}

export function listStops() {
  return locked(readAll);
}

export function saveStop(next: StopRecord) {
  return locked(async () => {
    const stops = await readAll();
    const i = stops.findIndex((s) => s.commitment === next.commitment);
    if (i >= 0) stops[i] = next;
    else stops.push(next);
    await writeAll(stops);
    return next;
  });
}

export function patchStop(commitment: string, patch: (row: StopRecord) => StopRecord | null) {
  return locked(async () => {
    const stops = await readAll();
    const i = stops.findIndex((s) => s.commitment === commitment.toLowerCase());
    if (i < 0) return null;
    const next = patch(stops[i]!);
    if (!next) stops.splice(i, 1);
    else stops[i] = next;
    await writeAll(stops);
    return next;
  });
}

export function heartbeatTokens(beats: { commitment: string; watchToken: string }[]) {
  return locked(async () => {
    const stops = await readAll();
    const unknown: string[] = [];
    const now = Date.now();
    for (const beat of beats) {
      const row = stops.find((s) => s.commitment === beat.commitment.toLowerCase());
      if (!row || row.watchToken !== beat.watchToken) {
        unknown.push(beat.commitment.toLowerCase());
        continue;
      }
      if (row.status === "armed") row.lastSeen = now;
    }
    await writeAll(stops);
    return unknown;
  });
}
