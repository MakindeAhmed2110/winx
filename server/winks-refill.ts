import { createPublicClient, createWalletClient, defineChain, http, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadFaucetPrivateKey } from "./faucet-key.ts";
import { RECEIPT_POLL } from "./chain-timing.ts";
import { withFaucetSenderLock } from "./faucet.server.ts";

const RPC = process.env.VITE_RPC_URL || process.env.RPC_URL || "https://rpc.mainnet.chain.robinhood.com";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const NATIVE = "0x0000000000000000000000000000000000000000";

/**
 * Swap the Winx fee just collected back into ETH for the relayer.
 * Skips the swap when the quote would return less than the fee was worth.
 */
export async function refillWinksEth(usdgRaw: bigint) {
  const key = loadFaucetPrivateKey();
  if (!key || usdgRaw < 10_000n) return;
  const account = privateKeyToAccount(key);
  const params = new URLSearchParams({
    fromChain: "4663",
    toChain: "4663",
    fromToken: USDG,
    toToken: NATIVE,
    fromAmount: usdgRaw.toString(),
    fromAddress: account.address,
    toAddress: account.address,
    integrator: "winx",
    slippage: "0.03",
  });
  const res = await fetch(`https://li.quest/v1/quote?${params}`);
  const step = (await res.json()) as {
    message?: string;
    transactionRequest?: { to?: string; data?: string; value?: string; gasLimit?: string };
    estimate?: { toAmount?: string; approvalAddress?: string };
  };
  const tx = step.transactionRequest;
  const out = BigInt(step.estimate?.toAmount || "0");
  if (!res.ok || !tx?.to || !tx.data || out === 0n) {
    throw new Error(step.message || "No route back to ETH");
  }
  const priceRes = await fetch("https://api.hyperliquid.xyz/info", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ type: "allMids" }),
  });
  const mids = (await priceRes.json()) as { ETH?: string };
  const px = Number(mids?.ETH);
  const back = (Number(out) / 1e18) * px;
  const paid = Number(usdgRaw) / 1e6;
  if (!Number.isFinite(px) || back < paid * 0.9) {
    throw new Error("Buying the ETH back costs more than the Winx fee.");
  }

  const chainId = Number(process.env.VITE_CHAIN_ID || process.env.CHAIN_ID || 4663);
  const chain = defineChain({
    id: chainId,
    name: "Robinhood Chain",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [RPC] } },
  });
  const publicClient = createPublicClient({ ...RECEIPT_POLL, transport: http(RPC, { timeout: 20_000 }) });
  const wallet = createWalletClient({ account, chain, transport: http(RPC, { timeout: 20_000 }) });
  const spender = step.estimate?.approvalAddress as Address | undefined;
  if (spender) {
    const allowance = await publicClient.readContract({
      address: USDG,
      abi: [
        {
          type: "function",
          name: "allowance",
          stateMutability: "view",
          inputs: [{ type: "address" }, { type: "address" }],
          outputs: [{ type: "uint256" }],
        },
      ] as const,
      functionName: "allowance",
      args: [account.address, spender],
    });
    if (allowance < usdgRaw) {
      const approval = await withFaucetSenderLock(() =>
        wallet.writeContract({
          address: USDG,
          abi: [
            {
              type: "function",
              name: "approve",
              stateMutability: "nonpayable",
              inputs: [{ type: "address" }, { type: "uint256" }],
              outputs: [{ type: "bool" }],
            },
          ] as const,
          functionName: "approve",
          args: [spender, usdgRaw],
        }),
      );
      await publicClient.waitForTransactionReceipt({ hash: approval });
    }
  }
  const { to, data } = tx;
  const hash = await withFaucetSenderLock(() =>
    wallet.sendTransaction({
      account,
      chain,
      to: to as Address,
      data: data as `0x${string}`,
      value: BigInt(tx.value || "0"),
      gas: tx.gasLimit ? BigInt(tx.gasLimit) : undefined,
    }),
  );
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 40_000 });
  if (receipt.status !== "success") throw new Error("Buying the ETH back failed.");
  console.info(`[winks] refilled ${out} wei ${hash}`);
}
