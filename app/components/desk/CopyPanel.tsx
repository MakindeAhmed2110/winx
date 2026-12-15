import { useEffect, useState } from "react";
import { useSignMessage } from "wagmi";
import { copyReadMessage, type CopyReport } from "../../lib/copy-types";
import { formatNumber } from "../../lib/format";

const POLL_MS = 20_000;

function usd(n: number, signed = false) {
  const sign = n < 0 ? "-" : signed && n > 0 ? "+" : "";
  return `${sign}$${formatNumber(Math.abs(n), 2)}`;
}

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** The Hyperliquid copy dry run. Totals can give a single trader away, so it asks for a signature. */
export function CopyPanel({ wallet }: { wallet: `0x${string}` }) {
  const { signMessageAsync } = useSignMessage();
  const [pass, setPass] = useState<{ ts: number; signature: string } | null>(null);
  const [report, setReport] = useState<CopyReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!pass) return;
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/copy", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "read", ...pass }),
        });
        if (cancelled) return;
        if (res.status === 401) {
          setPass(null);
          setReport(null);
          setError("Sign with the operator wallet to see this.");
          return;
        }
        if (!res.ok) throw new Error();
        setReport((await res.json()) as CopyReport);
        setError(null);
      } catch {
        if (!cancelled) setError("Couldn't read the dry run.");
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [pass]);

  const unlock = async () => {
    const ts = Date.now();
    try {
      const signature = await signMessageAsync({ account: wallet, message: copyReadMessage(ts) });
      setError(null);
      setPass({ ts, signature });
    } catch {
      setError("The signature wasn't given.");
    }
  };

  return (
    <>
      <section className="markets-panel pool-table-wrap ops-book">
        <div className="pool-table-head">
          <h2>Hyperliquid copy · dry run</h2>
          <span>{report ? `Since ${when(report.startedAt)}` : "No orders are sent"}</span>
        </div>
        <p className="pool-sub">
          What Winx would copy to Hyperliquid, at real prices. No orders are sent and no money moves.
        </p>
        {error ? <p className="ops-gate">{error}</p> : null}
        {!pass ? (
          <button type="button" className="copy-unlock" onClick={() => void unlock()}>
            Sign to view
          </button>
        ) : !report && !error ? (
          <p className="pool-sub">Reading the dry run…</p>
        ) : null}
      </section>
      {report ? <Report report={report} /> : null}
    </>
  );
}

function Report({ report }: { report: CopyReport }) {
  const refused = report.refused.reduce((sum, row) => sum + row.count, 0);
  const result = report.copy == null ? null : report.copy - report.traders - report.fees - report.gas;
  return (
    <>
      {report.error ? <p className="ops-gate">{report.error}</p> : null}
      {report.unseen ? (
        <section className="ops-status is-short">
          <h2>
            {report.unseen} {report.unseen === 1 ? "trade wasn't" : "trades weren't"} reported
          </h2>
          <p>Opened on the contract without telling the server, so Winx would have had no copy.</p>
        </section>
      ) : null}
      <section className="pool-grid">
        <Stat label="Trades copied" value={String(report.copied)} hint={`${report.open} open · ${report.closed} closed`} />
        <Stat
          label="Trades refused"
          value={String(refused)}
          hint={report.refused.map((row) => `${row.count} × ${row.reason}`).join(" · ") || "None so far"}
        />
        <Stat
          label="Spent today"
          value={usd(report.spentToday)}
          hint={`Of the ${usd(report.dailyLimit)} limit. Fees plus estimated gas.`}
        />
        <Stat label="Traders' result" value={usd(report.traders, true)} hint="What Winx owes them, or they lost." />
        <Stat
          label="Copy's result"
          value={report.copy == null ? "—" : usd(report.copy, true)}
          hint="Should stay close to the traders' result."
        />
        <Stat
          label="Left for Winx"
          value={result == null ? "—" : usd(result, true)}
          hint={`After ${usd(report.fees)} fees and ${usd(report.gas)} gas. Leaves out funding.`}
        />
      </section>

      <section className="markets-panel pool-table-wrap ops-book">
        <div className="pool-table-head">
          <h2>Combined position</h2>
          <span>Positive is long</span>
        </div>
        <div className="pool-table" role="table" aria-label="Combined position by market">
          <div role="row" className="pool-row pool-row-head">
            <span role="columnheader">Market</span>
            <span role="columnheader">Traders</span>
            <span role="columnheader">Copy</span>
            <span role="columnheader">Price</span>
          </div>
          {report.markets.map((row) => (
            <div role="row" className="pool-row" key={row.label}>
              <span role="cell">{row.label}</span>
              <span role="cell">{usd(row.traders, true)}</span>
              <span role="cell">{usd(row.copy, true)}</span>
              <span role="cell">{row.price == null ? "—" : usd(row.price)}</span>
            </div>
          ))}
        </div>
        <p className="pool-foot">Changes under $10 wait, because Hyperliquid doesn't take smaller orders.</p>
      </section>

      <section className="markets-panel pool-table-wrap ops-book">
        <div className="pool-table-head">
          <h2>Orders it would have sent</h2>
          <span>Latest 12</span>
        </div>
        {report.orders.length ? (
          <div className="pool-table" role="table" aria-label="Orders it would have sent">
            <div role="row" className="pool-row pool-row-head">
              <span role="columnheader">When</span>
              <span role="columnheader">Order</span>
              <span role="columnheader">Price</span>
              <span role="columnheader">Fee</span>
            </div>
            {report.orders.map((order, i) => (
              <div role="row" className="pool-row" key={`${order.at}-${i}`}>
                <span role="cell">{when(order.at)}</span>
                <span role="cell">
                  {order.usd > 0 ? "Buy" : "Sell"} {usd(Math.abs(order.usd))} {order.label}
                </span>
                <span role="cell">{usd(order.price)}</span>
                <span role="cell">${formatNumber(order.fee, 4)}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="pool-sub">None yet. It starts with the next Private trade.</p>
        )}
        {report.store === "memory" ? (
          <p className="pool-foot">Kept in this server's memory only. It resets when the server restarts.</p>
        ) : null}
      </section>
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
