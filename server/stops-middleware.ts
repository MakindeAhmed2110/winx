import type { IncomingMessage, ServerResponse } from "node:http";
import { isAddress, recoverMessageAddress } from "viem";
import { claimMessage, registerMessage, type StopBody } from "../app/lib/stops-message.ts";
import { startStopWatcher } from "./stops-watch.ts";
import {
  heartbeatTokens,
  listStops,
  newWatchToken,
  patchStop,
  saveStop,
  type StopRecord,
} from "./stops-store.ts";

const DEC = /^(0|[1-9]\d*)$/;
const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const FRESH_S = 120;

function json(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function stopsPath(url: string | undefined) {
  return (url || "").split("?")[0];
}

export function isStopsPath(url: string | undefined) {
  const path = stopsPath(url);
  return path === "/api/stops" || path.startsWith("/api/stops/");
}

function queryAddress(url: string | undefined) {
  const q = (url || "").includes("?") ? (url || "").slice((url || "").indexOf("?") + 1) : "";
  return new URLSearchParams(q).get("address") || "";
}

function asStop(raw: unknown): StopBody | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  const commitment = typeof s.commitment === "string" ? s.commitment : "";
  if (!HEX32.test(commitment)) return null;
  const marketId = Number(s.marketId);
  const leverage = Number(s.leverage);
  if (!Number.isInteger(marketId) || marketId < 1 || marketId > 64) return null;
  if (!Number.isInteger(leverage) || leverage < 1 || leverage > 200) return null;
  if (typeof s.isLong !== "boolean") return null;
  const nums: Record<string, string> = {};
  for (const key of ["size", "margin", "entryPrice", "posBlinding", "openedAt"] as const) {
    const value = s[key];
    if (typeof value !== "string" || !DEC.test(value) || value.length > 80) return null;
    nums[key] = value;
  }
  if (nums.posBlinding === "0") return null;
  const funding = typeof s.fundingIndexEntry === "string" && s.fundingIndexEntry ? s.fundingIndexEntry : "0";
  if (!DEC.test(funding) || funding.length > 80) return null;
  const tp = typeof s.takeProfitPrice === "string" ? s.takeProfitPrice : "";
  const sl = typeof s.stopLossPrice === "string" ? s.stopLossPrice : "";
  if ((tp && !DEC.test(tp)) || (sl && !DEC.test(sl))) return null;
  if (!tp && !sl) return null;
  return {
    commitment: commitment.toLowerCase() as `0x${string}`,
    marketId,
    isLong: s.isLong,
    leverage,
    size: nums.size!,
    margin: nums.margin!,
    entryPrice: nums.entryPrice!,
    posBlinding: nums.posBlinding!,
    openedAt: nums.openedAt!,
    fundingIndexEntry: funding,
    ...(tp ? { takeProfitPrice: tp } : {}),
    ...(sl ? { stopLossPrice: sl } : {}),
  };
}

function commitmentList(raw: unknown) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((c): c is string => typeof c === "string" && HEX32.test(c))
    .map((c) => c.toLowerCase());
}

function freshTs(ts: unknown) {
  const n = Number(ts);
  if (!Number.isFinite(n)) return null;
  if (Math.abs(Math.floor(Date.now() / 1000) - n) > FRESH_S) return null;
  return Math.trunc(n);
}

async function signerOf(message: string, signature: unknown) {
  if (typeof signature !== "string" || !signature.startsWith("0x")) return null;
  try {
    return (await recoverMessageAddress({ message, signature: signature as `0x${string}` })).toLowerCase();
  } catch {
    return null;
  }
}

function publicFired(stops: StopRecord[], address: string) {
  return stops
    .filter((s) => s.status === "fired" && s.ownerAddress === address)
    .map((s) => ({
      commitment: s.commitment,
      txHash: s.txHash ?? null,
      hasPayout: Boolean(s.payout),
    }));
}

export async function handleStopsRequest(req: IncomingMessage, res: ServerResponse) {
  startStopWatcher();
  const method = (req.method || "GET").toUpperCase();
  const path = stopsPath(req.url);
  if (method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    if (method === "GET" && path === "/api/stops") {
      const address = queryAddress(req.url);
      if (!isAddress(address)) {
        json(res, 400, { error: "Address required" });
        return;
      }
      const fired = publicFired(await listStops(), address.toLowerCase());
      json(res, 200, { fired });
      return;
    }

    const raw = method === "GET" ? "" : await readBody(req);
    const body = (raw.trim() ? JSON.parse(raw) : {}) as Record<string, unknown>;

    if (method === "POST" && path === "/api/stops/heartbeat") {
      const beats = Array.isArray(body.beats) ? body.beats : [];
      const clean = beats
        .map((beat) => {
          const row = beat as { commitment?: unknown; watchToken?: unknown };
          if (typeof row.commitment !== "string" || typeof row.watchToken !== "string") return null;
          if (!HEX32.test(row.commitment) || row.watchToken.length < 16) return null;
          return { commitment: row.commitment.toLowerCase(), watchToken: row.watchToken };
        })
        .filter((beat): beat is { commitment: string; watchToken: string } => beat != null)
        .slice(0, 50);
      const unknown = await heartbeatTokens(clean);
      json(res, 200, { ok: true, unknown });
      return;
    }

    if (method === "POST" && path === "/api/stops") {
      const address = typeof body.address === "string" ? body.address : "";
      const stop = asStop(body.stop);
      if (!isAddress(address) || !stop) {
        json(res, 400, { error: "Invalid stop" });
        return;
      }
      const signer = await signerOf(registerMessage(address, stop), body.signature);
      if (!signer || signer !== address.toLowerCase()) {
        json(res, 401, { error: "Signature does not match this stop" });
        return;
      }
      const existing = (await listStops()).find((s) => s.commitment === stop.commitment);
      if (existing && existing.ownerAddress !== signer) {
        json(res, 409, { error: "Stop belongs to another wallet" });
        return;
      }
      if (existing?.status === "fired" && existing.payout) {
        json(res, 200, { ok: true, fired: true, watchToken: existing.watchToken });
        return;
      }
      const now = Date.now();
      const saved = await saveStop({
        ...stop,
        ownerAddress: signer,
        watchToken: existing?.watchToken || newWatchToken(),
        status: "armed",
        lastSeen: now,
        retryAt: 0,
        updatedAt: now,
      });
      json(res, 200, { ok: true, watchToken: saved.watchToken });
      return;
    }

    if (method === "POST" && path === "/api/stops/claim") {
      const address = typeof body.address === "string" ? body.address : "";
      const ts = freshTs(body.ts);
      const commitments = commitmentList(body.commitments);
      if (!isAddress(address) || ts == null || commitments.length === 0) {
        json(res, 400, { error: "Invalid claim" });
        return;
      }
      const signer = await signerOf(claimMessage(address, ts, commitments), body.signature);
      if (!signer || signer !== address.toLowerCase()) {
        json(res, 401, { error: "Signature does not match this claim" });
        return;
      }
      const payouts = (await listStops())
        .filter(
          (s) =>
            s.status === "fired" &&
            s.ownerAddress === signer &&
            s.payout &&
            commitments.includes(s.commitment),
        )
        .map((s) => ({
          positionCommitment: s.commitment,
          txHash: s.txHash ?? null,
          note: s.payout,
        }));
      json(res, 200, { payouts });
      return;
    }

    if (method === "POST" && path === "/api/stops/ack") {
      const address = typeof body.address === "string" ? body.address : "";
      const commitments = commitmentList(body.commitments);
      if (!isAddress(address) || commitments.length === 0) {
        json(res, 400, { error: "Invalid ack" });
        return;
      }
      const owner = address.toLowerCase();
      let signed = false;
      if (body.signature) {
        const ts = freshTs(body.ts);
        if (ts == null) {
          json(res, 400, { error: "Invalid ack" });
          return;
        }
        const signer = await signerOf(claimMessage(address, ts, commitments), body.signature);
        if (!signer || signer !== owner) {
          json(res, 401, { error: "Signature does not match this ack" });
          return;
        }
        signed = true;
      }
      const stops = await listStops();
      for (const commitment of commitments) {
        const row = stops.find((s) => s.commitment === commitment && s.ownerAddress === owner && s.status === "fired");
        if (!row) continue;
        const secretFree = !row.payout && !row.posBlinding;
        if (!signed && !secretFree) continue;
        await patchStop(commitment, () => null);
      }
      json(res, 200, { ok: true });
      return;
    }

    if (method === "DELETE" && path === "/api/stops") {
      const commitment = typeof body.commitment === "string" ? body.commitment.toLowerCase() : "";
      const watchToken = typeof body.watchToken === "string" ? body.watchToken : "";
      if (!HEX32.test(commitment) || !watchToken) {
        json(res, 400, { error: "Invalid stop" });
        return;
      }
      const row = (await listStops()).find((s) => s.commitment === commitment);
      if (!row || row.watchToken !== watchToken) {
        json(res, 200, { deleted: false });
        return;
      }
      if (row.status === "fired") {
        json(res, 200, { deleted: false, kept: "fired" });
        return;
      }
      await patchStop(commitment, () => null);
      json(res, 200, { deleted: true });
      return;
    }

    json(res, 405, { error: "Method not allowed" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Stop request failed";
    json(res, 400, { error: message });
  }
}
