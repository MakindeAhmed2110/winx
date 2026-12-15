/**
 * Open more markets in Private trading, on Robinhood Chain mainnet.
 *
 * For each market that isn't listed yet: deploy its price feed, publish the
 * live price, check the oracle reads that price back, then list it on the
 * engine. The app and the price relayer pick new markets up on their own.
 *
 * Only the engine's owner can do this. Nothing is sent without --send:
 *
 *   node scripts/list-private-markets.mjs                  show the plan
 *   node scripts/list-private-markets.mjs --only SOL,XRP   just these
 *   node scripts/list-private-markets.mjs --send           open them
 *
 * For --send, the owner sets MARKET_OWNER_KEY in their own terminal. Don't
 * save it in the repo. Safe to run again: markets already listed are skipped.
 * Needs Node 22.18 or newer. --rpc and --unlocked are for rehearsing on a
 * local fork (anvil), where no key is needed.
 */
import { readFileSync } from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  formatEther,
  formatUnits,
  http,
  pad,
  parseAbi,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { MARK_SOURCES, sourceAnswer } from "../server/mark-sources.ts";

const CHAIN_ID = 4663;
const ENGINE = "0xd68542f7adA32875Da19699707f35E546f44A579";
const VAULT = "0xBb15002623e2986b4B8A3483E6C9ceb3f10680CF";
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
/** The app's Private limit. Listing at 2x makes the contract enforce it too. */
const DEFAULT_LEVERAGE = 2;
const MAINTENANCE_BPS = 100;

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const option = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
function stop(message) {
  console.error(`\n${message}`);
  process.exit(1);
}

const send = flag("send");
const unlocked = flag("unlocked");
const rpc = option("rpc") ?? "https://rpc.mainnet.chain.robinhood.com";
const leverage = Number(option("leverage") ?? DEFAULT_LEVERAGE);
if (!Number.isInteger(leverage) || leverage < 1 || leverage > 50) {
  stop("--leverage must be a whole number from 1 to 50.");
}
if (unlocked && !["127.0.0.1", "localhost"].includes(new URL(rpc).hostname)) {
  stop("--unlocked is only for a local fork.");
}
const only = option("only")
  ?.toUpperCase()
  .split(",")
  .map((symbol) => symbol.trim())
  .filter(Boolean);
const unknown = only?.filter((symbol) => !MARK_SOURCES.some((m) => m.symbol === symbol)) ?? [];
if (unknown.length) stop(`Unknown market: ${unknown.join(", ")}`);

const feedArtifact = JSON.parse(readFileSync(new URL("./aggregator-v3-feed.json", import.meta.url), "utf8"));
const engineAbi = parseAbi([
  "function owner() view returns (address)",
  "function oracle() view returns (address)",
  "function markets(uint32) view returns (bytes32,uint32,uint32,bool,uint256,uint256,uint256,uint256,uint256,uint256,uint256,int256,int256)",
  "function listMarket(uint32 marketId, bytes32 pythFeedId, uint32 maxLeverage, uint32 maintenanceMarginBps)",
]);
const oracleAbi = parseAbi(["function getPrice(bytes32) view returns (uint256 price, uint256 publishTime)"]);
const tokenAbi = parseAbi(["function balanceOf(address) view returns (uint256)"]);

const chain = defineChain({
  id: CHAIN_ID,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [rpc] } },
});
const transport = http(rpc, { timeout: 20_000 });
const client = createPublicClient({ chain, transport, pollingInterval: 500 });
const engine = { address: ENGINE, abi: engineAbi };
const readMarket = (id) => client.readContract({ ...engine, functionName: "markets", args: [id] });

if ((await client.getChainId()) !== CHAIN_ID) stop(`That RPC isn't Robinhood Chain mainnet (${CHAIN_ID}).`);
const [owner, oracle, vaultUsdg] = await Promise.all([
  client.readContract({ ...engine, functionName: "owner" }),
  client.readContract({ ...engine, functionName: "oracle" }),
  client.readContract({ address: USDG, abi: tokenAbi, functionName: "balanceOf", args: [VAULT] }),
]);
console.log(`Engine owner   ${owner} (${formatEther(await client.getBalance({ address: owner }))} ETH)`);
console.log(`USDG in vault  ${formatUnits(vaultUsdg, 6)} (every Private payout and withdrawal comes out of this)\n`);

const plan = [];
for (const source of MARK_SOURCES) {
  if (only && !only.includes(source.symbol)) continue;
  const name = source.symbol.padEnd(6);
  const row = await readMarket(source.marketId);
  if (row[3]) {
    console.log(`  ${name} already open at ${row[1]}x`);
    continue;
  }
  try {
    const price = await sourceAnswer(source);
    plan.push(source);
    console.log(`+ ${name} open at ${leverage}x, price now $${formatUnits(price, 8)}`);
  } catch (error) {
    console.log(`- ${name} skipped: ${error.message}`);
  }
}
if (plan.length === 0) {
  console.log("\nNothing to open.");
  process.exit(0);
}
if (!send) {
  console.log(`\n${plan.length} to open. Nothing was sent. The owner runs this with --send to open them.`);
  process.exit(0);
}

let account = owner;
if (!unlocked) {
  const key = process.env.MARKET_OWNER_KEY?.trim();
  if (!key) stop("Set MARKET_OWNER_KEY to the engine owner's key in this terminal first.");
  try {
    account = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`);
  } catch {
    stop("MARKET_OWNER_KEY isn't a valid private key.");
  }
  if (account.address.toLowerCase() !== owner.toLowerCase()) {
    stop(`That key belongs to ${account.address}, but only the owner ${owner} can list markets.`);
  }
}
const wallet = createWalletClient({ account, chain, transport });

/** Robinhood Chain charges the base fee only, so the tip is a token amount. */
async function fees() {
  const { baseFeePerGas } = await client.getBlock();
  return { maxFeePerGas: (baseFeePerGas ?? 20_000_000n) * 2n + 1_000_000n, maxPriorityFeePerGas: 1_000_000n };
}

async function landed(hash, what) {
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error(`${what} reverted (${hash})`);
  return receipt;
}

async function openMarket(source) {
  const deployHash = await wallet.deployContract({
    abi: feedArtifact.abi,
    bytecode: feedArtifact.bytecode,
    args: [owner, 8, `${source.symbol} / USD`],
    ...(await fees()),
  });
  const { contractAddress: feed } = await landed(deployHash, "Feed deploy");
  const feedId = pad(feed, { size: 32 });

  const price = await sourceAnswer(source);
  const priceHash = await wallet.writeContract({
    address: feed,
    abi: feedArtifact.abi,
    functionName: "setAnswer",
    args: [price],
    ...(await fees()),
  });
  await landed(priceHash, "Price publish");
  const [read] = await client.readContract({
    address: oracle,
    abi: oracleAbi,
    functionName: "getPrice",
    args: [feedId],
  });
  if (read !== price) throw new Error(`the oracle reads ${read}, not ${price}, so it was not listed`);

  const listHash = await wallet.writeContract({
    ...engine,
    functionName: "listMarket",
    args: [source.marketId, feedId, leverage, MAINTENANCE_BPS],
    ...(await fees()),
  });
  await landed(listHash, "Listing");
  const row = await readMarket(source.marketId);
  if (!row[3] || row[0].toLowerCase() !== feedId.toLowerCase()) {
    throw new Error("the engine doesn't show it as listed");
  }
  console.log(`+ ${source.symbol.padEnd(6)} opened at ${row[1]}x, feed ${feed}`);
}

console.log("");
let opened = 0;
for (const source of plan) {
  try {
    await openMarket(source);
    opened++;
  } catch (error) {
    stop(
      `${source.symbol} failed: ${error.shortMessage ?? error.message}\n` +
        `${opened} opened before this. Fix it and run again; finished markets are skipped.`,
    );
  }
}
console.log(`\n${opened} opened. They show up in the app within a minute.`);
