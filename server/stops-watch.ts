import path from "node:path";
import {
  createPublicClient,
  defineChain,
  encodeFunctionData,
  http,
  pad,
  type PublicClient,
} from "viem";
import { engineAbi, oracleAbi } from "../app/lib/abis.ts";
import { liveMark1e8, refreshOwnedMark, settlementFeed } from "./sync-mark.ts";
import { stopTrigger } from "./stop-hit.ts";
import { listStops, patchStop, type StopRecord } from "./stops-store.ts";

const ENGINE = (process.env.VITE_ENGINE || "0x5135288399BCdDa309A5299244c46958477B7d91") as `0x${string}`;
const ORACLE = (process.env.VITE_ORACLE || "0x59f63f4499A5136B53dB4Bdb83d11DFa9b303D8B") as `0x${string}`;
const RPC =
  process.env.VITE_RPC_URL || process.env.RPC_URL || "https://rpc.testnet.chain.robinhood.com/rpc";

/** How long a live tab's heartbeat keeps the server from closing the same position. */
const TAB_HOLD_MS = 45_000;
const CLOSE_LEAD_S = 8n;
const CLOSE_SLACK_S = 4n;
const RETRY_MS = 15_000;

let ticking = false;
let timer: ReturnType<typeof setInterval> | null = null;

function chainClient(): PublicClient {
  const chain = defineChain({
    id: Number(process.env.VITE_CHAIN_ID || process.env.CHAIN_ID || 46630),
    name: "Robinhood Chain Testnet",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [RPC] } },
  });
  return createPublicClient({
    chain,
    transport: http(RPC, { batch: false, timeout: 8_000 }),
    cacheTime: 0,
  });
}

function asBig(v: unknown, fallback = 0n): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isFinite(v)) return BigInt(Math.trunc(v));
  if (typeof v === "string" && v !== "") return BigInt(v);
  return fallback;
}

function oraclePrice(mark: unknown): bigint | null {
  if (mark == null) return null;
  if (Array.isArray(mark)) return asBig(mark[0]);
  if (typeof mark === "object" && mark && "price" in mark) {
    return asBig((mark as { price: bigint }).price);
  }
  return null;
}

function marketRisk(row: unknown) {
  const r = row as Record<string, unknown> & unknown[];
  return {
    borrowRate: asBig(r.borrowFactorPerSecond ?? r[5]),
    impactFactorBps: asBig(r.impactFactorBps ?? r[6]),
    longOi: asBig(r.longOi ?? r[9]),
    shortOi: asBig(r.shortOi ?? r[10]),
    fundingIndexLong: asBig(r.fundingIndexLong ?? r[11]),
  };
}

async function chainPrice(client: PublicClient, marketId: number) {
  const feed = await settlementFeed(marketId);
  if (!feed) return null;
  try {
    const mark = await client.readContract({
      address: ORACLE,
      abi: oracleAbi,
      functionName: "getPrice",
      args: [pad(feed, { size: 32 })],
    });
    return oraclePrice(mark);
  } catch {
    return null;
  }
}

function tabIsOpen(stop: StopRecord) {
  return Date.now() - stop.lastSeen < TAB_HOLD_MS;
}

async function stillOpen(client: PublicClient, commitment: string) {
  return client.readContract({
    address: ENGINE,
    abi: engineAbi,
    functionName: "positions",
    args: [commitment as `0x${string}`],
  });
}

async function fireStop(client: PublicClient, stop: StopRecord, trigger: "tp" | "sl") {
  const marked = await patchStop(stop.commitment, (row) =>
    row.status === "armed" ? { ...row, status: "firing", updatedAt: Date.now() } : row,
  );
  if (!marked || marked.status !== "firing") return;

  const fail = async (message: string, wait = RETRY_MS) => {
    console.error("[stops]", stop.commitment, message);
    await patchStop(stop.commitment, (row) =>
      row.status === "firing"
        ? { ...row, status: "armed", retryAt: Date.now() + wait, lastError: message, updatedAt: Date.now() }
        : row,
    );
  };

  try {
    if (!(await stillOpen(client, stop.commitment))) {
      await patchStop(stop.commitment, () => null);
      return;
    }

    const { proveClose, impactBpsFromSkew, absIndex } = await import("../app/lib/privacy/prove.ts");
    (globalThis as { __WINX_CIRCUITS__?: string }).__WINX_CIRCUITS__ = path.resolve(
      process.cwd(),
      "public/circuits",
    );

    const feed = await settlementFeed(stop.marketId);
    if (!feed) throw new Error("Unknown market");
    const feedId = pad(feed, { size: 32 });

    let proved: Awaited<ReturnType<typeof proveClose>> | null = null;
    let closedAt = 0n;
    for (let attempt = 0; attempt < 3 && !proved; attempt++) {
      const [markTuple, marketRow, feeBps, head] = await Promise.all([
        client.readContract({
          address: ORACLE,
          abi: oracleAbi,
          functionName: "getPrice",
          args: [feedId],
        }),
        client.readContract({
          address: ENGINE,
          abi: engineAbi,
          functionName: "markets",
          args: [stop.marketId],
        }),
        client.readContract({
          address: ENGINE,
          abi: engineAbi,
          functionName: "profitFeeBps",
        }),
        client.getBlock(),
      ]);
      const exitPrice = oraclePrice(markTuple);
      if (exitPrice == null || exitPrice <= 0n) throw new Error("Settlement mark unavailable");
      if (stopTrigger(stop.isLong, exitPrice, stop.takeProfitPrice, stop.stopLossPrice) !== trigger) {
        await fail("Settlement mark has not crossed the stop yet");
        return;
      }
      const risk = marketRisk(marketRow);
      closedAt = head.timestamp + CLOSE_LEAD_S;
      const candidate = await proveClose({
        engine: ENGINE,
        ownerAddress: stop.ownerAddress as `0x${string}`,
        size: BigInt(stop.size),
        isLong: stop.isLong,
        entryPrice: BigInt(stop.entryPrice),
        leverage: BigInt(stop.leverage),
        posBlinding: BigInt(stop.posBlinding),
        fundingIndexEntry: BigInt(stop.fundingIndexEntry || "0"),
        marketId: stop.marketId,
        openedAt: BigInt(stop.openedAt),
        closedAt,
        exitPrice,
        fundingIndex: absIndex(risk.fundingIndexLong),
        impactBps: impactBpsFromSkew(risk.longOi, risk.shortOi, risk.impactFactorBps),
        borrowRate: risk.borrowRate,
        profitFeeBps: asBig(feeBps),
      });
      const after = await client.getBlock();
      if (closedAt - after.timestamp >= CLOSE_SLACK_S) proved = candidate;
    }
    if (!proved) throw new Error("Close proof was too slow");

    const current = (await listStops()).find((s) => s.commitment === stop.commitment);
    if (!current || current.status !== "firing") return;

    const { sendCloseInSecond } = await import("./timed-tx.ts");
    const data = encodeFunctionData({
      abi: engineAbi,
      functionName: "close",
      args: [
        proved.proof,
        {
          positionCommitment: proved.positionCommitment,
          positionNullifier: proved.positionNullifier,
          payoutNoteCommitment: proved.payoutNoteCommitment,
          exitPrice: proved.exitPrice,
          protocolFee: proved.protocolFee,
          marketId: proved.marketId,
          collateralId: 1,
        },
      ],
    });
    const sent = await sendCloseInSecond(data, closedAt);
    if (!sent.matched) throw new Error("Close missed the block");
    const hash = sent.hash;

    const payout =
      proved.leftover > 0n
        ? {
            commitment: proved.payoutNoteCommitment,
            amount: proved.leftover.toString(),
            blinding: proved.payoutBlinding.toString(),
            owner: proved.owner.toString(),
          }
        : undefined;
    await patchStop(stop.commitment, (row) =>
      row.status === "firing"
        ? {
            ...row,
            status: "fired",
            txHash: hash,
            payout,
            posBlinding: "",
            lastError: undefined,
            updatedAt: Date.now(),
          }
        : row,
    );
    console.log(`[stops] ${trigger} closed ${stop.commitment} ${hash}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Stop close failed";
    const wait = /not configured|underwater/i.test(message) ? 5 * 60_000 : RETRY_MS;
    await fail(message, wait);
  }
}

async function tickOnce() {
  const stops = await listStops();
  const now = Date.now();
  const due = stops.filter(
    (s) => s.status === "armed" && s.retryAt <= now && !tabIsOpen(s) && s.posBlinding && s.posBlinding !== "0",
  );
  if (due.length === 0) return;

  const client = chainClient();
  const markets = [...new Set(due.map((s) => s.marketId))];
  const chain = new Map<number, bigint | null>();
  const live = new Map<number, bigint | null>();
  await Promise.all(
    markets.map(async (marketId) => {
      const [onChain, off] = await Promise.all([chainPrice(client, marketId), liveMark1e8(marketId)]);
      chain.set(marketId, onChain);
      live.set(marketId, off);
    }),
  );

  for (const stop of due) {
    const onChain = chain.get(stop.marketId) ?? null;
    const off = live.get(stop.marketId) ?? null;
    const chainHit = onChain != null && stopTrigger(stop.isLong, onChain, stop.takeProfitPrice, stop.stopLossPrice);
    const liveHit = off != null && stopTrigger(stop.isLong, off, stop.takeProfitPrice, stop.stopLossPrice);
    if (!chainHit && !liveHit) continue;

    let trigger = chainHit;
    if (!trigger && liveHit) {
      try {
        await refreshOwnedMark(stop.marketId, { force: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Mark update failed";
        await patchStop(stop.commitment, (row) =>
          row.status === "armed"
            ? { ...row, retryAt: Date.now() + RETRY_MS, lastError: message, updatedAt: Date.now() }
            : row,
        );
        return;
      }
      const refreshed = await chainPrice(client, stop.marketId);
      trigger = refreshed != null ? stopTrigger(stop.isLong, refreshed, stop.takeProfitPrice, stop.stopLossPrice) : null;
    }
    if (!trigger) {
      await patchStop(stop.commitment, (row) =>
        row.status === "armed" ? { ...row, retryAt: Date.now() + RETRY_MS, updatedAt: Date.now() } : row,
      );
      return;
    }
    await fireStop(client, stop, trigger);
    return;
  }
}

export async function tickStops() {
  if (ticking) return;
  ticking = true;
  try {
    await tickOnce();
  } catch (error) {
    console.error("[stops]", error instanceof Error ? error.message : error);
  } finally {
    ticking = false;
  }
}

export function startStopWatcher() {
  if (timer) return;
  timer = setInterval(() => {
    void tickStops();
  }, 4_000);
  void tickStops();
}
