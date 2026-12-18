import type { IncomingMessage, ServerResponse } from "node:http";
import { isAddress, isHex, type Address, type Hex } from "viem";
import { relayOpenWithWinksFee, relayerAddress, sendCloseInSecond, sendRelayedOpen, traderAddress } from "./timed-tx.ts";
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
    try {
      const raw = await minimumWinksFee();
      fee = { raw: raw.toString(), usd: Number(raw) / 1e6 };
    } catch (error) {
      console.info("[winks] fee", error instanceof Error ? error.message.split("\n")[0] : "failed");
      fee = null;
    }
    json(res, 200, { address: traderAddress(), relayer: relayerAddress(), fee });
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
    fee?: { owner?: unknown; value?: unknown; deadline?: unknown; v?: unknown; r?: unknown; s?: unknown };
  };
  try {
    const raw = await readBody(req);
    payload = raw.trim()
      ? (JSON.parse(raw) as {
          kind?: unknown;
          data?: unknown;
          closedAt?: unknown;
          fee?: { owner?: unknown; value?: unknown; deadline?: unknown; v?: unknown; r?: unknown; s?: unknown };
        })
      : {};
  } catch {
    json(res, 400, { error: "Invalid JSON" });
    return;
  }

  const data = payload.data;
  if (typeof data !== "string" || !isHex(data) || data.length < 10) {
    json(res, 400, { error: "Missing transaction data" });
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
