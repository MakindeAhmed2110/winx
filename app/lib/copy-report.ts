import { addressToOwner } from "./privacy/commitments";
import type { LocalPosition } from "./privacy/notes";

const sent = new Set<string>();

function post(body: unknown) {
  return fetch("/api/copy", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    keepalive: true,
  });
}

/**
 * Tells Winx's server about open Private trades, for the Hyperliquid copy dry
 * run. The server recomputes the sealed position from these details, so a
 * false one is refused. Never blocks or fails a trade.
 */
export function reportPositions(address: `0x${string}`, positions: LocalPosition[]) {
  for (const pos of positions) {
    if (sent.has(pos.commitment)) continue;
    sent.add(pos.commitment);
    void post({
      action: "open",
      position: {
        commitment: pos.commitment,
        marketId: pos.marketId,
        isLong: pos.isLong,
        leverage: pos.leverage,
        size: pos.size,
        entryPrice: pos.entryPrice,
        posBlinding: pos.posBlinding,
        openedAt: pos.openedAt,
        owner: addressToOwner(address).toString(),
        fundingIndexEntry: pos.fundingIndexEntry || "0",
      },
    })
      .then((res) => {
        if (res.status >= 500) sent.delete(pos.commitment);
      })
      .catch(() => sent.delete(pos.commitment));
  }
}

/** Makes the dry run notice a close now instead of on its next pass. */
export function reportClose() {
  void post({ action: "sync" }).catch(() => undefined);
}
