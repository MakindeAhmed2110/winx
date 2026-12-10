/**
 * Separate trades on Hyperliquid.
 *
 * Hyperliquid keeps one position per coin: a second BTC long is added to the
 * first. Winx keeps them apart itself. Every Winx order carries a client
 * order id ("cloid") that names the trade ("lot") it opens, closes or
 * protects; the trades are rebuilt from the account's fill history, so they
 * show the same on any device.
 *
 * cloid (16 bytes): "WIN" (3) | kind (1) | lot id (10) | nonce (2)
 */

export type LotKind = "open" | "close" | "tp" | "sl";
const KIND_BYTE: Record<LotKind, string> = { open: "01", close: "02", tp: "03", sl: "04" };
const BYTE_KIND: Record<string, LotKind> = { "01": "open", "02": "close", "03": "tp", "04": "sl" };
const PREFIX = "57494e"; // "WIN"

const hex = (bytes: number) => {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
};

/** A new trade id (20 hex chars). */
export const newLotId = () => hex(10);

export function lotCloid(kind: LotKind, lotId: string): `0x${string}` {
  return `0x${PREFIX}${KIND_BYTE[kind]}${lotId}${hex(2)}`;
}

export function readCloid(cloid: string | null | undefined): { kind: LotKind; lotId: string } | null {
  if (!cloid) return null;
  const c = cloid.toLowerCase();
  if (c.length !== 34 || !c.startsWith(`0x${PREFIX}`)) return null;
  const kind = BYTE_KIND[c.slice(8, 10)];
  return kind ? { kind, lotId: c.slice(10, 30) } : null;
}

// Triggered TP/SL orders may fill without their cloid; remember which trade
// each of our orders belonged to while it was open.
const OID_KEY = "winx.hl.oidLots";
let oidLots: Record<string, string> | null = null;
function oidMap() {
  if (oidLots) return oidLots;
  try {
    oidLots = JSON.parse(localStorage.getItem(OID_KEY) || "{}") as Record<string, string>;
  } catch {
    oidLots = {};
  }
  return oidLots;
}
export function rememberOrderLots(orders: { oid: number; cloid?: string | null }[]) {
  const map = oidMap();
  let changed = false;
  for (const o of orders) {
    const tag = readCloid(o.cloid);
    if (tag && map[o.oid] !== `${tag.kind}:${tag.lotId}`) {
      map[o.oid] = `${tag.kind}:${tag.lotId}`;
      changed = true;
    }
  }
  if (!changed) return;
  // Keep the newest few hundred.
  const keys = Object.keys(map);
  if (keys.length > 500) for (const k of keys.slice(0, keys.length - 500)) delete map[k];
  try {
    localStorage.setItem(OID_KEY, JSON.stringify(map));
  } catch {
    // Only a fallback.
  }
}
function tagFor(fill: { oid: number; cloid?: string | null }) {
  const direct = readCloid(fill.cloid);
  if (direct) return direct;
  const saved = oidMap()[fill.oid];
  if (!saved) return null;
  const [kind, lotId] = saved.split(":");
  return { kind: kind as LotKind, lotId };
}

export type Lot = {
  /** Our trade id, or "oid:<n>" for an order placed outside Winx. */
  id: string;
  coin: string;
  isLong: boolean;
  /** Coins still open. */
  size: number;
  /** Average entry of what's still open. */
  entry: number;
  openedAt: number;
};

type Fill = {
  coin: string;
  px: string;
  sz: string;
  side: "B" | "A";
  time: number;
  startPosition: string;
  oid: number;
  tid: number;
  cloid?: string | null;
};

const EPS = 1e-9;

/**
 * The open trades for one coin, rebuilt from its fills and matched to the
 * live position size (`szi`, signed) and entry.
 */
export function lotsForCoin(coin: string, fills: Fill[], szi: number, liveEntry: number): Lot[] {
  if (Math.abs(szi) < EPS) return [];
  const mine = fills.filter((f) => f.coin === coin).sort((a, b) => a.time - b.time || a.tid - b.tid);

  // Only fills since the position last started from flat matter.
  let start = 0;
  for (let i = mine.length - 1; i >= 0; i--) {
    const before = Number(mine[i].startPosition);
    const after = before + (mine[i].side === "B" ? 1 : -1) * Number(mine[i].sz);
    if (Math.abs(before) < EPS || Math.sign(before) !== Math.sign(after)) {
      start = i;
      break;
    }
  }

  let lots: Lot[] = [];
  for (const f of mine.slice(start)) {
    const before = Number(f.startPosition);
    const delta = (f.side === "B" ? 1 : -1) * Number(f.sz);
    const px = Number(f.px);
    const tag = tagFor(f);
    const opens = Math.abs(before) < EPS || Math.sign(delta) === Math.sign(before);
    if (Math.abs(before) >= EPS && Math.sign(before + delta) !== Math.sign(before) && Math.abs(before + delta) > EPS) {
      // Flipped through zero: everything closed, the rest opens a new trade.
      lots = [];
      lots.push(open(coin, tag, f, Math.abs(before + delta), px));
      continue;
    }
    if (opens) {
      const id = tag?.kind === "open" ? tag.lotId : `oid:${f.oid}`;
      const lot = lots.find((l) => l.id === id);
      const sz = Math.abs(delta);
      if (lot) {
        lot.entry = (lot.entry * lot.size + px * sz) / (lot.size + sz);
        lot.size += sz;
      } else {
        lots.push(open(coin, tag, f, sz, px, id));
      }
    } else {
      // Reduces: the named trade first, then oldest first.
      let left = Math.abs(delta);
      const target = tag && tag.kind !== "open" ? lots.find((l) => l.id === tag.lotId) : undefined;
      for (const lot of target ? [target, ...lots.filter((l) => l !== target)] : lots) {
        if (left <= EPS) break;
        const take = Math.min(lot.size, left);
        lot.size -= take;
        left -= take;
      }
      lots = lots.filter((l) => l.size > EPS);
    }
  }

  // Line up with what Hyperliquid actually holds (old fills can be missing).
  const isLong = szi > 0;
  lots = lots.filter((l) => l.isLong === isLong);
  const live = Math.abs(szi);
  let total = lots.reduce((s, l) => s + l.size, 0);
  if (total > live + EPS) {
    let extra = total - live;
    for (const lot of lots) {
      const take = Math.min(lot.size, extra);
      lot.size -= take;
      extra -= take;
    }
    lots = lots.filter((l) => l.size > EPS);
    total = live;
  }
  if (live - total > EPS) {
    const missing = live - total;
    // Entry that makes the trades average to Hyperliquid's entry.
    const known = lots.reduce((s, l) => s + l.size * l.entry, 0);
    const px = (liveEntry * live - known) / missing;
    lots.unshift({
      id: "untracked",
      coin,
      isLong,
      size: missing,
      entry: Number.isFinite(px) && px > 0 ? px : liveEntry,
      openedAt: 0,
    });
  }
  return lots;
}

function open(
  coin: string,
  tag: { kind: LotKind; lotId: string } | null,
  f: Fill,
  size: number,
  px: number,
  id = tag?.kind === "open" ? tag.lotId : `oid:${f.oid}`,
): Lot {
  return { id, coin, isLong: f.side === "B", size, entry: px, openedAt: f.time };
}
