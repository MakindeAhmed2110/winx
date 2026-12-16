import { useCallback } from "react";
import { erc20Abi, type Address } from "viem";
import { useAccount, useSendTransaction, useSwitchChain, useWriteContract } from "wagmi";
import { COINS, messagesToSign, quoteSwap, relaySigned, type Coin, type SwapQuote } from "../lib/coin-swap";
import { allowPrivyModal, blockPrivyModal } from "../lib/dismiss-privy";
import { refreshHlAccount } from "../lib/hyperliquid/account";
import { chainClient } from "../lib/hyperliquid/funding";
import { dropMove, pendingFor, trackMove, whileSigning } from "../lib/moves";
import { robinhoodChain } from "../lib/venue";

/** Wallet pop-ups from Privy's embedded wallet (email logins) are hidden by default. */
export async function withWallet<T>(run: () => Promise<T>): Promise<T> {
  allowPrivyModal();
  try {
    return await run();
  } finally {
    blockPrivyModal();
  }
}

/** How long the button waits; the transfer itself is tracked for longer. */
const WAIT_MS = 15 * 60_000;

const REJECTED = /user rejected|denied|rejected the request/i;

export function moveErrorText(err: unknown) {
  const text = err instanceof Error ? err.message : String(err);
  if (REJECTED.test(text)) return "Cancelled in the wallet.";
  if (/insufficient funds/i.test(text)) return "Not enough ETH on Robinhood Chain for the network fee.";
  return text.split("\n")[0].slice(0, 220);
}

const chainName = (id: number) =>
  ({ 1: "Ethereum", 42161: "Arbitrum", 4663: "Robinhood Chain", 56: "BNB Chain" } as Record<number, string>)[id] ?? `network ${id}`;

type Eip1193 = { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> };

/**
 * Signs one EIP-712 message straight through the wallet: switch it to the
 * message's network, check it really moved (wallets refuse typed data for
 * another network with "Invalid parameters"), then eth_signTypedData_v4.
 */
async function signOnChain(
  provider: Eip1193,
  address: Address,
  chainId: number | null,
  typed: { domain: Record<string, unknown>; types: Record<string, { name: string; type: string }[]>; primaryType: string; message: Record<string, unknown> },
  domainTypes: { name: string; type: string }[] | undefined,
): Promise<`0x${string}`> {
  const current = async () => Number(await provider.request({ method: "eth_chainId" }));
  if (chainId && (await current()) !== chainId) {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: `0x${chainId.toString(16)}` }] });
    const now = await current();
    if (now !== chainId) {
      throw new Error(`Your wallet stayed on ${chainName(now)}. Switch it to ${chainName(chainId)} and try again.`);
    }
  }
  const EIP712Domain =
    domainTypes ??
    [
      ["name", "string"],
      ["version", "string"],
      ["chainId", "uint256"],
      ["verifyingContract", "address"],
      ["salt", "bytes32"],
    ]
      .filter(([name]) => typed.domain[name] !== undefined)
      .map(([name, type]) => ({ name, type }));
  const payload = JSON.stringify({ ...typed, types: { EIP712Domain, ...typed.types } });
  return (await provider.request({ method: "eth_signTypedData_v4", params: [address, payload] })) as `0x${string}`;
}

export type MoveArgs = {
  from: Coin;
  to: Coin;
  raw: bigint;
  user: Address;
  /** Progress, in words for the button or status line. */
  onStep: (text: string) => void;
  /** Last look at the live quote before the wallet opens; throw to stop. */
  check?: (quote: SwapQuote) => void;
};

/**
 * Moves money between Robinhood Chain and Hyperliquid, used by the Swap
 * window and by orders that are short of money. Resolves when it has landed.
 */
export function useCoinMover() {
  const { address, connector } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();

  return useCallback(
    async ({ from, to, raw, user, onStep, check }: MoveArgs): Promise<SwapQuote> => {
      if (!address || address.toLowerCase() !== user.toLowerCase()) {
        throw new Error("Switch your wallet to your Winx trading account, then try again.");
      }
      if (pendingFor(user)) throw new Error("Money is already on its way. Wait for it to arrive first.");
      onStep("Getting the latest price…");
      const quote = await quoteSwap(from, to, raw, user);
      check?.(quote);
      const sent = {
        user,
        from,
        to,
        amount: Number(raw) / 10 ** COINS[from].decimals,
        receive: quote.receive,
        tool: quote.step.tool,
      };
      const landing = `On its way to ${COINS[to].where}…`;

      const ref = await whileSigning(async () => {
        if (quote.kind === "message") {
          // Leaving Hyperliquid: sign each message on its own network, then LI.FI relays them.
          const signatures: `0x${string}`[] = [];
          const list = messagesToSign(quote);
          const provider = (await connector?.getProvider()) as Eip1193 | undefined;
          if (!provider?.request) throw new Error("Wallet not ready. Reconnect and try again.");
          for (const [i, { entry, typed, chainId }] of list.entries()) {
            onStep(
              chainId
                ? `Message ${i + 1} of ${list.length}: approve the switch to ${chainName(chainId)}, then sign…`
                : `Sign message ${i + 1} of ${list.length} in your wallet…`,
            );
            try {
              signatures.push(await withWallet(() => signOnChain(provider, user, chainId, typed, entry.types.EIP712Domain)));
            } catch (err) {
              if (REJECTED.test(String((err as Error)?.message ?? err))) throw err;
              throw new Error(`Your wallet couldn't sign message ${i + 1} of ${list.length} (${typed.primaryType}). ${moveErrorText(err)}`);
            }
          }
          onStep("Sending from Hyperliquid…");
          return { taskId: await relaySigned(quote, signatures) };
        }

        if (!quote.tx) throw new Error("Couldn't build the transaction. Try again.");
        const tx = quote.tx;
        const client = chainClient(robinhoodChain);
        onStep("Switching to Robinhood Chain…");
        await withWallet(() => switchChainAsync({ chainId: robinhoodChain.id }));
        if (quote.approvalAddress) {
          const spender = quote.approvalAddress;
          const allowance = await client.readContract({
            address: COINS.USDG.token as Address,
            abi: erc20Abi,
            functionName: "allowance",
            args: [user, spender],
          });
          if (allowance < raw) {
            onStep("Approve USDG in your wallet…");
            const approval = await withWallet(() =>
              writeContractAsync({
                address: COINS.USDG.token as Address,
                abi: erc20Abi,
                functionName: "approve",
                args: [spender, raw],
                chainId: robinhoodChain.id,
              }),
            );
            await client.waitForTransactionReceipt({ hash: approval });
          }
        }
        onStep("Confirm the transfer in your wallet…");
        const txHash = await withWallet(() =>
          sendTransactionAsync({ to: tx.to, data: tx.data, value: tx.value, gas: tx.gas, chainId: robinhoodChain.id }),
        );
        return { txHash };
      });

      // Saved before anything else is awaited, so closing the page is safe.
      const move = { ...sent, ...ref, at: Date.now() };
      const sentHash = "txHash" in ref ? ref.txHash : undefined;
      const landed = trackMove(move);
      landed.catch(() => undefined);
      onStep(landing);
      const reverted = (hash: `0x${string}`) =>
        chainClient(robinhoodChain)
          .waitForTransactionReceipt({ hash })
          .then(
            (r) => r.status === "reverted",
            () => false, // No answer from the network: LI.FI's status decides.
          )
          .then((bad) => {
            if (!bad) return landed;
            dropMove(move);
            throw new Error("The transaction reverted. Nothing was taken.");
          });
      const slow = new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error("Still on its way. Winx keeps watching and tells you when it arrives.")),
          WAIT_MS,
        ),
      );
      await Promise.race([landed, slow, ...(sentHash ? [reverted(sentHash)] : [])]);
      void refreshHlAccount(user);
      return quote;
    },
    [address, connector, switchChainAsync, writeContractAsync, sendTransactionAsync],
  );
}
