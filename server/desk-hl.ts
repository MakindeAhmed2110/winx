import { isAddress } from "viem";
import { insertTrades, type StoredTrade } from "./desk-store.ts";

const PREFIX = "57494e";
const KINDS = { "01": "open", "02": "close", "03": "tp", "04": "sl" } as const;

/** Same WIN cloid as app/lib/hyperliquid/lots.ts. Kept here so the server does not load the browser module. */
function winKind(cloid: string | null | undefined): StoredTrade["kind"] | null {
  if (!cloid) return null;
  const c = cloid.toLowerCase();
  if (c.length !== 34 || !c.startsWith(`0x${PREFIX}`)) return null;
  return KINDS[c.slice(8, 10) as keyof typeof KINDS] ?? null;
}

function coinLabel(value: unknown) {
  return typeof value === "string" ? value.replace(/[^\w:.-]/g, "").slice(0, 32) : "";
}

type HlFill = {
  tid?: number;
  oid?: number;
  cloid?: string | null;
  time?: number;
  coin?: string;
};

/**
 * Confirms fills against Hyperliquid, then stores the fill id, kind, market and time.
 * The wallet is used for that lookup and is not written down.
 */
export async function takeHyperliquidFills(user: string, requested: { tid: number; oid: number }[]) {
  if (!isAddress(user) || !requested.length) return 0;
  const url =
    process.env.VITE_HL_TRADE_TESTNET === "1"
      ? "https://api.hyperliquid-testnet.xyz/info"
      : "https://api.hyperliquid.xyz/info";
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "userFills", user }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error("Hyperliquid didn't answer");
  const fills = (await res.json()) as HlFill[];
  if (!Array.isArray(fills)) return 0;
  const wanted = new Set(requested.map((fill) => fill.tid));
  const rows: StoredTrade[] = [];
  for (const fill of fills) {
    if (fill.tid == null || !wanted.has(fill.tid)) continue;
    const kind = winKind(fill.cloid);
    if (!kind || !Number.isFinite(fill.time)) continue;
    rows.push({
      id: `hl:${fill.tid}`,
      venue: "hyperliquid",
      kind,
      market: coinLabel(fill.coin),
      at: Number(fill.time),
    });
  }
  await insertTrades(rows);
  return rows.length;
}
