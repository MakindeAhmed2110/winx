import { keccak256, recoverMessageAddress, type Address, type Hex } from "viem";
import { coverFeeMessage, viewFeesMessage } from "../app/lib/fee-tab-message.ts";
import { hasDb, withDb } from "./backup-db.ts";

/**
 * Winx covers the fee of a Private order, and the wallet pays the total back
 * when it unshields. Nothing on chain enforces that, so what can be lost is
 * capped: per wallet, and per day over everyone.
 */
export const WALLET_LIMIT_RAW = 1_000_000n;
export const DAY_LIMIT_RAW = 1_000_000n;

type Kind = "fee" | "paid";
/** void: covered but the order didn't land. Not owed, but still counted in the day's limit. */
type Status = "pending" | "done" | "void";
type Row = { id: string; wallet: string; kind: Kind; amount: bigint; status: Status; tx: string | null; at: number };

/** The wallet or the day is at its limit. The site then asks for the fee the usual way. */
export class TabFull extends Error {}

const memory = new Map<string, Row>();
/** Without a database the total would be forgotten between requests, so only a local server may use memory. */
const memoryAllowed = () => process.env.WINX_FEE_TAB_MEMORY === "1" && process.env.VERCEL !== "1";
const available = () => hasDb() || memoryAllowed();

let schemaReady: Promise<void> | null = null;
function ensureSchema() {
  if (!hasDb()) return Promise.resolve();
  schemaReady ??= withDb(async (client) => {
    await client.query(`
      create table if not exists winx_fee_tab (
        id text primary key,
        wallet text not null,
        kind text not null,
        amount bigint not null,
        status text not null,
        tx text,
        at timestamptz not null default now()
      )
    `);
    await client.query("create index if not exists winx_fee_tab_wallet on winx_fee_tab (wallet)");
  }).catch((err) => {
    schemaReady = null;
    throw err;
  });
  return schemaReady;
}

const DAY_MS = 24 * 60 * 60_000;
const owedSql = `
  coalesce(sum(amount) filter (where wallet = $1 and kind = 'fee' and status <> 'void'), 0)
  - coalesce(sum(amount) filter (where wallet = $1 and kind = 'paid' and status <> 'void'), 0)`;
const daySql = "coalesce(sum(amount) filter (where kind = 'fee' and at > now() - interval '24 hours'), 0)";

function memoryOwed(wallet: string) {
  let sum = 0n;
  for (const r of memory.values()) {
    if (r.wallet === wallet && r.status !== "void") sum += r.kind === "fee" ? r.amount : -r.amount;
  }
  return sum;
}
function memoryDay() {
  let sum = 0n;
  for (const r of memory.values()) if (r.kind === "fee" && Date.now() - r.at < DAY_MS) sum += r.amount;
  return sum;
}

async function owed(wallet: string): Promise<bigint> {
  const key = wallet.toLowerCase();
  if (!hasDb()) return memoryOwed(key);
  await ensureSchema();
  const result = await withDb((client) => client.query<{ owed: string }>(`select (${owedSql})::text as owed from winx_fee_tab`, [key]));
  return BigInt(result.rows[0]?.owed ?? "0");
}

let dayCache: { at: number; open: boolean } | null = null;
/** Whether Winx can cover another fee today. False when anything about it is unavailable. */
export async function tabOpen(fee: bigint): Promise<boolean> {
  if (!available()) return false;
  if (dayCache && Date.now() - dayCache.at < 15_000) return dayCache.open;
  try {
    let day: bigint;
    if (!hasDb()) day = memoryDay();
    else {
      await ensureSchema();
      const result = await withDb((client) => client.query<{ day: string }>(`select (${daySql})::text as day from winx_fee_tab`));
      day = BigInt(result.rows[0]?.day ?? "0");
    }
    dayCache = { at: Date.now(), open: day + fee <= DAY_LIMIT_RAW };
  } catch (error) {
    console.info("[fee-tab]", error instanceof Error ? error.message.split("\n")[0] : "unavailable");
    dayCache = { at: Date.now(), open: false };
  }
  return dayCache.open;
}

/** Books a fee before the order is sent. One at a time, so two orders at once can't both pass the limits. */
async function book(id: string, wallet: string, fee: bigint) {
  const full = (walletOwes: bigint, day: bigint) => {
    if (walletOwes + fee > WALLET_LIMIT_RAW) {
      throw new TabFull("Winx has covered $1 of fees for you. Unshield to pay them back, then trade again.");
    }
    if (day + fee > DAY_LIMIT_RAW) throw new TabFull("Winx has covered its limit of fees for today.");
  };
  if (!hasDb()) {
    if (memory.has(id)) throw new Error("This order was already sent.");
    full(memoryOwed(wallet), memoryDay());
    memory.set(id, { id, wallet, kind: "fee", amount: fee, status: "pending", tx: null, at: Date.now() });
    return;
  }
  await ensureSchema();
  await withDb(async (client) => {
    await client.query("begin");
    try {
      await client.query("select pg_advisory_xact_lock(hashtext('winx_fee_tab'))");
      const sums = await client.query<{ owed: string; day: string }>(
        `select (${owedSql})::text as owed, (${daySql})::text as day from winx_fee_tab`,
        [wallet],
      );
      full(BigInt(sums.rows[0]?.owed ?? "0"), BigInt(sums.rows[0]?.day ?? "0"));
      const added = await client.query(
        `insert into winx_fee_tab (id, wallet, kind, amount, status) values ($1, $2, 'fee', $3, 'pending')
         on conflict (id) do nothing`,
        [id, wallet, fee.toString()],
      );
      if (added.rowCount !== 1) throw new Error("This order was already sent.");
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    }
  });
}

async function setStatus(id: string, status: Status, tx: string | null) {
  if (!hasDb()) {
    const row = memory.get(id);
    if (row) Object.assign(row, { status, tx });
    return;
  }
  await withDb((client) => client.query("update winx_fee_tab set status = $2, tx = $3 where id = $1", [id, status, tx]));
}

const soon = (deadline: string) => {
  const left = Number(deadline) - Date.now() / 1000;
  return left > 0 && left < 60 * 60;
};

async function signedBy(owner: string, message: string, signature: Hex) {
  const signer = await recoverMessageAddress({ message, signature }).catch(() => null);
  if (signer?.toLowerCase() !== owner.toLowerCase()) throw new Error("The signature doesn't match your wallet.");
}

/**
 * Covers one order's fee. `send` submits the order and says whether it landed.
 * The order's own data is its id, so the same order can't be booked twice.
 */
export async function coverFee<T extends { ok: boolean; hash: string }>(
  claim: { owner: Address; fee: bigint; deadline: string; signature: Hex; data: Hex },
  least: bigint,
  /** Throws when the order would fail. Runs before the fee is booked, so a bad order costs nothing. */
  check: () => Promise<void>,
  send: () => Promise<T>,
): Promise<T> {
  if (!available()) throw new TabFull("Winx can't cover fees right now.");
  const orderHash = keccak256(claim.data);
  if (!soon(claim.deadline)) throw new Error("The order took too long to sign. Try again.");
  await signedBy(
    claim.owner,
    coverFeeMessage({ owner: claim.owner, orderHash, fee: claim.fee.toString(), deadline: claim.deadline }),
    claim.signature,
  );
  if (claim.fee < least || claim.fee > least * 3n) throw new Error("The Winx fee changed. Try again.");
  await check();
  await book(orderHash, claim.owner.toLowerCase(), claim.fee);
  dayCache = null;
  let sent: T;
  try {
    sent = await send();
    if (!sent.ok) throw new Error("The order did not land.");
  } catch (error) {
    await setStatus(orderHash, "void", null).catch(() => undefined);
    throw error;
  }
  await setStatus(orderHash, "done", sent.hash).catch((error) => console.error("[fee-tab] booked as pending", error));
  return sent;
}

/** The wallet's own total, shown only to the wallet. */
export async function viewFees(claim: { owner: Address; deadline: string; signature: Hex }): Promise<bigint> {
  if (!available()) return 0n;
  if (!soon(claim.deadline)) throw new Error("That request expired. Try again.");
  await signedBy(claim.owner, viewFeesMessage(claim), claim.signature);
  const total = await owed(claim.owner);
  return total > 0n ? total : 0n;
}

/** Takes a payment of what is owed. `collect` moves the money, and returns the transaction. */
export async function payFees(owner: Address, value: bigint, collect: () => Promise<Hex>): Promise<bigint> {
  const wallet = owner.toLowerCase();
  const total = await owed(wallet);
  if (total <= 0n) throw new Error("You don't owe any Winx fees.");
  if (value <= 0n || value > total) throw new Error("That isn't what you owe. Try again.");
  const tx = await collect();
  const row: Row = { id: tx, wallet, kind: "paid", amount: value, status: "done", tx, at: Date.now() };
  if (!hasDb()) memory.set(tx, row);
  else {
    const save = () =>
      withDb((client) =>
        client.query(
          `insert into winx_fee_tab (id, wallet, kind, amount, status, tx) values ($1, $2, 'paid', $3, 'done', $1)
           on conflict (id) do nothing`,
          [tx, wallet, value.toString()],
        ),
      );
    // The money has moved: a lost row here would charge the wallet twice.
    await save().catch(save);
  }
  return total - value;
}
