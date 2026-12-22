import { createPublicClient, http, parseEther, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadFaucetPrivateKey } from "./faucet-key.ts";
import { RECEIPT_POLL } from "./chain-timing.ts";
import { withFaucetSenderLock } from "./faucet.server.ts";

const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as const;

const RPC = process.env.VITE_RPC_URL || process.env.RPC_URL || "https://rpc.mainnet.chain.robinhood.com";
const PROOF_GAS = 1_600_000n;
const EXTRA_GAS = 230_000n;
const ROUND_UP = 1.5;
export const WINKS_MIN_FLOAT = parseEther("0.0005");

const permitAbi = [
  {
    type: "function",
    name: "permit",
    stateMutability: "nonpayable",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
      { name: "value", type: "uint256" },
      { name: "deadline", type: "uint256" },
      { name: "v", type: "uint8" },
      { name: "r", type: "bytes32" },
      { name: "s", type: "bytes32" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "transferFrom",
    stateMutability: "nonpayable",
    inputs: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;

function client() {
  return createPublicClient({ ...RECEIPT_POLL, transport: http(RPC, { timeout: 12_000 }) });
}

let cachedFee: { at: number; raw: bigint } | null = null;

/** Smallest USDG fee that covers this open and buying the ETH back. */
export async function minimumWinksFee(): Promise<bigint> {
  if (cachedFee && Date.now() - cachedFee.at < 20_000) return cachedFee.raw;
  const publicClient = client();
  const block = await publicClient.getBlock();
  const base = block.baseFeePerGas ?? 20_000_000n;
  const wei = (PROOF_GAS + EXTRA_GAS) * base;
  const eth = Number(wei) / 1e18;
  const res = await fetch("https://api.hyperliquid.xyz/info", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "allMids" }),
  });
  const mids = (await res.json()) as { ETH?: string };
  const px = Number(mids?.ETH);
  if (!Number.isFinite(px) || px <= 0) throw new Error("Couldn't price the Winx fee.");
  const raw = BigInt(Math.max(10_000, Math.ceil(eth * px * ROUND_UP * 1e6)));
  cachedFee = { at: Date.now(), raw };
  return raw;
}

export type WinksPermit = {
  owner: Address;
  value: bigint;
  deadline: bigint;
  v: number;
  r: Hex;
  s: Hex;
};

/**
 * Take the signed Winx fee into the relayer wallet. The open is sent after this.
 * Covered fees paid back at unshield come in here too, with their own minimum.
 */
export async function takeWinksFee(fee: WinksPermit, minimum?: bigint): Promise<Hex> {
  const key = loadFaucetPrivateKey();
  if (!key) throw new Error("Open relayer is not configured");
  const account = privateKeyToAccount(key);
  const publicClient = client();
  const balance = await publicClient.getBalance({ address: account.address });
  if (balance < WINKS_MIN_FLOAT) throw new Error("The Winx fee can't be covered right now.");
  const least = minimum ?? (await minimumWinksFee());
  if (fee.value < least) throw new Error("The Winx fee changed. Confirm it again.");

  const { createWalletClient, defineChain } = await import("viem");
  const chainId = Number(process.env.VITE_CHAIN_ID || process.env.CHAIN_ID || 4663);
  const chain = defineChain({
    id: chainId,
    name: "Robinhood Chain",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [RPC] } },
  });
  const wallet = createWalletClient({ account, chain, transport: http(RPC, { timeout: 12_000 }) });
  // The relayer also swaps earlier fees back in the background: take turns, so
  // two transactions never get the same number.
  const permitHash = await withFaucetSenderLock(() =>
    wallet.writeContract({
      address: USDG,
      abi: permitAbi,
      functionName: "permit",
      args: [fee.owner, account.address, fee.value, fee.deadline, fee.v, fee.r, fee.s],
    }),
  );
  await publicClient.waitForTransactionReceipt({ hash: permitHash });
  const pull = await withFaucetSenderLock(() =>
    wallet.writeContract({
      address: USDG,
      abi: permitAbi,
      functionName: "transferFrom",
      args: [fee.owner, account.address, fee.value],
    }),
  );
  const receipt = await publicClient.waitForTransactionReceipt({ hash: pull });
  if (receipt.status !== "success") throw new Error("The Winx fee was not paid. Nothing was sent.");
  return pull;
}

/** Give a collected fee back when the open does not land. */
export async function refundWinksFee(owner: Address, value: bigint) {
  const key = loadFaucetPrivateKey();
  if (!key) return;
  const account = privateKeyToAccount(key);
  const { createWalletClient, defineChain } = await import("viem");
  const chainId = Number(process.env.VITE_CHAIN_ID || process.env.CHAIN_ID || 4663);
  const chain = defineChain({
    id: chainId,
    name: "Robinhood Chain",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [RPC] } },
  });
  const wallet = createWalletClient({ account, chain, transport: http(RPC, { timeout: 12_000 }) });
  const hash = await wallet.writeContract({
    address: USDG,
    abi: [
      {
        type: "function",
        name: "transfer",
        stateMutability: "nonpayable",
        inputs: [{ type: "address" }, { type: "uint256" }],
        outputs: [{ type: "bool" }],
      },
    ] as const,
    functionName: "transfer",
    args: [owner, value],
  });
  await client().waitForTransactionReceipt({ hash });
}
