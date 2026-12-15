import type { DeskTrade } from "../app/lib/desk-types.ts";
import { hasDb, withDb } from "./backup-db.ts";

export type StoredTrade = DeskTrade & { id: string };

const LIVE_MS = 45_000;
const presence = new Map<string, { seen: number; connectedSeen: number }>();
const trades = new Map<string, StoredTrade>();

let schemaReady: Promise<void> | null = null;

function ensureSchema() {
  if (!hasDb()) return Promise.resolve();
  if (!schemaReady) {
    schemaReady = withDb(async (client) => {
      await client.query(`
        create table if not exists desk_presence (
          id text primary key,
          seen_at timestamptz not null,
          connected_at timestamptz
        )
      `);
      await client.query(`
        create table if not exists desk_trades (
          id text primary key,
          venue text not null,
          kind text not null,
          market text not null,
          at timestamptz not null
        )
      `);
    }).catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

function pruneMemory(now: number) {
  for (const [id, row] of presence) {
    if (now - row.seen > 2 * 60_000) presence.delete(id);
  }
}

export async function beat(id: string, connected: boolean) {
  if (hasDb()) {
    await ensureSchema();
    await withDb((client) =>
      client.query(
        `insert into desk_presence (id, seen_at, connected_at)
         values ($1, now(), case when $2 then now() else null end)
         on conflict (id) do update set
           seen_at = now(),
           connected_at = case when $2 then now() else desk_presence.connected_at end`,
        [id, connected],
      ),
    );
    await withDb((client) =>
      client.query("delete from desk_presence where seen_at < now() - interval '2 minutes'"),
    );
    return;
  }
  const now = Date.now();
  const prev = presence.get(id);
  presence.set(id, { seen: now, connectedSeen: connected ? now : (prev?.connectedSeen ?? 0) });
  pruneMemory(now);
}

export async function presenceCounts(): Promise<{
  onSite: number;
  connected: number;
  store: "database" | "memory";
}> {
  if (hasDb()) {
    await ensureSchema();
    const result = await withDb((client) =>
      client.query<{ on_site: string; connected: string }>(
        `select
           count(*) filter (where seen_at > now() - interval '45 seconds') as on_site,
           count(*) filter (where connected_at > now() - interval '45 seconds') as connected
         from desk_presence`,
      ),
    );
    const row = result.rows[0];
    return {
      onSite: Number(row?.on_site ?? 0),
      connected: Number(row?.connected ?? 0),
      store: "database",
    };
  }
  const now = Date.now();
  pruneMemory(now);
  let onSite = 0;
  let connected = 0;
  for (const row of presence.values()) {
    if (now - row.seen > LIVE_MS) continue;
    onSite += 1;
    if (now - row.connectedSeen < LIVE_MS) connected += 1;
  }
  return { onSite, connected, store: "memory" };
}

export async function insertTrades(rows: StoredTrade[]) {
  if (!rows.length) return;
  if (hasDb()) {
    await ensureSchema();
    await withDb(async (client) => {
      for (const row of rows) {
        await client.query(
          `insert into desk_trades (id, venue, kind, market, at)
           values ($1, $2, $3, $4, to_timestamp($5 / 1000.0))
           on conflict (id) do nothing`,
          [row.id, row.venue, row.kind, row.market, row.at],
        );
      }
    });
    return;
  }
  for (const row of rows) {
    if (!trades.has(row.id)) trades.set(row.id, row);
  }
}

export async function tradeSummary(): Promise<{
  hour: number;
  today: number;
  all: number;
  privateOpens: number;
  privateCloses: number;
  publicFills: number;
  recent: DeskTrade[];
}> {
  if (hasDb()) {
    await ensureSchema();
    const counts = await withDb((client) =>
      client.query<{
        hour: string;
        today: string;
        all: string;
        opens: string;
        closes: string;
        public: string;
      }>(
        `select
           count(*) filter (where at > now() - interval '1 hour') as hour,
           count(*) filter (where at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc') as today,
           count(*) as all,
           count(*) filter (where venue = 'private' and kind = 'open') as opens,
           count(*) filter (where venue = 'private' and kind = 'close') as closes,
           count(*) filter (where venue = 'hyperliquid') as public
         from desk_trades`,
      ),
    );
    const recent = await withDb((client) =>
      client.query<{ venue: DeskTrade["venue"]; kind: DeskTrade["kind"]; market: string; at: string }>(
        `select venue, kind, market, (extract(epoch from at) * 1000)::bigint as at
         from desk_trades
         order by at desc
         limit 12`,
      ),
    );
    const row = counts.rows[0];
    return {
      hour: Number(row?.hour ?? 0),
      today: Number(row?.today ?? 0),
      all: Number(row?.all ?? 0),
      privateOpens: Number(row?.opens ?? 0),
      privateCloses: Number(row?.closes ?? 0),
      publicFills: Number(row?.public ?? 0),
      recent: recent.rows.map((item) => ({
        venue: item.venue,
        kind: item.kind,
        market: item.market,
        at: Number(item.at),
      })),
    };
  }

  const now = Date.now();
  const todayStart = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
  const rows = [...trades.values()];
  return {
    hour: rows.filter((row) => now - row.at < 60 * 60_000).length,
    today: rows.filter((row) => row.at >= todayStart).length,
    all: rows.length,
    privateOpens: rows.filter((row) => row.venue === "private" && row.kind === "open").length,
    privateCloses: rows.filter((row) => row.venue === "private" && row.kind === "close").length,
    publicFills: rows.filter((row) => row.venue === "hyperliquid").length,
    recent: rows
      .sort((a, b) => b.at - a.at)
      .slice(0, 12)
      .map(({ venue, kind, market, at }) => ({ venue, kind, market, at })),
  };
}
