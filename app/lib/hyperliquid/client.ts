import { ExchangeClient, HttpTransport, InfoClient } from "@nktkas/hyperliquid";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

/**
 * Hyperliquid as the trading venue: orders, positions and balances live in
 * the user's own Hyperliquid account; Winx is the front-end.
 *
 * Trading runs on Hyperliquid MAINNET: orders use real money from the user's
 * own Hyperliquid account. VITE_HL_TRADE_TESTNET=1 sends them to testnet.
 */
export const HL_TRADE_TESTNET = import.meta.env.VITE_HL_TRADE_TESTNET === "1";

/** Which venue the desk trades on. "private" is the ZK engine on Robinhood Chain. */
export const VENUE: "hyperliquid" | "private" =
  import.meta.env.VITE_VENUE === "private" ? "private" : "hyperliquid";

export const HL_APP_URL = HL_TRADE_TESTNET ? "https://app.hyperliquid-testnet.xyz" : "https://app.hyperliquid.xyz";

export const hlTransport = new HttpTransport({ isTestnet: HL_TRADE_TESTNET, timeout: 15_000 });
export const hlInfo = new InfoClient({ transport: hlTransport });

export type HlAsset = {
  coin: string;
  /** Asset index used in orders, per network. */
  asset: number;
  szDecimals: number;
  maxLeverage: number;
};

let metaPromise: Promise<Map<string, HlAsset>> | null = null;

/** Perp markets on the trading network, by coin ("BTC"). Delisted ones are left out. */
export function loadHlAssets(): Promise<Map<string, HlAsset>> {
  if (!metaPromise) {
    metaPromise = hlInfo
      .meta()
      .then((meta) => {
        const map = new Map<string, HlAsset>();
        meta.universe.forEach((u, asset) => {
          if (u.isDelisted) return;
          map.set(u.name, { coin: u.name, asset, szDecimals: u.szDecimals, maxLeverage: u.maxLeverage });
        });
        return map;
      })
      .catch((err) => {
        metaPromise = null;
        throw err;
      });
  }
  return metaPromise;
}

/** Hyperliquid coin for one of our markets ("BTC-USD" -> "BTC"). Crypto only. */
export function hlCoinFor(market: { pair: string; category?: string }): string {
  return market.category === "crypto" ? market.pair.split("-")[0] : "";
}

/** Strips trailing zeros: Hyperliquid rejects "1.50" style numbers in signed orders. */
function trim(text: string): string {
  return text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
}

/**
 * Order price in Hyperliquid's format: at most 5 significant figures and
 * at most (6 - szDecimals) decimals. Integers are always allowed.
 */
export function formatHlPrice(price: number, szDecimals: number): string {
  if (!Number.isFinite(price) || price <= 0) throw new Error("Invalid price.");
  if (Number.isInteger(price) && price >= 1e5) return String(price);
  const maxDecimals = Math.max(0, 6 - szDecimals);
  const sig = Number(price.toPrecision(5));
  return trim(sig.toFixed(Math.min(maxDecimals, Math.max(0, 5 - Math.floor(Math.log10(sig)) - 1))));
}

/** Order size rounded down to the coin's size step. */
export function formatHlSize(size: number, szDecimals: number): string {
  const step = 10 ** szDecimals;
  const floored = Math.floor(size * step) / step;
  return trim(floored.toFixed(szDecimals));
}

// ── One-time trading key ("API wallet") ─────────────────────────────────────
// The user's wallet signs once to approve a key that lives in this browser;
// that key then signs orders without a wallet pop-up. It can trade but can
// never withdraw. Stored per network and per user.

const agentKey = (user: string) =>
  `winx.hl.agent.${HL_TRADE_TESTNET ? "testnet" : "mainnet"}.${user.toLowerCase()}`;

export function storedAgent(user: string | undefined) {
  if (!user || typeof localStorage === "undefined") return null;
  const key = localStorage.getItem(agentKey(user)) as `0x${string}` | null;
  return key ? privateKeyToAccount(key) : null;
}

/** Exchange client signing with the stored trading key, or null before approval. */
export function agentExchange(user: string | undefined) {
  const wallet = storedAgent(user);
  return wallet ? new ExchangeClient({ transport: hlTransport, wallet }) : null;
}

type UserWallet = ConstructorParameters<typeof ExchangeClient>[0] extends infer C
  ? C extends { wallet: infer W }
    ? W
    : never
  : never;

/** Asks the user's wallet to approve a new trading key and stores it. */
export async function approveTradingKey(user: string, wallet: UserWallet): Promise<void> {
  const key = generatePrivateKey();
  const agent = privateKeyToAccount(key);
  const exchange = new ExchangeClient({ transport: hlTransport, wallet });
  await exchange.approveAgent({ agentAddress: agent.address, agentName: "Winx" });
  localStorage.setItem(agentKey(user), key);
}

export function forgetTradingKey(user: string) {
  localStorage.removeItem(agentKey(user));
}

/** Turns Hyperliquid's error text into something a trader can act on. */
export function hlErrorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  if (/does not exist|must deposit/i.test(text)) {
    return `No Hyperliquid account for this wallet yet. Deposit USDC at ${HL_APP_URL} first.`;
  }
  if (/insufficient margin|not enough/i.test(text)) return "Not enough USDC on Hyperliquid for this order.";
  if (/user rejected|denied/i.test(text)) return "Signature rejected in the wallet.";
  return text.replace(/^.*?:\s*(?=[A-Z])/, "");
}
