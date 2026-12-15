import type { IncomingMessage, ServerResponse } from "node:http";
import { isAddress } from "viem";
import { isDeskOperator } from "../app/lib/desk-operator.ts";
import type { DeskStats } from "../app/lib/desk-types.ts";
import { privateTradeError, privateTradesIndexing, readPool, syncPrivateTrades } from "./desk-chain.ts";
import { takeHyperliquidFills } from "./desk-hl.ts";
import { syncCopiesIfDue } from "./copy-run.ts";
import { beat, presenceCounts, tradeSummary } from "./desk-store.ts";
import { crossSite, json, readBody } from "./http.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fillsOf(value: unknown) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 40) return null;
  const fills: { tid: number; oid: number }[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return null;
    const tid = (item as { tid?: unknown }).tid;
    const oid = (item as { oid?: unknown }).oid;
    if (typeof tid !== "number" || typeof oid !== "number") return null;
    if (!Number.isSafeInteger(tid) || !Number.isSafeInteger(oid)) return null;
    fills.push({ tid, oid });
  }
  return fills;
}

async function stats(): Promise<DeskStats> {
  await syncPrivateTrades();
  const [people, summary, pool] = await Promise.all([presenceCounts(), tradeSummary(), readPool()]);
  return {
    at: Date.now(),
    presence: people.store,
    users: { onSite: people.onSite, connected: people.connected },
    trades: {
      indexing: privateTradesIndexing(),
      error: privateTradeError(),
      hour: summary.hour,
      today: summary.today,
      all: summary.all,
      privateOpens: summary.privateOpens,
      privateCloses: summary.privateCloses,
      publicFills: summary.publicFills,
      recent: summary.recent,
    },
    pool,
  };
}

export function isDeskPath(url: string | undefined) {
  return (url || "").split("?")[0] === "/api/desk";
}

export async function handleDeskRequest(req: IncomingMessage, res: ServerResponse) {
  const method = (req.method || "GET").toUpperCase();
  if (method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }
  if (crossSite(req)) {
    json(res, 403, { error: "Forbidden" });
    return;
  }

  try {
    if (method === "GET") {
      const wallet = req.headers["x-winx-wallet"];
      if (!isDeskOperator(typeof wallet === "string" ? wallet : "")) {
        json(res, 404, { error: "Not found" });
        return;
      }
      json(res, 200, await stats());
      return;
    }
    if (method !== "POST") {
      json(res, 405, { error: "Method not allowed" });
      return;
    }

    const raw = await readBody(req);
    const body = (raw.trim() ? JSON.parse(raw) : {}) as {
      action?: string;
      id?: string;
      connected?: boolean;
      user?: string;
      fills?: unknown;
    };

    if (body.action === "beat") {
      if (typeof body.id !== "string" || !UUID.test(body.id)) {
        json(res, 400, { error: "Bad session" });
        return;
      }
      // An open site keeps the copy dry run following the chain.
      await Promise.all([beat(body.id, body.connected === true), syncCopiesIfDue()]);
      json(res, 200, { ok: true });
      return;
    }

    if (body.action === "hl") {
      const fills = fillsOf(body.fills);
      if (typeof body.user !== "string" || !isAddress(body.user) || !fills) {
        json(res, 400, { error: "Bad fill" });
        return;
      }
      const stored = await takeHyperliquidFills(body.user, fills);
      json(res, 200, { ok: true, stored });
      return;
    }

    json(res, 400, { error: "Unknown request" });
  } catch (err) {
    const tooLarge = err instanceof Error && err.message === "too large";
    const badJson = err instanceof SyntaxError;
    if (!tooLarge && !badJson) console.error("[desk]", err instanceof Error ? err.message.split("\n")[0] : "failed");
    if (!res.headersSent) {
      json(res, tooLarge ? 413 : badJson ? 400 : 500, {
        error: tooLarge ? "Too large" : badJson ? "Invalid JSON" : "Request failed",
      });
    }
  }
}
