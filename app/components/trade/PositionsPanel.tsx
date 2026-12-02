import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatUnits } from "viem";
import { explorerTx, marketById } from "../../lib/config";
import { formatUsdw } from "../../lib/format";
import { useSettlementMarks } from "../../hooks/useSettlementMarks";
import type { LocalNote, LocalPosition } from "../../lib/privacy/notes";
import type { TradeDeskState } from "../../hooks/useTradeDesk";

export function PositionsPanel({ desk }: { desk: TradeDeskState }) {
  const {
    bottomTab,
    setBottomTab,
    positions,
    notes,
    limitOrders,
    openLimitOrders,
    reservedNotes,
    ethDisplay,
    usdwDisplay,
    shieldedDisplay,
    shieldedBal,
    onWithdraw,
    onWithdrawNote,
    onClosePosition,
    onUpdatePositionTpSl,
    onCancelLimitOrder,
    onDownloadNotes,
    onDownloadNote,
    busy,
    address,
  } = desk;
  const orderHistory = limitOrders.filter(
    (o) => o.status === "filled" || o.status === "cancelled",
  );
  // Same oracle family as settlement: mainnet Chainlink (→ testnet Aggregator).
  const liveMarkByMarket = useSettlementMarks();
  const [ordersOpen, setOrdersOpen] = useState(false);
  const [editingPos, setEditingPos] = useState<LocalPosition | null>(null);
  const [tpDraft, setTpDraft] = useState("");
  const [slDraft, setSlDraft] = useState("");
  const [tpSlErr, setTpSlErr] = useState<string | null>(null);
  const ordersRef = useRef<HTMLDivElement>(null);

  const openTpSlEditor = (pos: LocalPosition) => {
    const meta = marketById(pos.marketId);
    const dec = Math.max(2, meta?.priceDecimals ?? 2);
    setTpDraft(
      pos.takeProfitPrice ? (Number(pos.takeProfitPrice) / 1e8).toFixed(dec) : "",
    );
    setSlDraft(
      pos.stopLossPrice ? (Number(pos.stopLossPrice) / 1e8).toFixed(dec) : "",
    );
    setTpSlErr(null);
    setEditingPos(pos);
  };

  useEffect(() => {
    if (!editingPos) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setEditingPos(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editingPos]);

  useEffect(() => {
    if (!ordersOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (!ordersRef.current?.contains(event.target as Node)) setOrdersOpen(false);
    };
    window.addEventListener("pointerdown", onPointer);
    return () => window.removeEventListener("pointerdown", onPointer);
  }, [ordersOpen]);

  const tabs = [
    ["positions", positions.length > 0 ? `Positions (${positions.length})` : "Positions"],
    ["balances", "Balances"],
    ["notes", "Notes"],
    ["orders", openLimitOrders.length > 0 ? `Open orders (${openLimitOrders.length})` : "Open orders"],
    ["history", "Trade history"],
  ] as const;

  return (
    <div className="trade-panel flex min-h-[220px] flex-col overflow-hidden bg-black/70 lg:min-h-[280px]">
      <div className="pos-tabs lg:hidden">
        <button
          type="button"
          className={`pos-tab ${bottomTab === "positions" ? "is-active" : ""}`}
          onClick={() => {
            setOrdersOpen(false);
            setBottomTab("positions");
          }}
        >
          Positions
        </button>
        <div className="pos-orders" ref={ordersRef}>
          <button
            type="button"
            className={`pos-tab pos-tab-orders ${
              bottomTab === "orders" || bottomTab === "history" ? "is-active" : ""
            }`}
            aria-expanded={ordersOpen}
            onClick={() => setOrdersOpen((open) => !open)}
          >
            {openLimitOrders.length > 0 ? `Open orders (${openLimitOrders.length})` : "Open orders"}
            <img src="/logo/icon-caret-down.svg" alt="" width={16} height={16} />
          </button>
          {ordersOpen ? (
            <div className="pos-orders-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setBottomTab("orders");
                  setOrdersOpen(false);
                }}
              >
                Open orders
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setBottomTab("history");
                  setOrdersOpen(false);
                }}
              >
                Trade history
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setBottomTab("history");
                  setOrdersOpen(false);
                }}
              >
                Order history
              </button>
            </div>
          ) : null}
        </div>
        <button
          type="button"
          className={`pos-tab ${
            bottomTab === "balances" || bottomTab === "notes" ? "is-active" : ""
          }`}
          onClick={() => {
            setOrdersOpen(false);
            setBottomTab("balances");
          }}
        >
          Info
        </button>
      </div>
      <div className="hidden items-center gap-4 overflow-x-auto border-b border-white/[0.06] px-3 pt-2 lg:flex">
        {tabs.map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={`trade-tab whitespace-nowrap ${bottomTab === k ? "is-active" : ""}`}
            onClick={() => setBottomTab(k)}
          >
            {label}
          </button>
        ))}
      </div>

      <div key={bottomTab} className="trade-swap min-h-0 flex-1 overflow-auto">
        {bottomTab === "positions" && (
          <>
          <div className="pos-mobile lg:hidden">
            {positions.length === 0 && (
              <p className="px-3 py-8 text-center text-sm text-fog">
                No private positions yet. Place an order to open one.
              </p>
            )}
            {positions.map((p) => {
              const entry = Number(p.entryPrice) / 1e8;
              const live = liveMarkByMarket[p.marketId];
              const mark = live != null ? live : entry;
              const margin = Number(formatUnits(BigInt(p.margin), 6));
              const notional = Number(formatUnits(BigInt(p.size), 6));
              const dir = p.isLong ? 1 : -1;
              const pnl = entry > 0 ? dir * ((mark - entry) / entry) * notional : 0;
              const pct = margin > 0 ? (pnl / margin) * 100 : 0;
              const up = pnl >= 0;
              const pair = marketById(p.marketId)?.label ?? `Market ${p.marketId}`;
              const money = Math.abs(pnl).toLocaleString(undefined, { maximumFractionDigits: 0 });
              return (
                <div key={p.commitment} className="pos-card">
                  <div className="pos-card-top">
                    <span className="pos-card-pair">{pair}</span>
                    <span className={`pos-card-pnl ${up ? "is-up" : "is-down"}`}>
                      {pnl < 0 ? "-" : ""}${money} ({pct.toFixed(1)}%)
                    </span>
                  </div>
                  <div className="pos-card-row">
                    <div className="pos-card-meta">
                      <span>
                        Cost basis
                        <b>${margin.toLocaleString(undefined, { maximumFractionDigits: 0 })}</b>
                      </span>
                      <span>
                        Entry
                        <b>${entry.toLocaleString(undefined, { maximumFractionDigits: 0 })}</b>
                      </span>
                      <span>
                        Mark
                        <b>${mark.toLocaleString(undefined, { maximumFractionDigits: 0 })}</b>
                      </span>
                    </div>
                    <div className="pos-card-actions">
                      <button
                        type="button"
                        className="pos-card-sell"
                        disabled={busy || !address}
                        onClick={() => void onClosePosition(p)}
                      >
                        Close
                      </button>
                      <button
                        type="button"
                        className="pos-card-gear"
                        aria-label="Edit TP/SL"
                        onClick={() => openTpSlEditor(p)}
                      >
                        <img src="/logo/gear.svg" alt="" width={16} height={16} />
                      </button>
                    </div>
                  </div>
                  {(p.takeProfitPrice || p.stopLossPrice) && (
                    <div className="mt-2 flex items-center justify-between border-t border-white/[0.06] pt-1.5 text-[11px] tabular-nums">
                      <span className="text-fog">Private TP/SL</span>
                      <span className="flex items-center gap-2">
                        {p.takeProfitPrice && (
                          <span className="text-[var(--trade-green)]">
                            TP ${(Number(p.takeProfitPrice) / 1e8).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                          </span>
                        )}
                        {p.stopLossPrice && (
                          <span className="text-[var(--trade-red)]">
                            SL ${(Number(p.stopLossPrice) / 1e8).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                          </span>
                        )}
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className="hidden h-full flex-col justify-between lg:flex">
          <table className="trade-table">
            <thead>
              <tr>
                <th>Asset</th>
                <th>Side</th>
                <th>Leverage</th>
                <th>Margin</th>
                <th>Notional</th>
                <th>Entry</th>
                <th>Mark</th>
                <th>TP / SL</th>
                <th>Unrealized PnL</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {positions.length === 0 && (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-fog">
                    No private positions yet. Place an order to open one.
                  </td>
                </tr>
              )}
              {positions.map((p) => {
                const entry = Number(p.entryPrice) / 1e8;
                const live = liveMarkByMarket[p.marketId];
                const mark = live != null ? live : entry;
                const margin = Number(formatUnits(BigInt(p.margin), 6));
                const notional = Number(formatUnits(BigInt(p.size), 6));
                const dir = p.isLong ? 1 : -1;
                const pnl = entry > 0 ? dir * ((mark - entry) / entry) * notional : 0;
                const pct = margin > 0 ? (pnl / margin) * 100 : 0;
                const up = pnl >= 0;
                const meta = marketById(p.marketId);
                const dec = Math.max(2, meta?.priceDecimals ?? 2);
                const tpUsd = p.takeProfitPrice ? Number(p.takeProfitPrice) / 1e8 : null;
                const slUsd = p.stopLossPrice ? Number(p.stopLossPrice) / 1e8 : null;
                return (
                  <tr key={p.commitment}>
                    <td className="text-paper">
                      {meta?.label ?? `Market ${p.marketId}`}
                    </td>
                    <td className={p.isLong ? "text-[var(--trade-green)]" : "text-[var(--trade-red)]"}>
                      {p.isLong ? "Long" : "Short"}
                    </td>
                    <td className="tabular-nums">{p.leverage}x</td>
                    <td className="tabular-nums">${margin.toFixed(2)}</td>
                    <td className="tabular-nums">${formatUsdw(notional, 0)}</td>
                    <td className="tabular-nums">
                      ${entry.toLocaleString(undefined, { maximumFractionDigits: dec })}
                    </td>
                    <td className="tabular-nums">
                      ${mark.toLocaleString(undefined, { maximumFractionDigits: dec })}
                    </td>
                    <td className="tabular-nums">
                      <button
                        type="button"
                        className="inline-flex items-center gap-1.5 rounded border border-white/[0.1] px-2 py-0.5 text-[11px] hover:border-white/30"
                        onClick={() => openTpSlEditor(p)}
                        title="Edit private off-chain Take Profit / Stop Loss"
                      >
                        {tpUsd != null || slUsd != null ? (
                          <>
                            <span className="text-[var(--trade-green)]">
                              {tpUsd != null
                                ? `$${tpUsd.toLocaleString(undefined, { maximumFractionDigits: dec })}`
                                : "—"}
                            </span>
                            <span className="text-fog">/</span>
                            <span className="text-[var(--trade-red)]">
                              {slUsd != null
                                ? `$${slUsd.toLocaleString(undefined, { maximumFractionDigits: dec })}`
                                : "—"}
                            </span>
                          </>
                        ) : (
                          <span className="text-fog">+ Set</span>
                        )}
                      </button>
                    </td>
                    <td
                      className={`tabular-nums ${up ? "text-[var(--trade-green)]" : "text-[var(--trade-red)]"}`}
                    >
                      {up ? "+" : ""}
                      ${pnl.toFixed(2)} ({up ? "+" : ""}
                      {pct.toFixed(1)}%)
                    </td>
                    <td className="text-right">
                      <button
                        type="button"
                        className="rounded border border-white/[0.12] px-2.5 py-1 text-[11px] uppercase tracking-[0.08em] text-paper hover:border-white/30 disabled:opacity-40"
                        disabled={busy || !address}
                        onClick={() => void onClosePosition(p)}
                      >
                        Close
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {positions.some((p) => p.takeProfitPrice || p.stopLossPrice) && (
            <p className="border-t border-white/[0.06] px-3 py-2 text-[11px] text-fog">
              Private TP/SL stays off-chain (hidden from the book) and auto-closes via Groth16 + relayer — keep this tab open.
            </p>
          )}
          </div>
          </>
        )}

        {(bottomTab === "balances" || bottomTab === "notes") && (
          <div className="pos-info lg:hidden">
            <div className="pos-info-row">
              <span>USDW wallet</span>
              <b>{usdwDisplay}</b>
            </div>
            <div className="pos-info-row">
              <span>Shielded</span>
              <b>{shieldedDisplay}</b>
            </div>
            <div className="pos-info-row">
              <span>ETH</span>
              <b>{ethDisplay}</b>
            </div>
            {shieldedBal > 0n && (
              <button
                type="button"
                className="pos-info-withdraw"
                disabled={busy || !address}
                onClick={() => void onWithdraw()}
              >
                Unshield
              </button>
            )}
          </div>
        )}

        {bottomTab === "balances" && (
          <table className="trade-table hidden lg:table">
            <thead>
              <tr>
                <th>Asset</th>
                <th>Wallet</th>
                <th>Shielded (Live notes)</th>
                <th />
              </tr>
            </thead>
            <tbody>
              <tr>
                <td className="text-paper">USDW</td>
                <td className="tabular-nums">{usdwDisplay}</td>
                <td className="tabular-nums" title="Sum of unspent Live notes only. Trade/Withdraw tags are spent.">
                  {shieldedDisplay}
                </td>
                <td className="text-right">
                  {shieldedBal > 0n && (
                    <button
                      type="button"
                      className="trade-tab-pill rounded border border-white/[0.12] px-2.5 py-1 text-[11px] uppercase tracking-[0.08em] text-paper hover:border-white/30 disabled:opacity-40"
                      disabled={busy || !address}
                      onClick={() => void onWithdraw()}
                    >
                      Unshield
                    </button>
                  )}
                </td>
              </tr>
              <tr>
                <td className="text-paper">ETH</td>
                <td className="tabular-nums">{ethDisplay}</td>
                <td className="tabular-nums text-fog">—</td>
                <td />
              </tr>
            </tbody>
          </table>
        )}

        {(bottomTab === "notes" || bottomTab === "balances") && (
          <div className={`flex flex-col gap-2 p-3 ${bottomTab === "balances" ? "lg:hidden" : ""}`}>
            <div className="flex items-center justify-between gap-3">
              <p className="text-[11px] text-fog">
                Close payouts appear as <span className="text-paper">Live</span> notes.
                Trade/Withdraw = already spent (do not add to Shielded). Download a backup
                before clearing storage.
              </p>
              {notes.length > 0 && (
                <button
                  type="button"
                  className="shrink-0 rounded border border-white/[0.12] px-2.5 py-1 text-[11px] uppercase tracking-[0.08em] text-paper hover:border-white/30"
                  onClick={() => onDownloadNotes()}
                >
                  Download all
                </button>
              )}
            </div>
            {(() => {
              const live = notes.filter((n) => !n.spent && !n.pending);
              const pending = notes.filter((n) => !n.spent && n.pending);
              const spent = notes.filter((n) => n.spent);
              if (notes.length === 0) {
                return (
                  <p className="py-6 text-center text-sm text-fog">
                    No shielded notes in this browser.
                  </p>
                );
              }
              return (
                <div className="space-y-4">
                  <div>
                    <p className="mb-1.5 text-[10px] uppercase tracking-[0.12em] text-fog">
                      Live · withdrawable ({live.length})
                    </p>
                    {live.length === 0 ? (
                      <p className="rounded-md border border-white/[0.06] px-3 py-3 text-xs text-fog">
                        No Live payout notes. After a successful close you should see one
                        here — then Unshield to move USDW to Wallet.
                      </p>
                    ) : (
                      <ul className="space-y-2">
                        {live.map((n) => {
                          const isReserved = reservedNotes.has(n.commitment.toLowerCase());
                          return (
                            <NoteRow
                              key={n.commitment}
                              note={n}
                              reserved={isReserved}
                              onDownload={onDownloadNote}
                              onWithdraw={
                                address && !busy && !isReserved
                                  ? () => onWithdrawNote(n)
                                  : undefined
                              }
                            />
                          );
                        })}
                      </ul>
                    )}
                  </div>
                  {pending.length > 0 && (
                    <div>
                      <p className="mb-1.5 text-[10px] uppercase tracking-[0.12em] text-fog">
                        Pending confirm ({pending.length})
                      </p>
                      <ul className="space-y-2">
                        {pending.map((n) => (
                          <NoteRow key={n.commitment} note={n} onDownload={onDownloadNote} />
                        ))}
                      </ul>
                    </div>
                  )}
                  {spent.length > 0 && (
                    <div>
                      <p className="mb-1.5 text-[10px] uppercase tracking-[0.12em] text-fog">
                        Spent history ({spent.length})
                      </p>
                      <ul className="space-y-2">
                        {spent.map((n) => (
                          <NoteRow key={n.commitment} note={n} onDownload={onDownloadNote} />
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {bottomTab === "orders" && (
          <>
            <div className="pos-mobile lg:hidden">
              {openLimitOrders.length === 0 ? (
                <p className="px-3 py-8 text-center text-sm text-fog">
                  No resting private limit orders. Switch to Limit to place one.
                </p>
              ) : (
                openLimitOrders.map((o) => {
                  const meta = marketById(o.marketId);
                  const pair = meta?.label ?? `Market ${o.marketId}`;
                  const dec = Math.max(2, meta?.priceDecimals ?? 2);
                  const limitUsd = Number(o.limitPrice) / 1e8;
                  const live = liveMarkByMarket[o.marketId];
                  const margin = Number(formatUnits(BigInt(o.margin), 6));
                  const distPct =
                    live != null && live > 0 ? ((limitUsd - live) / live) * 100 : null;
                  const filling = o.status === "filling";
                  return (
                    <div key={o.id} className="pos-card">
                      <div className="pos-card-top">
                        <span className="pos-card-pair">
                          {pair} ·{" "}
                          <span className={o.isLong ? "text-[var(--trade-green)]" : "text-[var(--trade-red)]"}>
                            {o.isLong ? "Long" : "Short"} {o.leverage}x
                          </span>
                        </span>
                        <span className="text-[11px] tabular-nums text-fog">
                          {filling
                            ? "Filling…"
                            : distPct != null
                              ? `${distPct >= 0 ? "+" : ""}${distPct.toFixed(2)}%`
                              : "Resting"}
                        </span>
                      </div>
                      <div className="pos-card-row">
                        <div className="pos-card-meta">
                          <span>
                            Limit
                            <b>${limitUsd.toLocaleString(undefined, { maximumFractionDigits: dec })}</b>
                          </span>
                          <span>
                            Mark
                            <b>
                              {live != null
                                ? `$${live.toLocaleString(undefined, { maximumFractionDigits: dec })}`
                                : "—"}
                            </b>
                          </span>
                          <span>
                            Margin
                            <b>${margin.toLocaleString(undefined, { maximumFractionDigits: 2 })}</b>
                          </span>
                        </div>
                        <div className="pos-card-actions">
                          <button
                            type="button"
                            className="pos-card-sell"
                            disabled={filling}
                            onClick={() => onCancelLimitOrder(o.id)}
                          >
                            {filling ? "Filling…" : "Cancel"}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="hidden h-full flex-col justify-between lg:flex">
              <table className="trade-table">
                <thead>
                  <tr>
                    <th>Asset</th>
                    <th>Side</th>
                    <th>Leverage</th>
                    <th>Margin</th>
                    <th>Notional</th>
                    <th>Limit price</th>
                    <th>Live mark</th>
                    <th>Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {openLimitOrders.length === 0 && (
                    <tr>
                      <td colSpan={9} className="py-8 text-center text-fog">
                        No resting private limit orders. Switch to Limit to place one.
                      </td>
                    </tr>
                  )}
                  {openLimitOrders.map((o) => {
                    const meta = marketById(o.marketId);
                    const dec = Math.max(2, meta?.priceDecimals ?? 2);
                    const limitUsd = Number(o.limitPrice) / 1e8;
                    const live = liveMarkByMarket[o.marketId];
                    const margin = Number(formatUnits(BigInt(o.margin), 6));
                    const notional = Number(formatUnits(BigInt(o.size), 6));
                    const distPct =
                      live != null && live > 0 ? ((limitUsd - live) / live) * 100 : null;
                    const filling = o.status === "filling";
                    return (
                      <tr key={o.id}>
                        <td className="text-paper">{meta?.label ?? `Market ${o.marketId}`}</td>
                        <td className={o.isLong ? "text-[var(--trade-green)]" : "text-[var(--trade-red)]"}>
                          {o.isLong ? "Long" : "Short"}
                        </td>
                        <td className="tabular-nums">{o.leverage}x</td>
                        <td className="tabular-nums">${margin.toFixed(2)}</td>
                        <td className="tabular-nums">${formatUsdw(notional, 0)}</td>
                        <td className="tabular-nums text-paper">
                          ${limitUsd.toLocaleString(undefined, { maximumFractionDigits: dec })}
                        </td>
                        <td className="tabular-nums">
                          {live != null
                            ? `$${live.toLocaleString(undefined, { maximumFractionDigits: dec })}`
                            : "—"}
                        </td>
                        <td className="tabular-nums">
                          {filling ? (
                            <span className="text-warn">Proving &amp; filling…</span>
                          ) : (
                            <span className="text-fog">
                              Resting
                              {distPct != null
                                ? ` (${distPct >= 0 ? "+" : ""}${distPct.toFixed(2)}%)`
                                : ""}
                            </span>
                          )}
                        </td>
                        <td className="text-right">
                          <button
                            type="button"
                            className="rounded border border-white/[0.12] px-2.5 py-1 text-[11px] uppercase tracking-[0.08em] text-paper hover:border-white/30 disabled:opacity-40"
                            disabled={filling}
                            onClick={() => onCancelLimitOrder(o.id)}
                          >
                            Cancel
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {openLimitOrders.length > 0 && (
                <p className="border-t border-white/[0.06] px-3 py-2 text-[11px] text-fog">
                  Private limit orders prove in your browser and settle on-chain via relayer — keep this tab open for auto-fill.
                </p>
              )}
            </div>
          </>
        )}

        {bottomTab === "history" && (
          <>
            <div className="pos-mobile lg:hidden">
              {orderHistory.length === 0 ? (
                <p className="px-3 py-8 text-center text-sm text-fog">
                  Fill history stays local until you place limit orders or export notes.
                </p>
              ) : (
                orderHistory.map((o) => {
                  const meta = marketById(o.marketId);
                  const dec = Math.max(2, meta?.priceDecimals ?? 2);
                  const pxUsd = Number(o.fillPrice ?? o.limitPrice) / 1e8;
                  const margin = Number(formatUnits(BigInt(o.margin), 6));
                  return (
                    <div key={o.id} className="pos-card">
                      <div className="pos-card-top">
                        <span className="pos-card-pair">
                          {meta?.label ?? `Market ${o.marketId}`} · {o.isLong ? "Long" : "Short"} {o.leverage}x
                        </span>
                        <span
                          className={`text-[11px] uppercase ${
                            o.status === "filled" ? "text-[var(--trade-green)]" : "text-fog"
                          }`}
                        >
                          {o.status}
                        </span>
                      </div>
                      <div className="pos-card-row">
                        <div className="pos-card-meta">
                          <span>
                            {o.status === "filled" ? "Fill" : "Limit"}
                            <b>${pxUsd.toLocaleString(undefined, { maximumFractionDigits: dec })}</b>
                          </span>
                          <span>
                            Margin
                            <b>${margin.toFixed(2)}</b>
                          </span>
                        </div>
                        {o.txHash ? (
                          <a
                            href={explorerTx(o.txHash)}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[11px] text-paper/80 underline"
                          >
                            Tx
                          </a>
                        ) : null}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <table className="trade-table hidden lg:table">
              <thead>
                <tr>
                  <th>Asset</th>
                  <th>Type</th>
                  <th>Side</th>
                  <th>Leverage</th>
                  <th>Margin</th>
                  <th>Limit price</th>
                  <th>Fill price</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {orderHistory.length === 0 && (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-fog">
                      Fill history stays local until you place limit orders or export notes.
                    </td>
                  </tr>
                )}
                {orderHistory.map((o) => {
                  const meta = marketById(o.marketId);
                  const dec = Math.max(2, meta?.priceDecimals ?? 2);
                  const limitUsd = Number(o.limitPrice) / 1e8;
                  const fillUsd = o.fillPrice ? Number(o.fillPrice) / 1e8 : null;
                  const margin = Number(formatUnits(BigInt(o.margin), 6));
                  return (
                    <tr key={o.id}>
                      <td className="text-paper">{meta?.label ?? `Market ${o.marketId}`}</td>
                      <td className="text-fog">Limit</td>
                      <td className={o.isLong ? "text-[var(--trade-green)]" : "text-[var(--trade-red)]"}>
                        {o.isLong ? "Long" : "Short"}
                      </td>
                      <td className="tabular-nums">{o.leverage}x</td>
                      <td className="tabular-nums">${margin.toFixed(2)}</td>
                      <td className="tabular-nums">
                        ${limitUsd.toLocaleString(undefined, { maximumFractionDigits: dec })}
                      </td>
                      <td className="tabular-nums">
                        {fillUsd != null
                          ? `$${fillUsd.toLocaleString(undefined, { maximumFractionDigits: dec })}`
                          : "—"}
                      </td>
                      <td
                        className={`uppercase text-[11px] ${
                          o.status === "filled" ? "text-[var(--trade-green)]" : "text-fog"
                        }`}
                      >
                        {o.status}
                      </td>
                      <td className="text-right">
                        {o.txHash ? (
                          <a
                            href={explorerTx(o.txHash)}
                            target="_blank"
                            rel="noreferrer"
                            className="rounded border border-white/[0.12] px-2 py-0.5 text-[10px] uppercase tracking-[0.08em] text-paper hover:border-white/30"
                          >
                            Tx
                          </a>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        )}
      </div>
      {editingPos
        ? (() => {
            const meta = marketById(editingPos.marketId);
            const dec = Math.max(2, meta?.priceDecimals ?? 2);
            const entry = Number(editingPos.entryPrice) / 1e8;
            const live = liveMarkByMarket[editingPos.marketId] ?? entry;
            const margin = Number(formatUnits(BigInt(editingPos.margin), 6));
            const notional = Number(formatUnits(BigInt(editingPos.size), 6));
            const dir = editingPos.isLong ? 1 : -1;

            const estAt = (raw: string) => {
              const target = Number(raw.replace(/,/g, ""));
              if (!entry || !Number.isFinite(target) || target <= 0) return null;
              const pnl = dir * ((target - entry) / entry) * notional;
              const pct = margin > 0 ? (pnl / margin) * 100 : 0;
              return { pnl, pct };
            };
            const tpEst = estAt(tpDraft);
            const slEst = estAt(slDraft);

            const applyRoi = (kind: "tp" | "sl", roiPct: number) => {
              if (!entry || editingPos.leverage <= 0) return;
              const move = (roiPct / 100) / editingPos.leverage;
              const target = entry * (1 + dir * move);
              if (target <= 0) return;
              setTpSlErr(null);
              if (kind === "tp") setTpDraft(target.toFixed(dec));
              else setSlDraft(target.toFixed(dec));
            };

            return createPortal(
              <div
                className="pos-settings-modal"
                role="dialog"
                aria-modal="true"
                aria-labelledby="pos-settings-title"
                onClick={() => setEditingPos(null)}
              >
                <div className="pos-settings-card" onClick={(event) => event.stopPropagation()}>
                  <div className="pos-settings-head">
                    <h2 id="pos-settings-title">Private TP / SL</h2>
                    <span className="rounded border border-[var(--trade-green)]/35 px-2 py-0.5 text-[10px] uppercase tracking-[0.08em] text-[var(--trade-green)]">
                      Off-chain · Zero gas
                    </span>
                  </div>
                  <p className="pos-settings-pair">
                    {meta?.label ?? `Market ${editingPos.marketId}`} ·{" "}
                    <span className={editingPos.isLong ? "text-[var(--trade-green)]" : "text-[var(--trade-red)]"}>
                      {editingPos.isLong ? "Long" : "Short"} {editingPos.leverage}x
                    </span>
                  </p>
                  <div className="mb-3 flex items-center justify-between text-[11px] tabular-nums text-fog">
                    <span>Entry ${entry.toLocaleString(undefined, { maximumFractionDigits: dec })}</span>
                    <span>Mark ${live.toLocaleString(undefined, { maximumFractionDigits: dec })}</span>
                  </div>

                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-[var(--trade-green)]">Take profit</span>
                        <div className="flex items-center gap-1">
                          {[25, 50, 100].map((roi) => (
                            <button
                              key={roi}
                              type="button"
                              className="rounded border border-white/[0.1] px-1.5 py-0.5 text-[10px] tabular-nums text-fog hover:border-[var(--trade-green)]/40 hover:text-[var(--trade-green)]"
                              onClick={() => applyRoi("tp", roi)}
                            >
                              +{roi}%
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="trade-input-wrap">
                        <span className="text-[11px] uppercase tracking-wide text-fog">TP</span>
                        <input
                          className="trade-input text-right"
                          value={tpDraft}
                          onChange={(e) => {
                            setTpDraft(e.target.value);
                            setTpSlErr(null);
                          }}
                          placeholder={editingPos.isLong ? "Above entry" : "Below entry"}
                          inputMode="decimal"
                          aria-label="Take profit price"
                        />
                        <span className="text-[11px] text-fog">USD</span>
                      </div>
                      {tpEst && (
                        <p className="text-right text-[11px] tabular-nums text-[var(--trade-green)]">
                          Est. {tpEst.pnl >= 0 ? "+" : "-"}${formatUsdw(Math.abs(tpEst.pnl))} ({tpEst.pct >= 0 ? "+" : ""}
                          {tpEst.pct.toFixed(1)}%)
                        </p>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-[var(--trade-red)]">Stop loss</span>
                        <div className="flex items-center gap-1">
                          {[-10, -25, -50].map((roi) => (
                            <button
                              key={roi}
                              type="button"
                              className="rounded border border-white/[0.1] px-1.5 py-0.5 text-[10px] tabular-nums text-fog hover:border-[var(--trade-red)]/40 hover:text-[var(--trade-red)]"
                              onClick={() => applyRoi("sl", roi)}
                            >
                              {roi}%
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="trade-input-wrap">
                        <span className="text-[11px] uppercase tracking-wide text-fog">SL</span>
                        <input
                          className="trade-input text-right"
                          value={slDraft}
                          onChange={(e) => {
                            setSlDraft(e.target.value);
                            setTpSlErr(null);
                          }}
                          placeholder={editingPos.isLong ? "Below entry" : "Above entry"}
                          inputMode="decimal"
                          aria-label="Stop loss price"
                        />
                        <span className="text-[11px] text-fog">USD</span>
                      </div>
                      {slEst && (
                        <p className="text-right text-[11px] tabular-nums text-[var(--trade-red)]">
                          Est. {slEst.pnl >= 0 ? "+" : "-"}${formatUsdw(Math.abs(slEst.pnl))} ({slEst.pct >= 0 ? "+" : ""}
                          {slEst.pct.toFixed(1)}%)
                        </p>
                      )}
                    </div>

                    {tpSlErr && (
                      <p className="text-[11px] text-[var(--trade-red)]">{tpSlErr}</p>
                    )}

                    <p className="text-[11px] leading-snug text-fog">
                      Stored locally &amp; in your encrypted backup. Auto-closes via Groth16 + relayer while this tab is open.
                    </p>
                  </div>

                  <div className="mt-4 flex items-center gap-2">
                    <button
                      type="button"
                      className="flex-1 rounded border border-white/20 bg-white px-3 py-2 text-xs font-semibold uppercase tracking-[0.08em] text-black hover:bg-white/90"
                      onClick={() => {
                        const res = onUpdatePositionTpSl(editingPos.commitment, tpDraft, slDraft);
                        if (!res.ok) {
                          setTpSlErr(res.error ?? "Invalid TP/SL");
                          return;
                        }
                        setEditingPos(null);
                      }}
                    >
                      Save TP/SL
                    </button>
                    {(editingPos.takeProfitPrice || editingPos.stopLossPrice) && (
                      <button
                        type="button"
                        className="rounded border border-white/[0.15] px-3 py-2 text-xs uppercase tracking-[0.08em] text-fog hover:border-white/30 hover:text-paper"
                        onClick={() => {
                          onUpdatePositionTpSl(editingPos.commitment, "", "");
                          setEditingPos(null);
                        }}
                      >
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      className="rounded border border-white/[0.12] px-3 py-2 text-xs uppercase tracking-[0.08em] text-paper hover:border-white/30"
                      onClick={() => setEditingPos(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              </div>,
              document.body,
            );
          })()
        : null}
    </div>
  );
}

function NoteRow({
  note,
  reserved = false,
  onDownload,
  onWithdraw,
}: {
  note: LocalNote;
  reserved?: boolean;
  onDownload: (n: LocalNote) => void;
  onWithdraw?: () => void;
}) {
  return (
    <li className="flex items-center justify-between gap-3 rounded-md border border-white/[0.06] px-3 py-2 text-xs">
      <div className="min-w-0">
        <div className="tabular-nums text-paper">
          ${formatUsdw(formatUnits(BigInt(note.amount), 6))}
        </div>
        <div className="mt-0.5 truncate font-mono text-fog">{note.commitment}</div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <NoteStatusTag note={note} reserved={reserved} />
        {onWithdraw && (
          <button
            type="button"
            className="rounded border border-white/[0.12] px-2 py-0.5 text-[10px] uppercase tracking-[0.08em] text-paper hover:border-white/30"
            onClick={() => onWithdraw()}
          >
            Unshield
          </button>
        )}
        <button
          type="button"
          className="rounded border border-white/[0.12] px-2 py-0.5 text-[10px] uppercase tracking-[0.08em] text-paper hover:border-white/30"
          onClick={() => onDownload(note)}
        >
          Download
        </button>
      </div>
    </li>
  );
}

function NoteStatusTag({ note, reserved = false }: { note: LocalNote; reserved?: boolean }) {
  if (note.pending && !note.spent) {
    return (
      <span className="rounded border border-white/20 px-1.5 py-0.5 text-[10px] uppercase tracking-[0.08em] text-fog">
        Pending
      </span>
    );
  }
  if (!note.spent && reserved) {
    return (
      <span
        className="rounded border border-warn/40 px-1.5 py-0.5 text-[10px] uppercase tracking-[0.08em] text-warn"
        title="Reserved by a resting private limit order"
      >
        Limit
      </span>
    );
  }
  if (!note.spent) {
    return (
      <span className="rounded border border-[var(--trade-green)]/40 px-1.5 py-0.5 text-[10px] uppercase tracking-[0.08em] text-[var(--trade-green)]">
        Live
      </span>
    );
  }
  if (note.spentBy === "withdraw") {
    return (
      <span className="rounded border border-white/20 px-1.5 py-0.5 text-[10px] uppercase tracking-[0.08em] text-fog">
        Withdraw
      </span>
    );
  }
  if (note.spentBy === "trade") {
    return (
      <span className="rounded border border-[var(--trade-red)]/35 px-1.5 py-0.5 text-[10px] uppercase tracking-[0.08em] text-[var(--trade-red)]">
        Trade
      </span>
    );
  }
  return (
    <span className="rounded border border-white/15 px-1.5 py-0.5 text-[10px] uppercase tracking-[0.08em] text-fog">
      Spent
    </span>
  );
}
