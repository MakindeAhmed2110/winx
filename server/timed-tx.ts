import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  toFunctionSelector,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { engineAbi } from "../app/lib/abis.ts";
import { withFaucetSenderLock } from "./faucet.server.ts";
import { loadFaucetPrivateKey } from "./faucet-key.ts";
import { loadTraderPrivateKey } from "./trader-key.ts";
import { coverFee, payFees } from "./fee-tab.ts";
import { minimumWinksFee, refundWinksFee, takeWinksFee, WINKS_MIN_FLOAT, type WinksPermit } from "./winks-fee.ts";
import { refillWinksEth } from "./winks-refill.ts";

const ENGINE = (process.env.VITE_ENGINE ||
  "0xd68542f7adA32875Da19699707f35E546f44A579") as `0x${string}`;
const RPC = process.env.VITE_RPC_URL || process.env.RPC_URL || "https://rpc.mainnet.chain.robinhood.com";
const chainId = Number(process.env.VITE_CHAIN_ID || process.env.CHAIN_ID || 4663);
const chain = defineChain({
  id: chainId,
  name: chainId === 4663 ? "Robinhood Chain" : "Robinhood Chain Testnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
});

/** Arrive this far into the sequencer second. Early enough to be included, late enough to miss the previous one. */
const ARRIVE_MS = 220;
/** Local unix time runs behind the sequencer. Pull the send forward by this much. */
const CLOCK_LEAD_MS = 1_700;
/** Shifted after a miss so the next send aims at the second that was actually mined. */
let leadAdjustMs = 0;

const CLOSE_SELECTOR = toFunctionSelector(
  engineAbi.find((item) => item.type === "function" && item.name === "close")!,
);
const OPEN_SELECTOR = toFunctionSelector(
  engineAbi.find((item) => item.type === "function" && item.name === "open")!,
);

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Mainnet gas is a fraction of a gwei. A 2 gwei cap makes a close look like it costs 0.003 ETH. */
function relayFees(base: bigint) {
  if (chainId === 4663) {
    const maxPriorityFeePerGas = 50_000_000n;
    return { maxPriorityFeePerGas, maxFeePerGas: base + maxPriorityFeePerGas * 2n };
  }
  return { maxPriorityFeePerGas: 1_000_000_000n, maxFeePerGas: base + 2_000_000_000n };
}

function traderAccount() {
  const key = loadTraderPrivateKey();
  if (!key) return null;
  try {
    return privateKeyToAccount(key);
  } catch {
    return null;
  }
}

function chainClient() {
  return createPublicClient({
    chain,
    transport: http(RPC, { batch: false, timeout: 8_000 }),
    cacheTime: 0,
  });
}

/** Local clock minus the chain second, from the earliest block observed. */
async function measureSkew(publicClient: PublicClient) {
  const deadline = Date.now() + 1_500;
  let bestInto = Number.POSITIVE_INFINITY;
  let rtt = 350;
  let ts = 0n;
  while (Date.now() < deadline) {
    const sent = Date.now();
    const block = await publicClient.getBlock({ blockTag: "latest" });
    const recv = Date.now();
    const sampleRtt = Math.max(1, recv - sent);
    const into = recv - Math.round(sampleRtt / 2) - Number(block.timestamp) * 1000;
    if (into > -2_000 && into < bestInto) {
      bestInto = into;
      rtt = sampleRtt;
      ts = block.timestamp;
    }
  }
  if (!Number.isFinite(bestInto)) throw new Error("Could not read the chain clock");
  return { skewMs: bestInto, rtt, ts };
}

async function waitForSecond(publicClient: PublicClient, closedAt: bigint) {
  const { skewMs, rtt } = await measureSkew(publicClient);
  const fireAt =
    Number(closedAt) * 1000 + skewMs + ARRIVE_MS - Math.round(rtt / 2) - CLOCK_LEAD_MS - leadAdjustMs;
  const wait = fireAt - Date.now();
  if (wait > 50_000) throw new Error("Close second is too far away");
  if (wait < -700) throw new Error("Close second already passed");
  if (wait > 0) await sleep(wait);
  return { skewMs, rtt };
}

export function traderAddress(): `0x${string}` | null {
  return traderAccount()?.address ?? null;
}

/** Public address of the wallet that pays ETH for relayed trades. */
export function relayerAddress(): `0x${string}` | null {
  const key = loadFaucetPrivateKey();
  if (!key) return null;
  return privateKeyToAccount(key).address;
}

/**
 * Broadcast a close inside `closedAt`.
 * The proof is valid only for that second, and close() does not check msg.sender,
 * so the faucet key submits it on the clock that already lands on time.
 */
export async function sendCloseInSecond(data: Hex, closedAt: bigint) {
  if (!data.startsWith(CLOSE_SELECTOR)) {
    throw new Error("Only a close can be sent on this timer");
  }
  const key = loadFaucetPrivateKey();
  if (!key) throw new Error("Close relayer is not configured");
  const account = privateKeyToAccount(key);

  const publicClient = chainClient();
  const head = await publicClient.getBlock();
  if (head.timestamp >= closedAt) throw new Error("Close second already passed");
  const base = head.baseFeePerGas ?? 0n;
  const { maxPriorityFeePerGas, maxFeePerGas } = relayFees(base);
  const gas = 1_600_000n;
  const balance = await publicClient.getBalance({ address: account.address });
  if (balance < WINKS_MIN_FLOAT || balance < gas * maxFeePerGas) {
    throw new Error("The Winx fee can't be covered right now.");
  }
  const [pending, latest] = await Promise.all([
    publicClient.getTransactionCount({ address: account.address, blockTag: "pending" }),
    publicClient.getTransactionCount({ address: account.address, blockTag: "latest" }),
  ]);
  let nonce = BigInt(pending > latest ? pending : latest);

  // Wake and broadcast immediately. Extra RPC after the timer pushed the last close into the next second.
  await waitForSecond(publicClient, closedAt);

  const hash = await withFaucetSenderLock(async () => {
    const wallet = createWalletClient({
      account,
      chain,
      transport: http(RPC, { batch: false, timeout: 8_000 }),
    });
    const tx = {
      account,
      chain,
      to: ENGINE,
      data,
      gas,
      maxPriorityFeePerGas,
      maxFeePerGas,
    } as const;
    try {
      return await wallet.sendTransaction({ ...tx, nonce });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/nonce too low/i.test(message)) throw error;
      const stated = message.match(/state:\s*(\d+)/);
      const bumped = stated ? BigInt(stated[1]) : nonce + 1n;
      const again = await publicClient.getTransactionCount({
        address: account.address,
        blockTag: "pending",
      });
      nonce = bumped > again ? bumped : again > nonce ? again : nonce + 1n;
      return wallet.sendTransaction({ ...tx, nonce });
    }
  });

  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 20_000 });
  const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
  const deltaMs = Number(block.timestamp - closedAt) * 1000;
  if (deltaMs !== 0) leadAdjustMs = Math.max(-4_000, Math.min(4_000, leadAdjustMs + deltaMs));
  console.info(
    `[close] aimed ${closedAt} included ${block.timestamp} ${receipt.status} ${hash}`,
  );
  return {
    hash,
    timestamp: block.timestamp,
    status: receipt.status,
    matched: block.timestamp === closedAt && receipt.status === "success",
  };
}

/**
 * Broadcast a Groth16-proved open() when a private limit order hits its price.
 * PerpEngine.open() does not check msg.sender (owner is bound inside the proof),
 * so the relayer submits it without requiring an interactive wallet prompt.
 */
export async function sendRelayedOpen(data: Hex) {
  if (!data.startsWith(OPEN_SELECTOR)) {
    throw new Error("Only an open can be relayed here");
  }
  const key = loadFaucetPrivateKey();
  if (!key) throw new Error("Open relayer is not configured");
  const account = privateKeyToAccount(key);

  const publicClient = chainClient();
  const head = await publicClient.getBlock();
  const base = head.baseFeePerGas ?? 0n;
  const { maxPriorityFeePerGas, maxFeePerGas } = relayFees(base);
  const gas = 1_600_000n;
  const balance = await publicClient.getBalance({ address: account.address });
  if (balance < WINKS_MIN_FLOAT || balance < gas * maxFeePerGas) {
    throw new Error("The Winx fee can't be covered right now.");
  }

  const hash = await withFaucetSenderLock(async () => {
    const [pending, latest] = await Promise.all([
      publicClient.getTransactionCount({ address: account.address, blockTag: "pending" }),
      publicClient.getTransactionCount({ address: account.address, blockTag: "latest" }),
    ]);
    let nonce = pending > latest ? pending : latest;
    const wallet = createWalletClient({
      account,
      chain,
      transport: http(RPC, { batch: false, timeout: 8_000 }),
    });
    const tx = {
      account,
      chain,
      to: ENGINE,
      data,
      gas,
      maxPriorityFeePerGas,
      maxFeePerGas,
    } as const;
    try {
      return await wallet.sendTransaction({ ...tx, nonce });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/nonce too low/i.test(message)) throw error;
      const stated = message.match(/state:\s*(\d+)/);
      const bumped = stated ? Number(stated[1]) : nonce + 1;
      const again = await publicClient.getTransactionCount({
        address: account.address,
        blockTag: "pending",
      });
      nonce = Math.max(bumped, again, nonce + 1);
      return wallet.sendTransaction({ ...tx, nonce });
    }
  });

  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 25_000 });
  const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
  console.info(`[limit-open] included ${block.timestamp} ${receipt.status} ${hash}`);
  return {
    hash,
    timestamp: block.timestamp,
    status: receipt.status,
    ok: receipt.status === "success",
  };
}

/**
 * Take the Winx fee, then submit the open. The fee is swapped back to ETH
 * afterwards. A failed swap leaves the fee as USDG on the relayer; the open
 * still stands.
 */
export async function relayOpenWithWinksFee(data: Hex, fee: WinksPermit) {
  await takeWinksFee(fee);
  try {
    const sent = await sendRelayedOpen(data);
    if (!sent.ok) throw new Error("The order did not land.");
    await refillWinksEth(fee.value).catch((error) => {
      console.info("[winks] refill skipped", error instanceof Error ? error.message.split("\n")[0] : "failed");
    });
    return sent;
  } catch (error) {
    await refundWinksFee(fee.owner, fee.value).catch(() => undefined);
    throw error;
  }
}

/** Submit an open with Winx paying for it. The fee goes on the wallet's tab (fee-tab.ts). */
export async function relayCoveredOpen(
  data: Hex,
  claim: { owner: `0x${string}`; fee: bigint; deadline: string; signature: Hex },
) {
  if (!data.startsWith(OPEN_SELECTOR)) throw new Error("Only an open can be relayed here");
  const relayer = relayerAddress();
  if (!relayer) throw new Error("Open relayer is not configured");
  return coverFee(
    { ...claim, data },
    await minimumWinksFee(),
    async () => {
      await chainClient()
        .call({ account: relayer, to: ENGINE, data, gas: 1_600_000n })
        .catch(() => {
          throw new Error("The order would not go through. Try again.");
        });
    },
    () => sendRelayedOpen(data),
  );
}

/** Take back covered fees with the wallet's permit. Returns what is still owed. */
export async function collectCoveredFees(fee: WinksPermit) {
  const left = await payFees(fee.owner, fee.value, () => takeWinksFee(fee, 1n));
  await refillWinksEth(fee.value).catch((error) => {
    console.info("[winks] refill skipped", error instanceof Error ? error.message.split("\n")[0] : "failed");
  });
  return left;
}

/** Zero-value self transfer used to prove a broadcast lands in a chosen second. */
export async function probeTiming() {
  const account = traderAccount();
  if (!account) throw new Error("Trader key is not configured");
  const publicClient = chainClient();
  const head = await publicClient.getBlock();
  const target = head.timestamp + 5n;
  const aimed = await waitForSecond(publicClient, target);

  const wallet = createWalletClient({
    account,
    chain,
    transport: http(RPC, { batch: false, timeout: 8_000 }),
  });
  const hash = await wallet.sendTransaction({
    account,
    chain,
    to: account.address,
    value: 0n,
    gas: 21_000n,
    maxPriorityFeePerGas: 2_000_000_000n,
    maxFeePerGas: 30_000_000_000n,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 20_000 });
  const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
  return {
    address: account.address,
    head: head.timestamp.toString(),
    target: target.toString(),
    included: block.timestamp.toString(),
    delta: (block.timestamp - target).toString(),
    skewMs: aimed.skewMs,
    rtt: aimed.rtt,
    hash,
    status: receipt.status,
  };
}
