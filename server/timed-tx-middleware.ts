import type { IncomingMessage, ServerResponse } from "node:http";
import { isAddress, isHex, type Address, type Hex } from "viem";
import { TabFull, tabOpen, viewFees } from "./fee-tab.ts";
import {
  collectCoveredFees,
  relayCoveredOpen,
  relayOpenWithWinksFee,
  relayerAddress,
  sendCloseInSecond,
  sendRelayedOpen,
  traderAddress,
} from "./timed-tx.ts";
import { minimumWinksFee } from "./winks-fee.ts";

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

type FeeBody = { owner?: unknown; value?: unknown; deadline?: unknown; v?: unknown; r?: unknown; s?: unknown };

const isOwner = (v: unknown): v is Address => typeof v === "string" && isAddress(v);
const isDigits = (v: unknown): v is string => typeof v === "string" && /^\d{1,30}$/.test(v);
const isSignature = (v: unknown): v is Hex => typeof v === "string" && isHex(v) && v.length === 132;

function permitOf(fee: FeeBody | undefined) {
  if (!fee || !isOwner(fee.owner) || !isDigits(fee.value) || !isDigits(fee.deadline) || typeof fee.v !== "number") return null;
  if (typeof fee.r !== "string" || typeof fee.s !== "string" || !isHex(fee.r) || !isHex(fee.s)) return null;
  return { owner: fee.owner, value: BigInt(fee.value), deadline: BigInt(fee.deadline), v: fee.v, r: fee.r, s: fee.s };
}

export function isTimedTxPath(url: string | undefined) {
  const path = (url || "").split("?")[0];
  return path === "/api/timed-tx";
}

export async function handleTimedTxRequest(req: IncomingMessage, res: ServerResponse) {
  const method = (req.method || "GET").toUpperCase();
  if (method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (method === "GET") {
    let fee: { raw: string; usd: number } | null = null;
    let covers = false;
    try {
      const raw = await minimumWinksFee();
      fee = { raw: raw.toString(), usd: Number(raw) / 1e6 };
      covers = relayerAddress() != null && (await tabOpen(raw));
    } catch (error) {
      console.info("[winks] fee", error instanceof Error ? error.message.split("\n")[0] : "failed");
      fee = null;
    }
    json(res, 200, { address: traderAddress(), relayer: relayerAddress(), fee, covers });
    return;
  }
  if (method !== "POST") {
    json(res, 405, { error: "Method not allowed" });
    return;
  }

  let payload: {
    kind?: unknown;
    data?: unknown;
    closedAt?: unknown;
    fee?: FeeBody;
    claim?: { owner?: unknown; fee?: unknown; deadline?: unknown; signature?: unknown };
  };
  try {
    const raw = await readBody(req);
    payload = raw.trim()
      ? (JSON.parse(raw) as typeof payload)
      : {};
  } catch {
    json(res, 400, { error: "Invalid JSON" });
    return;
  }

  const failed = (error: unknown, fallback: string) => {
    const message = error instanceof Error ? error.message : fallback;
    json(res, 400, {
      error: message.split("\n")[0].replace(/0x[0-9a-fA-F]{64}/g, "0x…"),
      ...(error instanceof TabFull && { code: "tab-full" }),
    });
  };

  if (payload.kind === "fees-owed") {
    const { owner, deadline, signature } = payload.claim ?? {};
    if (!isOwner(owner) || !isDigits(deadline) || !isSignature(signature)) {
      json(res, 400, { error: "Missing signature" });
      return;
    }
    try {
      json(res, 200, { ok: true, owed: (await viewFees({ owner, deadline, signature })).toString() });
    } catch (error) {
      failed(error, "Couldn't read your Winx fees");
    }
    return;
  }

  if (payload.kind === "pay-fees") {
    const fee = permitOf(payload.fee);
    if (!fee) {
      json(res, 400, { error: "Missing Winx fee" });
      return;
    }
    try {
      json(res, 200, { ok: true, owed: (await collectCoveredFees(fee)).toString() });
    } catch (error) {
      failed(error, "The Winx fees were not paid");
    }
    return;
  }

  const data = payload.data;
  if (typeof data !== "string" || !isHex(data) || data.length < 10) {
    json(res, 400, { error: "Missing transaction data" });
    return;
  }

  if (payload.kind === "covered-open") {
    const { owner, fee, deadline, signature } = payload.claim ?? {};
    if (!isOwner(owner) || !isDigits(fee) || !isDigits(deadline) || !isSignature(signature)) {
      json(res, 400, { error: "Missing signature" });
      return;
    }
    try {
      const sent = await relayCoveredOpen(data, { owner, fee: BigInt(fee), deadline, signature });
      json(res, 200, { ok: sent.ok, hash: sent.hash, status: sent.status });
    } catch (error) {
      failed(error, "The order was not placed");
    }
    return;
  }

  if (payload.kind === "winks-open") {
    const fee = payload.fee;
    const owner = fee?.owner;
    const value = fee?.value;
    const deadline = fee?.deadline;
    if (
      typeof owner !== "string" ||
      !isAddress(owner) ||
      typeof value !== "string" ||
      !/^\d+$/.test(value) ||
      typeof deadline !== "string" ||
      !/^\d+$/.test(deadline) ||
      typeof fee?.v !== "number" ||
      typeof fee.r !== "string" ||
      typeof fee.s !== "string" ||
      !isHex(fee.r) ||
      !isHex(fee.s)
    ) {
      json(res, 400, { error: "Missing Winx fee" });
      return;
    }
    try {
      const sent = await relayOpenWithWinksFee(data, {
        owner: owner as Address,
        value: BigInt(value),
        deadline: BigInt(deadline),
        v: fee.v,
        r: fee.r as Hex,
        s: fee.s as Hex,
      });
      json(res, 200, { ok: sent.ok, hash: sent.hash, status: sent.status });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Winx fee failed";
      json(res, 400, { error: message.replace(/0x[0-9a-fA-F]{64}/g, "0x…") });
    }
    return;
  }

  if (payload.kind === "open") {
    try {
      const sent = await sendRelayedOpen(data);
      json(res, 200, {
        ok: sent.ok,
        hash: sent.hash,
        timestamp: sent.timestamp.toString(),
        status: sent.status,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Limit fill failed";
      json(res, 400, { error: message.replace(/0x[0-9a-fA-F]{64}/g, "0x…") });
    }
    return;
  }

  const closedAtRaw = payload.closedAt;
  if (typeof closedAtRaw !== "string" || !/^\d+$/.test(closedAtRaw)) {
    json(res, 400, { error: "Missing close second" });
    return;
  }

  try {
    const sent = await sendCloseInSecond(data, BigInt(closedAtRaw));
    json(res, 200, {
      ok: sent.status === "success" && sent.matched,
      hash: sent.hash,
      timestamp: sent.timestamp.toString(),
      status: sent.status,
      matched: sent.matched,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Close send failed";
    json(res, 400, { error: message.replace(/0x[0-9a-fA-F]{64}/g, "0x…") });
  }
}
