/**
 * Robinhood Chain makes a block about every 250 ms. viem doesn't know that for
 * a chain defined here and looks for a receipt every 4 seconds, which made each
 * wait on this server up to 4 seconds long. Pass this to every client that waits.
 */
export const RECEIPT_POLL = { pollingInterval: 250 } as const;

type RequestContext = { waitUntil?: (promise: Promise<unknown>) => void };

/**
 * Runs work the user doesn't need to wait for, after the answer is sent.
 * Vercel stops a function once it has answered unless it is told to wait (this
 * is what `waitUntil` in @vercel/functions reads). If it can't be told, the
 * work is awaited as before, so it is never lost.
 */
export async function afterResponse(label: string, work: () => Promise<unknown>): Promise<void> {
  const task = work().catch((error) => {
    console.info(`${label} skipped`, error instanceof Error ? error.message.split("\n")[0] : "failed");
  });
  const holder = (globalThis as unknown as Record<symbol, { get?: () => RequestContext | undefined } | undefined>)[
    Symbol.for("@vercel/request-context")
  ];
  const context = holder?.get?.();
  if (context?.waitUntil) context.waitUntil(task);
  else if (process.env.VERCEL) await task;
}
