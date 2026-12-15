import type { IncomingMessage, ServerResponse } from "node:http";
import { recoverMessageAddress, type Hex } from "viem";
import { copyReadMessage } from "../app/lib/copy-types.ts";
import { isDeskOperator } from "../app/lib/desk-operator.ts";
import { copyReport, reportOpen, syncCopies, type ReportedOpen } from "./copy-run.ts";
import { crossSite, json, readBody } from "./http.ts";

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const DEC = /^(0|[1-9]\d{0,79})$/;
const SIGNED_FOR_MS = 60 * 60_000;

export function isCopyPath(url: string | undefined) {
  return (url || "").split("?")[0] === "/api/copy";
}

function openOf(raw: unknown): ReportedOpen | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  const marketId = Number(p.marketId);
  const leverage = Number(p.leverage);
  if (typeof p.commitment !== "string" || !HEX32.test(p.commitment) || typeof p.isLong !== "boolean") return null;
  if (!Number.isInteger(marketId) || marketId < 1 || marketId > 64) return null;
  if (!Number.isInteger(leverage) || leverage < 1 || leverage > 200) return null;
  const nums = ["size", "entryPrice", "owner", "posBlinding", "fundingIndexEntry", "openedAt"] as const;
  const out = {} as Record<(typeof nums)[number], bigint>;
  for (const key of nums) {
    const value = p[key];
    if (typeof value !== "string" || !DEC.test(value)) return null;
    out[key] = BigInt(value);
  }
  if (out.size === 0n || out.entryPrice === 0n) return null;
  return { commitment: p.commitment as Hex, marketId, isLong: p.isLong, leverage, ...out };
}

/** The totals can give a single trader away, so reading them takes the operator's signature. */
async function signedByOperator(ts: unknown, signature: unknown) {
  const at = Number(ts);
  if (!Number.isFinite(at) || at > Date.now() + 60_000 || Date.now() - at > SIGNED_FOR_MS) return false;
  if (typeof signature !== "string" || !signature.startsWith("0x")) return false;
  try {
    return isDeskOperator(await recoverMessageAddress({ message: copyReadMessage(at), signature: signature as Hex }));
  } catch {
    return false;
  }
}

export async function handleCopyRequest(req: IncomingMessage, res: ServerResponse) {
  if ((req.method || "GET").toUpperCase() !== "POST") return json(res, 405, { error: "Method not allowed" });
  if (crossSite(req)) return json(res, 403, { error: "Forbidden" });
  try {
    const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
    if (body.action === "open") {
      const open = openOf(body.position);
      if (!open) return json(res, 400, { error: "Bad position" });
      const result = await reportOpen(open);
      return json(res, result === "mismatch" ? 400 : 200, { ok: result !== "mismatch", result });
    }
    if (body.action === "sync") {
      await syncCopies();
      return json(res, 200, { ok: true });
    }
    if (body.action === "read") {
      if (!(await signedByOperator(body.ts, body.signature))) return json(res, 401, { error: "Sign again" });
      return json(res, 200, await copyReport());
    }
    return json(res, 400, { error: "Unknown request" });
  } catch (err) {
    const message = err instanceof Error ? err.message.split("\n")[0] : "failed";
    const bad = err instanceof SyntaxError || message === "too large";
    if (!bad) console.error("[copy]", message);
    if (!res.headersSent) json(res, bad ? 400 : 500, { error: bad ? "Bad request" : "Request failed" });
  }
}
