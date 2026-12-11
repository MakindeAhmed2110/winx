/** Signed by the wallet that owns the position. The server rebuilds this exact text. */
export type StopBody = {
  commitment: string;
  marketId: number;
  isLong: boolean;
  leverage: number;
  size: string;
  margin: string;
  entryPrice: string;
  posBlinding: string;
  openedAt: string;
  fundingIndexEntry: string;
  takeProfitPrice?: string;
  stopLossPrice?: string;
};

export function registerMessage(address: string, stop: StopBody) {
  return [
    "Winx stop register v1",
    address.toLowerCase(),
    stop.commitment.toLowerCase(),
    stop.takeProfitPrice ?? "",
    stop.stopLossPrice ?? "",
    stop.posBlinding,
    stop.size,
    stop.margin,
    stop.entryPrice,
    stop.openedAt,
    stop.fundingIndexEntry || "0",
    stop.isLong ? "1" : "0",
    String(stop.marketId),
    String(stop.leverage),
  ].join("\n");
}

export function claimMessage(address: string, ts: number, commitments: string[]) {
  const list = [...commitments].map((c) => c.toLowerCase()).sort();
  return `Winx stop claim v1\n${address.toLowerCase()}\n${ts}\n${list.join(",")}`;
}
