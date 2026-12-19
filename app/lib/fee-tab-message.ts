/** What a wallet signs so Winx covers an order's fee. Shared by the site and the server. */
export function coverFeeMessage(args: { owner: string; orderHash: string; fee: string; deadline: string }) {
  return [
    `Winx covers the $${(Number(args.fee) / 1e6).toFixed(2)} fee for this order.`,
    "You pay it back when you unshield.",
    "",
    `Wallet: ${args.owner.toLowerCase()}`,
    `Order: ${args.orderHash.toLowerCase()}`,
    `Fee: ${args.fee}`,
    `Expires: ${args.deadline}`,
  ].join("\n");
}

/** What a wallet signs to see its own total. The total hints at how often it trades, so it isn't public. */
export function viewFeesMessage(args: { owner: string; deadline: string }) {
  return ["Show the Winx fees I owe.", "", `Wallet: ${args.owner.toLowerCase()}`, `Expires: ${args.deadline}`].join("\n");
}
