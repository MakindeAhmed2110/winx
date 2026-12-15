import { useEffect, useState } from "react";
import { useAccount } from "wagmi";
import { isDeskOperator } from "../../lib/desk-operator";
import type { DeskStats, DeskTrade } from "../../lib/desk-types";
import { formatNumber } from "../../lib/format";
import { useOperatingAddress, useTradingAddress, useLinkedWallet } from "../../lib/operating-wallet";
import { usePrivyStatus } from "../auth/privy-status";
import { CopyPanel } from "./CopyPanel";
import { TradeHeader } from "../trade/TradeHeader";

const POLL_MS = 10_000;

const KIND: Record<DeskTrade["kind"], string> = {
  open: "Open",
  close: "Close",
  tp: "Take profit",
  sl: "Stop",
};

function money(n: number) {
  const digits = n !== 0 && Math.abs(n) < 1 ? 6 : 2;
  return `${formatNumber(n, digits)} USDG`;
}

function ago(ms: number) {
  const seconds = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours}h ago`;
  return new Date(ms).toLocaleString();
}

/** Same words as a route that does not exist. */
function MissingPage() {
  return (
    <main className="mx-auto max-w-xl px-6 py-20">
      <h1 className="brand text-4xl">404</h1>
      <p className="mt-3 text-fog">That page is not on this chain.</p>
    </main>
  );
}

export function DeskPage() {
  const { address, status } = useAccount();
  const privy = usePrivyStatus();
  const operating = useOperatingAddress();
  const trading = useTradingAddress();
  const linked = useLinkedWallet();
  const wallet = [address, operating, trading, linked].find((item) => isDeskOperator(item));
  const pending = privy === "loading" || status === "connecting" || status === "reconnecting";
  const [stats, setStats] = useState<DeskStats | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    document.title = wallet ? "Ops · Winx" : "Winx";
  }, [wallet]);

  useEffect(() => {
    if (!wallet) return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/desk", { headers: { "x-winx-wallet": wallet } });
        if (cancelled) return;
        if (!res.ok) {
          setLoadError("Couldn't read the desk.");
          return;
        }
        setStats((await res.json()) as DeskStats);
        setLoadError(null);
      } catch {
        if (!cancelled) setLoadError("Couldn't read the desk.");
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [wallet]);

  if (!wallet) {
    if (pending) return null;
    return <MissingPage />;
  }

  return (
    <div className="markets-page">
      <TradeHeader />
      <main className="markets-main ops-main">
        <DeskBody stats={stats} loadError={loadError} />
        <CopyPanel wallet={wallet as `0x${string}`} />
      </main>
    </div>
  );
}

function DeskBody({ stats, loadError }: { stats: DeskStats | null; loadError: string | null }) {
  const pool = stats?.pool;
  return (
    <>
      <div className="ops-head">
        <div>
          <p className="ops-live">
            <i />
            Live
          </p>
          <h1 className="markets-title">Ops</h1>
        </div>
      </div>
      {loadError ? <p className="ops-gate">{loadError}</p> : null}
      {!stats && !loadError ? <p className="pool-sub">Reading the desk…</p> : null}

      {stats ? (
        <>
          <section className="pool-grid ops-nums">
            <article className="markets-panel pool-stat">
              <span className="pool-label">Trades today</span>
              <strong>{stats.trades.today.toLocaleString("en-US")}</strong>
              <span className="pool-sub">
                {stats.trades.hour.toLocaleString("en-US")} in the last hour ·{" "}
                {stats.trades.all.toLocaleString("en-US")} all time
              </span>
            </article>
            <article className="markets-panel pool-stat">
              <span className="pool-label">On the site</span>
              <strong>{stats.users.onSite.toLocaleString("en-US")}</strong>
              <span className="pool-sub">{stats.users.connected.toLocaleString("en-US")} with a wallet connected</span>
            </article>
            <article className="markets-panel pool-stat">
              <span className="pool-label">Left to pay winners</span>
              <strong>{pool?.ok ? money(pool.left) : "—"}</strong>
              <span className="pool-sub">Pool balance plus the vault reserve</span>
            </article>
          </section>

          {pool?.ok ? (
            <section className={`ops-status is-${pool.verdict.tone}`}>
              <h2>{pool.verdict.title}</h2>
              <p>{pool.verdict.detail}</p>
              <p>{pool.cap}</p>
            </section>
          ) : pool && !pool.ok ? (
            <section className="ops-status is-short">
              <h2>Couldn't read the pool</h2>
              <p>{pool.error}</p>
            </section>
          ) : null}

          <section className="pool-grid">
            <article className="markets-panel pool-stat">
              <span className="pool-label">Private</span>
              <strong>
                {stats.trades.privateOpens.toLocaleString("en-US")} opens ·{" "}
                {stats.trades.privateCloses.toLocaleString("en-US")} closes
              </strong>
              <span className="pool-sub">Every open and close on the engine.</span>
            </article>
            <article className="markets-panel pool-stat">
              <span className="pool-label">Public</span>
              <strong>{stats.trades.publicFills.toLocaleString("en-US")} fills</strong>
              <span className="pool-sub">Hyperliquid fills a Winx session has reported.</span>
            </article>
            {pool?.ok ? (
              <article className="markets-panel pool-stat">
                <span className="pool-label">One-sided book</span>
                <strong>{money(pool.book)}</strong>
                <span className="pool-sub">
                  {pool.cover == null ? "No market is one-sided." : `${formatNumber(pool.cover, 2)}× covered`}
                  {pool.longs !== pool.shorts ? ` · house is ${pool.longs > pool.shorts ? "short" : "long"}` : ""}
                </span>
              </article>
            ) : null}
          </section>

          {stats.trades.error ? <p className="ops-gate">{stats.trades.error}</p> : null}
          {stats.trades.indexing && !stats.trades.error ? <p className="pool-sub">Reading trades from the chain…</p> : null}

          <section className="markets-panel pool-table-wrap ops-recent">
            <div className="pool-table-head">
              <h2>Latest trades</h2>
              <span>UTC day for the today count</span>
            </div>
            {stats.trades.recent.length ? (
              <div className="pool-table" role="table" aria-label="Latest trades">
                <div role="row" className="pool-row pool-row-head">
                  <span role="columnheader">When</span>
                  <span role="columnheader">Venue</span>
                  <span role="columnheader">Trade</span>
                  <span role="columnheader">Market</span>
                </div>
                {stats.trades.recent.map((trade, index) => (
                  <div role="row" className="pool-row" key={`${trade.at}-${index}`}>
                    <span role="cell">{ago(trade.at)}</span>
                    <span role="cell">{trade.venue === "private" ? "Private" : "Public"}</span>
                    <span role="cell">{KIND[trade.kind]}</span>
                    <span role="cell">{trade.market || "—"}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="pool-sub">No trades recorded yet.</p>
            )}
          </section>

          {pool?.ok ? (
            <>
              <section className="pool-grid">
                <Stat label="House balance" value={money(pool.house)} hint="Accounted as house capital." />
                <Stat label="Fees accrued" value={money(pool.fees)} hint="Taken from winning closes." />
                <Stat label="Seized" value={money(pool.seized)} hint="Margin left by liquidations." />
                <Stat label="Vault reserve" value={money(pool.vaultReserve)} hint="House funds set aside for payouts." />
                <Stat label="Traders' collateral" value={money(pool.traders)} hint="Shielded notes and open margin. Not house money." />
                <Stat label="In the pool contract" value={money(pool.poolHeld)} hint="Tokens sitting in the PnL pool." />
              </section>

              <section className="markets-panel pool-table-wrap ops-book">
                <div className="pool-table-head">
                  <h2>Open interest</h2>
                  <span>
                    Longs {money(pool.longs)} · Shorts {money(pool.shorts)}
                  </span>
                </div>
                <div className="pool-table" role="table" aria-label="Open interest by market">
                  <div role="row" className="pool-row pool-row-head">
                    <span role="columnheader">Market</span>
                    <span role="columnheader">Long</span>
                    <span role="columnheader">Short</span>
                    <span role="columnheader">Net</span>
                  </div>
                  {pool.markets.map((market) => {
                    const net = market.longOi - market.shortOi;
                    return (
                      <div role="row" className="pool-row" key={market.id}>
                        <span role="cell">{market.label}</span>
                        <span role="cell">{formatNumber(market.longOi, 2)}</span>
                        <span role="cell">{formatNumber(market.shortOi, 2)}</span>
                        <span role="cell" className={net > 0 ? "is-up" : net < 0 ? "is-down" : ""}>
                          {formatNumber(net, 2)}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <p className="pool-foot">Open interest is the book. Single positions stay private.</p>
                {stats.presence === "memory" ? (
                  <p className="pool-foot">The live count is for this server process. A database keeps it across restarts.</p>
                ) : null}
              </section>
            </>
          ) : null}

          <p className="pool-foot">Updated {new Date(stats.at).toLocaleTimeString()}</p>
        </>
      ) : null}
    </>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <article className="markets-panel pool-stat">
      <span className="pool-label">{label}</span>
      <strong>{value}</strong>
      <span className="pool-sub">{hint}</span>
    </article>
  );
}
