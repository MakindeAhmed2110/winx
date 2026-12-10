import { useEffect, useState } from "react";
import { usePublicClient } from "wagmi";
import { engineAbi, erc20Abi } from "../../lib/abis";
import { addresses, markets, robinhoodTestnet } from "../../lib/config";
import { formatNumber } from "../../lib/format";
import { TradeHeader } from "../trade/TradeHeader";
import { MobileTradeDock } from "../trade/MobileTradeDock";

/** Reads not in the app's shared ABIs: the PnL pool and the vault's house balance. */
const poolAbi = [
  { type: "function", name: "houseBalance", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "feesAccrued", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "seizedAccrued", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "balance", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
] as const;
const enginePoolAbi = [
  { type: "function", name: "pnlPool", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
] as const;
const vaultPoolAbi = [
  {
    type: "function",
    name: "poolBalance",
    stateMutability: "view",
    inputs: [{ type: "uint32" }],
    outputs: [{ type: "uint256" }],
  },
] as const;

const PRIMARY_COLLATERAL = 1;
const REFRESH_MS = 15_000;
const usdw = (raw: bigint) => Number(raw) / 1e6;
const money = (n: number) => `${formatNumber(n, 2)} USDW`;
const explorer = import.meta.env.VITE_EXPLORER_URL || "https://explorer.testnet.chain.robinhood.com";
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

type MarketOi = { id: number; label: string; icon: string; maxLeverage: number; longOi: number; shortOi: number };

type PoolStats = {
  pool: `0x${string}`;
  house: number;
  fees: number;
  seized: number;
  poolHeld: number;
  vaultReserve: number;
  vaultHeld: number;
  profitFeeBps: number;
  markets: MarketOi[];
  at: number;
};

function field(row: unknown, name: string, index: number): unknown {
  if (row && typeof row === "object" && name in row) return (row as Record<string, unknown>)[name];
  return Array.isArray(row) ? row[index] : undefined;
}

/** The house pool and vault, read straight from the contracts every 15 s. */
function usePoolStats() {
  const client = usePublicClient({ chainId: robinhoodTestnet.id });
  const [stats, setStats] = useState<PoolStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    const load = async () => {
      try {
        const pool = await client.readContract({ address: addresses.engine, abi: enginePoolAbi, functionName: "pnlPool" });
        const read = (name: "houseBalance" | "feesAccrued" | "seizedAccrued" | "balance") =>
          client.readContract({ address: pool, abi: poolAbi, functionName: name });
        const list = Object.values(markets).filter((m) => m.tradable);
        const [house, fees, seized, poolHeld, vaultReserve, vaultHeld, feeBps, rows] = await Promise.all([
          read("houseBalance"),
          read("feesAccrued"),
          read("seizedAccrued"),
          read("balance"),
          client.readContract({
            address: addresses.vault,
            abi: vaultPoolAbi,
            functionName: "poolBalance",
            args: [PRIMARY_COLLATERAL],
          }),
          client.readContract({ address: addresses.usdw, abi: erc20Abi, functionName: "balanceOf", args: [addresses.vault] }),
          client.readContract({ address: addresses.engine, abi: engineAbi, functionName: "profitFeeBps" }),
          Promise.all(
            list.map((m) =>
              client
                .readContract({ address: addresses.engine, abi: engineAbi, functionName: "markets", args: [m.id] })
                .catch(() => null),
            ),
          ),
        ]);
        if (cancelled) return;
        setStats({
          pool,
          house: usdw(house),
          fees: usdw(fees),
          seized: usdw(seized),
          poolHeld: usdw(poolHeld),
          vaultReserve: usdw(vaultReserve),
          vaultHeld: usdw(vaultHeld),
          profitFeeBps: Number(feeBps),
          markets: list.flatMap((m, i) => {
            const row = rows[i];
            if (!row || !field(row, "listed", 3)) return [];
            return [
              {
                id: m.id,
                label: m.label,
                icon: m.icon,
                maxLeverage: Number(field(row, "maxLeverage", 1)),
                longOi: usdw(BigInt(field(row, "longOi", 9) as bigint)),
                shortOi: usdw(BigInt(field(row, "shortOi", 10) as bigint)),
              },
            ];
          }),
          at: Date.now(),
        });
        setError(null);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message.split("\n")[0] : String(err));
      } finally {
        if (!cancelled) timer = setTimeout(load, REFRESH_MS);
      }
    };

    void load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client]);

  return { stats, error };
}

/**
 * Liquidity pool: the house money that pays winning trades. The PnL pool holds
 * the house balance plus fees and liquidated margin; the vault keeps a reserve
 * for payouts next to the traders' shielded collateral.
 */
export function PoolPage() {
  const { stats, error } = usePoolStats();
  const total = stats ? stats.poolHeld + stats.vaultReserve : 0;
  // Everything else in the vault belongs to traders (shielded notes and open margin).
  const traders = stats ? Math.max(0, stats.vaultHeld - stats.vaultReserve) : 0;
  const longs = stats?.markets.reduce((s, m) => s + m.longOi, 0) ?? 0;
  const shorts = stats?.markets.reduce((s, m) => s + m.shortOi, 0) ?? 0;

  return (
    <div className="markets-page">
      <TradeHeader />
      <main className="markets-main pool-main">
        <h1 className="markets-title">Liquidity pool</h1>
        <p className="pool-lede">
          The house money that takes the other side of every trade on Winx and pays winners. Read live from the
          contracts on {robinhoodTestnet.name}; testnet USDW, not real money.
        </p>

        {error && !stats ? <section className="markets-panel pool-note">Couldn't read the pool: {error}</section> : null}
        {!stats && !error ? <section className="markets-panel pool-note">Reading the pool…</section> : null}

        {stats ? (
          <>
            <section className="pool-hero markets-panel">
              <span className="pool-label">Total liquidity</span>
              <strong className="pool-total">{money(total)}</strong>
              <span className="pool-sub">
                PnL pool {money(stats.poolHeld)} · vault reserve {money(stats.vaultReserve)}
              </span>
            </section>

            <section className="pool-grid">
              <Stat label="House balance" value={money(stats.house)} hint="Capital deposited to pay winning trades." />
              <Stat
                label="Fees earned"
                value={money(stats.fees)}
                hint={`${(stats.profitFeeBps / 100).toFixed(2)}% of each winning trade's profit.`}
              />
              <Stat label="Liquidated margin" value={money(stats.seized)} hint="Margin kept from liquidated positions." />
              <Stat
                label="Traders' collateral"
                value={money(traders)}
                hint="Shielded USDW and open margin in the vault. Not house money."
              />
            </section>

            <section className="markets-panel pool-table-wrap">
              <div className="pool-table-head">
                <h2>Open interest by market</h2>
                <span>
                  Longs {money(longs)} · Shorts {money(shorts)} · House exposure {money(Math.abs(longs - shorts))}
                  {longs !== shorts ? ` ${longs > shorts ? "short" : "long"}` : ""}
                </span>
              </div>
              <div className="pool-table" role="table" aria-label="Open interest by market">
                <div role="row" className="pool-row pool-row-head">
                  <span role="columnheader">Market</span>
                  <span role="columnheader">Max leverage</span>
                  <span role="columnheader">Long OI</span>
                  <span role="columnheader">Short OI</span>
                  <span role="columnheader">Net</span>
                </div>
                {stats.markets.map((m) => (
                  <div role="row" className="pool-row" key={m.id}>
                    <span role="cell" className="pool-market">
                      <img src={m.icon} alt="" width={18} height={18} />
                      {m.label}
                    </span>
                    <span role="cell">{m.maxLeverage}x</span>
                    <span role="cell">{formatNumber(m.longOi, 2)}</span>
                    <span role="cell">{formatNumber(m.shortOi, 2)}</span>
                    <span role="cell" className={m.longOi - m.shortOi > 0 ? "is-up" : m.longOi - m.shortOi < 0 ? "is-down" : ""}>
                      {formatNumber(m.longOi - m.shortOi, 2)}
                    </span>
                  </div>
                ))}
              </div>
              <p className="pool-foot">
                Open interest is published in aggregate by the keeper each epoch; single positions stay private.
              </p>
            </section>

            <section className="pool-contracts">
              {(
                [
                  ["PnL pool", stats.pool],
                  ["Vault", addresses.vault],
                  ["Perp engine", addresses.engine],
                  ["USDW", addresses.usdw],
                ] as const
              ).map(([label, address]) => (
                <a key={label} href={`${explorer}/address/${address}`} target="_blank" rel="noreferrer">
                  {label} <span>{short(address)}</span>
                </a>
              ))}
              <span className="pool-updated">Updated {new Date(stats.at).toLocaleTimeString()}</span>
            </section>
          </>
        ) : null}
      </main>
      <MobileTradeDock active="markets" showSides={false} />
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="markets-panel pool-stat">
      <span className="pool-label">{label}</span>
      <strong>{value}</strong>
      <span className="pool-sub">{hint}</span>
    </div>
  );
}
