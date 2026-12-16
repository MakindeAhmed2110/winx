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


export const HL_APP_URL = HL_TRADE_TESTNET ? "https://app.hyperliquid-testnet.xyz" : "https://app.hyperliquid.xyz";

export const hlTransport = new HttpTransport({ isTestnet: HL_TRADE_TESTNET, timeout: 15_000 });
export const hlInfo = new InfoClient({ transport: hlTransport });

export type HlAsset = {
  coin: string;
  /** Asset index used in orders, per network. */
  asset: number;
  szDecimals: number;
  maxLeverage: number;
  /** Isolated margin only (Winx always trades isolated). */
  onlyIsolated?: boolean;
};

/**
 * Third-party perp exchanges on Hyperliquid (HIP-3) that Winx also trades,
 * all with USDC margin (unified accounts margin them from the same balance).
 * - trade.xyz ("xyz"): most stocks, deepest books.
 * - "io": the same stocks at higher leverage for NVDA, AAPL, GOOGL, META.
 */
export const HL_EXTRA_DEXES = ["xyz", "io"] as const;

/**
 * Where each Winx stock market trades on Hyperliquid, best first: the market
 * with the highest leverage on a live, USDC-margined exchange whose price
 * matches ours (io:ANTH quotes a different unit, ~2,000 vs ~117, so not used).
 * Checked 2026-12-14. Crypto stays on Hyperliquid's main exchange, which
 * no third-party exchange beats (BTC 40x, ETH 25x).
 * Later entries are kept so positions opened there still show and close.
 */
const STOCK_COINS: Record<string, string[]> = {
  ANT: ["xyz:ANT"], // 10x
  NVDA: ["io:NVDA", "xyz:NVDA"], // 25x (xyz 10x)
  GOOGL: ["io:GOOGL", "xyz:GOOGL"], // 25x isolated (xyz 20x)
  SPCX: ["xyz:SPCX"], // 20x
  AAPL: ["io:AAPL", "xyz:AAPL"], // 25x isolated (xyz 20x)
  META: ["io:META", "xyz:META"], // 25x isolated (xyz 20x)
  TSLA: ["xyz:TSLA"], // 20x
  COIN: ["xyz:COIN"], // 10x isolated
};

/** The exchange a coin trades on: "" for Hyperliquid's main one, else e.g. "xyz". */
export function hlDexOf(coin: string): string {
  const i = coin.indexOf(":");
  return i < 0 ? "" : coin.slice(0, i);
}

let metaPromise: Promise<Map<string, HlAsset>> | null = null;

/**
 * Perp markets on the trading network, by coin: Hyperliquid's main exchange
 * ("BTC") plus the extra exchanges ("xyz:NVDA"). Delisted ones are left out.
 * Order asset ids: the index on the main exchange; for a HIP-3 exchange,
 * 100000 + its index in perpDexs x 10000 + the index in its own list.
 */
export function loadHlAssets(): Promise<Map<string, HlAsset>> {
  if (!metaPromise) {
    metaPromise = Promise.all([
      hlInfo.meta(),
      hlInfo.perpDexs(),
      ...HL_EXTRA_DEXES.map((dex) => hlInfo.meta({ dex }).catch(() => null)),
    ])
      .then(([main, dexes, ...extra]) => {
        const map = new Map<string, HlAsset>();
        const add = (universe: typeof main.universe, assetOf: (i: number) => number) =>
          universe.forEach((u, i) => {
            if (u.isDelisted) return;
            map.set(u.name, {
              coin: u.name,
              asset: assetOf(i),
              szDecimals: u.szDecimals,
              maxLeverage: u.maxLeverage,
              onlyIsolated: Boolean((u as { onlyIsolated?: boolean }).onlyIsolated),
            });
          });
        add(main.universe, (i) => i);
        HL_EXTRA_DEXES.forEach((dex, n) => {
          const meta = extra[n];
          const dexIndex = (dexes as ({ name: string } | null)[]).findIndex((d) => d?.name === dex);
          if (!meta || dexIndex < 1) return;
          add(meta.universe, (i) => 100_000 + dexIndex * 10_000 + i);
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

/**
 * Hyperliquid coin for one of our markets: crypto on the main exchange
 * ("BTC-USD" -> "BTC"), stocks on a HIP-3 exchange ("NVDA-USD" -> "io:NVDA").
 * "" when Hyperliquid has no market for it.
 */
export function hlCoinFor(market: { pair: string; category?: string }): string {
  return hlCoinsFor(market)[0] ?? "";
}

/** Every Hyperliquid coin that counts as this market (the one new orders use first). */
export function hlCoinsFor(market: { pair: string; category?: string }): string[] {
  const base = market.pair.split("-")[0];
  if (market.category === "crypto") return [base];
  return STOCK_COINS[base] ?? [];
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

/**
 * Hyperliquid drops a trading key when the account runs out of funds, when the
 * key expires, or when another browser approves one with the same name. It then
 * answers "User or API Wallet 0x… does not exist" and does nothing.
 */
export const tradingKeyGone = (err: unknown) =>
  /user or api wallet/i.test(err instanceof Error ? err.message : String(err));

export type TradingActions = Pick<ExchangeClient, "order" | "cancel" | "updateLeverage">;

/**
 * The same actions, but if Hyperliquid no longer knows the key, `renew` gets a
 * new one approved and the refused action is sent again, once. Safe to repeat:
 * an action from an unknown key is never carried out.
 */
export function renewingExchange(first: TradingActions, renew: () => Promise<TradingActions>): TradingActions {
  let current = first;
  let renewed = false;
  const call = async <T>(act: (exchange: TradingActions) => Promise<T>): Promise<T> => {
    try {
      return await act(current);
    } catch (err) {
      if (renewed || !tradingKeyGone(err)) throw err;
      renewed = true;
      current = await renew();
      return act(current);
    }
  };
  return {
    order: ((...args: Parameters<TradingActions["order"]>) => call((x) => x.order(...args))) as TradingActions["order"],
    cancel: ((...args: Parameters<TradingActions["cancel"]>) => call((x) => x.cancel(...args))) as TradingActions["cancel"],
    updateLeverage: ((...args: Parameters<TradingActions["updateLeverage"]>) =>
      call((x) => x.updateLeverage(...args))) as TradingActions["updateLeverage"],
  };
}

/** Turns Hyperliquid's error text into something a trader can act on. */
export function hlErrorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  if (tradingKeyGone(err)) {
    return "Hyperliquid no longer recognises your trading approval. Try again and approve it in your wallet.";
  }
  if (/does not exist|must deposit/i.test(text)) {
    return "No Hyperliquid account for this wallet yet. Use Receive to add money first.";
  }
  if (/insufficient margin|not enough/i.test(text)) return "Not enough USDC on Hyperliquid for this order.";
  if (/user rejected|denied/i.test(text)) return "Signature rejected in the wallet.";
  return text.replace(/^.*?:\s*(?=[A-Z])/, "");
}
