import { hasDb, withDb } from "./backup-db.ts";
import type { CopyState } from "./copy-book.ts";

/** One row holds the whole dry run; locking it keeps two server copies from writing at once. */
let memory: CopyState | null = null;
let queue: Promise<unknown> = Promise.resolve();
let schemaReady: Promise<unknown> | null = null;

export const copyStore = () => (hasDb() ? "database" : "memory") as "database" | "memory";

function ensureSchema() {
  schemaReady ??= withDb((client) =>
    client.query("create table if not exists copy_dry_run (id int primary key, state jsonb not null)"),
  ).catch((err) => {
    schemaReady = null;
    throw err;
  });
  return schemaReady;
}

export async function readCopyState(): Promise<CopyState | null> {
  if (!hasDb()) return memory;
  await ensureSchema();
  const result = await withDb((client) => client.query<{ state: CopyState }>("select state from copy_dry_run where id = 1"));
  return result.rows[0]?.state ?? null;
}

/** Creates the state if it's missing. The first writer wins. */
export async function startCopyState(fresh: CopyState) {
  if (!hasDb()) {
    memory ??= fresh;
    return;
  }
  await ensureSchema();
  await withDb((client) =>
    client.query("insert into copy_dry_run (id, state) values (1, $1) on conflict (id) do nothing", [
      JSON.stringify(fresh),
    ]),
  );
}

/** Reads, changes and saves the state as one step. Keep network calls out of `change`. */
export async function changeCopyState<T>(change: (state: CopyState) => T): Promise<T> {
  if (!hasDb()) {
    const run = queue.then(() => {
      if (!memory) throw new Error("Dry run hasn't started");
      const draft = structuredClone(memory);
      const result = change(draft);
      memory = draft;
      return result;
    });
    queue = run.catch(() => undefined);
    return run;
  }
  await ensureSchema();
  return withDb(async (client) => {
    await client.query("begin");
    try {
      const row = await client.query<{ state: CopyState }>("select state from copy_dry_run where id = 1 for update");
      const state = row.rows[0]?.state;
      if (!state) throw new Error("Dry run hasn't started");
      const result = change(state);
      await client.query("update copy_dry_run set state = $1 where id = 1", [JSON.stringify(state)]);
      await client.query("commit");
      return result;
    } catch (err) {
      await client.query("rollback").catch(() => undefined);
      throw err;
    }
  });
}
