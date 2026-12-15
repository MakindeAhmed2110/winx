import { readCloid } from "./hyperliquid/lots";

const seen = new Set<number>();
let queue: { tid: number; oid: number; tries: number }[] = [];
let user = "";
let pumping = false;

async function pump() {
  if (pumping || !queue.length || !user) return;
  pumping = true;
  const batch = queue.splice(0, 40);
  const who = user;
  try {
    const res = await fetch("/api/desk", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        action: "hl",
        user: who,
        fills: batch.map(({ tid, oid }) => ({ tid, oid })),
      }),
    });
    if (res.status >= 500) {
      for (const fill of batch) {
        seen.delete(fill.tid);
        if (fill.tries < 3) queue.unshift({ ...fill, tries: fill.tries + 1 });
      }
    }
  } catch {
    for (const fill of batch) {
      seen.delete(fill.tid);
      if (fill.tries < 3) queue.unshift({ ...fill, tries: fill.tries + 1 });
    }
  } finally {
    pumping = false;
    if (queue.length) window.setTimeout(() => void pump(), 1_500);
  }
}

/** Reports Winx fills on Hyperliquid. The server checks them and keeps the count, not the wallet. */
export function noteHyperliquidFills(
  address: string,
  fills: { tid?: number; oid?: number; cloid?: string | null; time?: number }[],
) {
  const fresh = fills
    .filter(
      (fill) =>
        typeof fill.tid === "number" &&
        typeof fill.oid === "number" &&
        readCloid(fill.cloid) &&
        !seen.has(fill.tid),
    )
    .sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
  if (!fresh.length) return;
  user = address;
  for (const fill of fresh) {
    if (queue.length >= 200) break;
    seen.add(fill.tid!);
    queue.push({ tid: fill.tid!, oid: fill.oid!, tries: 0 });
  }
  void pump();
}
