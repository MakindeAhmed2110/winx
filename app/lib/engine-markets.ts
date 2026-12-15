import { useEffect, useSyncExternalStore } from "react";
import { createPublicClient, http } from "viem";
import { engineAbi } from "./abis";
import { addresses, ENGINE_MARKETS, markets, robinhoodTestnet, type MarketKey } from "./config";

/**
 * What the Private engine lists right now, read from the chain: which markets
 * are open, the feed each settles on and its max leverage. A market opens in
 * Private as soon as the engine's owner lists it (scripts/list-private-markets),
 * with no app change. Until the first read lands, ENGINE_MARKETS is assumed.
 */
export type EngineMarket = {
  /** Feed id the engine settles on (the feed's address, left-padded). */
  feedId: `0x${string}`;
  maxLeverage: number;
};

const REFRESH_MS = 60_000;

let listed: ReadonlyMap<number, EngineMarket> | null = null;
let loadedAt = 0;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

const client = createPublicClient({
  chain: robinhoodTestnet,
  transport: http(undefined, { timeout: 10_000 }),
});

async function load() {
  const next = new Map(listed ?? []);
  let answered = 0;
  await Promise.all(
    Object.values(markets).map(async (market) => {
      try {
        const row = await client.readContract({
          address: addresses.engine,
          abi: engineAbi,
          functionName: "markets",
          args: [market.id],
        });
        answered++;
        if (row[3] && Number(row[1]) > 0) next.set(market.id, { feedId: row[0], maxLeverage: Number(row[1]) });
        else next.delete(market.id);
      } catch {
        // Keep what was last known for this market.
      }
    }),
  );
  if (answered === 0) return;
  loadedAt = Date.now();
  const same =
    listed?.size === next.size &&
    [...next].every(([id, m]) => listed?.get(id)?.feedId === m.feedId && listed?.get(id)?.maxLeverage === m.maxLeverage);
  if (same) return;
  listed = next;
  for (const listener of listeners) listener();
}

function refresh() {
  if (Date.now() - loadedAt < REFRESH_MS - 1_000) return;
  loading ??= load().finally(() => {
    loading = null;
  });
}

/** The engine's entry for a market id, or undefined when it isn't listed (or not read yet). */
export function engineMarket(id: number): EngineMarket | undefined {
  return listed?.get(id);
}

/** Open in Private? Before the first read, the markets known to be listed count as open. */
export function isEngineListed(key: MarketKey) {
  return listed ? listed.has(markets[key].id) : (ENGINE_MARKETS as readonly MarketKey[]).includes(key);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Re-renders when the engine's listing changes; reads it once a minute while `on`. */
export function useEngineMarkets(on: boolean) {
  useEffect(() => {
    if (!on) return;
    refresh();
    const timer = window.setInterval(refresh, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [on]);
  return useSyncExternalStore(subscribe, () => listed, () => null);
}
