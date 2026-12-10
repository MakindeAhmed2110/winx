import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { formatUnits } from "viem";
import { explorerTx, marketById } from "../../lib/config";
import { formatUsdw } from "../../lib/format";
import { markets } from "../../lib/config";
import { CloseAllPopup } from "../Popup";
import { useSettlementMarks } from "../../hooks/useSettlementMarks";
import type { LocalNote, LocalPosition } from "../../lib/privacy/notes";
import type { TradeDeskState } from "../../hooks/useTradeDesk";

/** Figma table text: Satoshi 12px, -2% tracking, uppercase. */
const TEXT = "text-[12px] uppercase leading-normal tracking-[-0.24px] tabular-nums";
/** Single labels are trimmed to cap height like Figma's text boxes. Table cells
 * aren't, so truncation doesn't clip descenders; Satoshi's cap centre sits
 * within ~0.1px of its line-box centre, so they still line up with Figma. */
const CELL = `${TEXT} [text-box:trim-both_cap_alphabetic]`;
/** Figma gain / loss colours. */
const UP = "text-[#0fedbe]";
const DOWN = "text-[#f63c6b]";

/**
 * Figma account table header: 35px row, 20px side padding, 10px between the
 * equal-width columns and a 120px action column; labels at 50% with a 1px
 * white 20% line under the row. The first row starts 10.94px below it.
 * Below 1536px wide the action column narrows to 84px (Close + More need 81)
 * so the column labels still fit.
 */
/** The action column: 120px, 84px below 1536px wide (Close + More need 81). */
const ACTION_W = "w-[120px] max-2xl:w-[84px]";

function TableHead({
  cols,
  sortable,
  action,
  actionW = ACTION_W,
}: {
  cols: readonly string[];
  /** A column drawn with the sort caret at its right edge (Figma Mark price). */
  sortable?: string;
  /** Header content for the action column (Figma "Close all"). */
  action?: ReactNode;
  /** Action column width, when a table needs it wider than the default. */
  actionW?: string;
}) {
  return (
    <div className="mb-[10.94px] flex h-[35px] items-center gap-2.5 px-2.5 shadow-[0_1px_0_rgba(255,255,255,0.2)]">
      {cols.map((c) => (
        <span key={c} className="flex min-w-px flex-1 items-center justify-between gap-1">
          <span className={`truncate text-white opacity-50 ${TEXT}`}>{c}</span>
          {c === sortable ? (
            <img src="/icons/caret-up-down-18.svg" alt="" width={18} height={18} className="size-[18px] shrink-0" />
          ) : null}
        </span>
      ))}
      <span className={`flex shrink-0 items-center justify-end ${actionW}`}>{action}</span>
    </div>
  );
}

/** Figma account table row: 38.41px tall, rows 2px apart. */
function TableRow({
  cells,
  action,
  actionW = ACTION_W,
}: {
  cells: ReactNode[];
  action: ReactNode;
  actionW?: string;
}) {
  return (
    <div className="flex h-[38.41px] items-center gap-2.5 px-2.5">
      {cells.map((c, i) => (
        <span key={i} className="flex min-w-px flex-1 items-center">
          <span className={`truncate text-white ${TEXT}`}>{c}</span>
        </span>
      ))}
      <span className={`flex shrink-0 items-center justify-end gap-0.5 ${actionW}`}>
        {action}
      </span>
    </div>
  );
}

function EmptyRow({ children }: { children: string }) {
  return (
    <div className="flex h-[38.41px] items-center justify-center px-5">
      <span className="text-[12px] leading-normal tracking-[-0.24px] text-white/50">{children}</span>
    </div>
  );
}

/** Figma "Glass button" (Text): white 10%, 12px side padding, 19px tall. */
function GlassButton({
  children,
  disabled,
  onClick,
  solid,
}: {
  children: ReactNode;
  disabled?: boolean;
  onClick: () => void;
  /** Figma "Close all": a solid white button with black text. */
  solid?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`flex h-[19px] shrink-0 items-center justify-center whitespace-nowrap px-3 transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-40 ${
        solid
          ? "bg-white hover:bg-white/85 disabled:hover:bg-white"
          : "bg-white/10 hover:bg-white/15 disabled:hover:bg-white/10"
      }`}
    >
      <span className={`${solid ? "text-black" : "text-white"} ${CELL}`}>{children}</span>
    </button>
  );
}

export function PositionsPanel({
  desk,
  variant = "trade",
  tradersPanelOpen,
  onToggleTradersPanel,
}: {
  desk: TradeDeskState;
  /** "portfolio": Figma's Portfolio Positions pane (Balances tab, close-all row). */
  variant?: "trade" | "portfolio";
  /** Whether the order panel beside the page is showing (Traders panel button). */
  tradersPanelOpen?: boolean;
  /** Shows or hides that order panel. Without it the button isn't drawn. */
  onToggleTradersPanel?: () => void;
}) {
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
  const [settingsPair, setSettingsPair] = useState<string | null>(null);
  const [closingAll, setClosingAll] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);
  const [editingPos, setEditingPos] = useState<LocalPosition | null>(null);
  const [tpDraft, setTpDraft] = useState("");
  const [slDraft, setSlDraft] = useState("");
  const [tpSlErr, setTpSlErr] = useState<string | null>(null);
  const ordersRef = useRef<HTMLDivElement>(null);
  const [filter, setFilter] = useState<PositionFilter>(NO_FILTER);
  const filtered = filter.market !== "all" || filter.side !== "all";
  // The positions the filter lets through; Close all lists just these.
  const shown = positions.filter(
    (p) =>
      (filter.market === "all" || p.marketId === filter.market) &&
      (filter.side === "all" || (filter.side === "long") === p.isLong),
  );

  const closeAll = async (ids: string[]) => {
    const picked = shown.filter((p) => ids.includes(p.commitment));
    if (busy || closingAll || !address || picked.length === 0) return;
    setClosingAll(true);
    try {
      for (const position of picked) {
        await onClosePosition(position);
      }
    } finally {
      setClosingAll(false);
    }
  };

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
    ["orderHistory", "Order history"],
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
          <span>Positions</span>
        </button>
        <div className="pos-orders" ref={ordersRef}>
          <button
            type="button"
            className={`pos-tab pos-tab-orders ${
              bottomTab === "orders" || bottomTab === "history" || bottomTab === "orderHistory"
                ? "is-active"
                : ""
            }`}
            aria-expanded={ordersOpen}
            onClick={() => setOrdersOpen((open) => !open)}
          >
            <span>{openLimitOrders.length > 0 ? `Open orders (${openLimitOrders.length})` : "Open orders"}</span>
            <img src="/logo/mobile/caret.svg" alt="" width={16} height={16} />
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
                  setBottomTab("orderHistory");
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
          <span>{variant === "portfolio" ? "Balances" : "Info"}</span>
        </button>
      </div>
      {/* Figma "Account panel" tabs row: 20px tall, tabs on the left (bottom
          aligned), Filter on the right 20px in from the edge. */}
      <div className="hidden h-[19px] shrink-0 items-end justify-between gap-2.5 lg:flex">
        <OverflowTabs>
          {tabs.map(([k, label]) => (
            <button
              key={k}
              type="button"
              aria-pressed={bottomTab === k}
              className={`trade-tab ${bottomTab === k ? "is-active" : ""}`}
              onClick={() => setBottomTab(k)}
            >
              <span>{label}</span>
            </button>
          ))}
        </OverflowTabs>
        {/* Figma: Filter, then the Traders panel toggle (underlined while the
            order book shows), both in the tab font. */}
        <div className="flex shrink-0 items-center">
          <FilterMenu value={filter} onChange={(patch) => setFilter((f) => ({ ...f, ...patch }))} />
          {onToggleTradersPanel ? (
            <button
              type="button"
              aria-pressed={tradersPanelOpen}
              className={`pos-head-btn ${tradersPanelOpen ? "is-active" : ""}`}
              onClick={onToggleTradersPanel}
            >
              <span>Traders panel</span>
              <img src="/icons/sidebar-simple-16.svg" alt="" width={16} height={16} className="size-4" />
            </button>
          ) : null}
        </div>
      </div>

      <div key={bottomTab} className="trade-swap min-h-0 flex-1 overflow-auto">
        {bottomTab === "positions" && (
          <>
          <div className="pos-mobile lg:hidden">
            {variant === "portfolio" ? (
              <div className="pos-summary">
                <span>
                  {positions.length} open position{positions.length === 1 ? "" : "s"}
                </span>
                <button
                  type="button"
                  className="pos-close-all"
                  disabled={busy || closingAll || !address || positions.length === 0}
                  onClick={() => setConfirmAll(true)}
                >
                  <span>{closingAll ? "Closing…" : "Close all"}</span>
                </button>
              </div>
            ) : null}
            {shown.length === 0 && (
              <p className="px-3 py-8 text-center text-sm text-fog">
                {positions.length > 0 && filtered
                  ? "No positions match this filter."
                  : "No private positions yet. Place an order to open one."}
              </p>
            )}
            {shown.map((p) => {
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
                        {/* Close the position (a long is sold, a short bought back). */}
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
          <div className="hidden lg:block">
            <TableHead
              cols={["Asset", "Quantity", "Cost basis", "Entry price", "Mark price", "Unrealized P&L"]}
              sortable="Mark price"
              action={
                shown.length > 0 ? (
                  <GlassButton
                    solid
                    disabled={busy || closingAll || !address}
                    onClick={() => setConfirmAll(true)}
                  >
                    {closingAll ? "Closing…" : "Close all"}
                  </GlassButton>
                ) : null
              }
            />
            <div className="flex flex-col gap-0.5">
              {shown.length === 0 && (
                <EmptyRow>
                  {positions.length > 0 && filtered
                    ? "No positions match this filter."
                    : "No private positions yet. Place an order to open one."}
                </EmptyRow>
              )}
              {shown.map((p) => {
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
                const pair = meta?.label ?? `Market ${p.marketId}`;
                // Figma has no Side column: a short's quantity is negative.
                const qty = entry > 0 ? notional / entry : 0;
                return (
                  <TableRow
                    key={p.commitment}
                    cells={[
                      // Side and leverage beside the pair: separate trades on
                      // one coin are otherwise hard to tell apart.
                      <span key="asset" className="whitespace-nowrap">
                        {pair}{" "}
                        <span className={p.isLong ? UP : DOWN}>
                          {p.isLong ? "Long" : "Short"} {p.leverage}x
                        </span>
                      </span>,
                      `${p.isLong ? "" : "-"}${qty.toLocaleString(undefined, { maximumFractionDigits: 4 })}`,
                      `$${margin.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                      `$${entry.toLocaleString(undefined, { maximumFractionDigits: dec })}`,
                      `$${mark.toLocaleString(undefined, { maximumFractionDigits: dec })}`,
                      <span key="pnl" className={up ? UP : DOWN}>
                        {up ? "" : "-"}${Math.abs(pnl).toFixed(2)} ({pct.toFixed(1)}%)
                      </span>,
                    ]}
                    action={
                      <>
                        <GlassButton onClick={() => openTpSlEditor(p)}>
                          {/* Private off-chain Take Profit / Stop Loss. */}
                          {tpUsd != null || slUsd != null ? (
                            <>
                              <span className={UP}>
                                {tpUsd != null ? `$${tpUsd.toLocaleString(undefined, { maximumFractionDigits: dec })}` : "—"}
                              </span>
                              {" / "}
                              <span className={DOWN}>
                                {slUsd != null ? `$${slUsd.toLocaleString(undefined, { maximumFractionDigits: dec })}` : "—"}
                              </span>
                            </>
                          ) : (
                            "TP / SL"
                          )}
                        </GlassButton>
                        <GlassButton
                          disabled={busy || !address}
                          onClick={() => void onClosePosition(p)}
                        >
                          {/* Close the position (a long is sold, a short bought back). */}
                          Close
                        </GlassButton>
                        <button
                          type="button"
                          aria-label={`${pair} settings`}
                          onClick={() => setSettingsPair(meta?.pair.replace("-", "/") ?? pair)}
                          className="flex size-[19px] items-center justify-center bg-white/10 transition-colors duration-200 hover:bg-white/15"
                        >
                          <img
                            src="/icons/dots-three-vertical-16.svg"
                            alt=""
                            width={16}
                            height={16}
                          />
                        </button>
                      </>
                    }
                  />
                );
              })}
            {positions.some((p) => p.takeProfitPrice || p.stopLossPrice) && (
              <p className="px-5 py-2 text-[12px] tracking-[-0.24px] text-white/50">
                Private TP/SL stays off-chain (hidden from the book) and auto-closes via Groth16 + relayer — keep this tab open.
              </p>
            )}
            </div>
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
          <div className="hidden lg:block">
            <TableHead cols={["Asset", "Wallet", "Shielded (Live notes)"]} />
            <div className="flex flex-col gap-0.5">
              <TableRow
                cells={[
                  "USDW",
                  usdwDisplay,
                  <span
                    key="shielded"
                    title="Sum of unspent Live notes only. Trade/Withdraw tags are spent."
                  >
                    {shieldedDisplay}
                  </span>,
                ]}
                action={
                  shieldedBal > 0n ? (
                    <GlassButton disabled={busy || !address} onClick={() => void onWithdraw()}>
                      Unshield
                    </GlassButton>
                  ) : null
                }
              />
              <TableRow
                cells={["ETH", ethDisplay, <span key="eth" className="opacity-50">—</span>]}
                action={null}
              />
            </div>
          </div>
        )}

        {(bottomTab === "notes" || bottomTab === "balances") && (
          <div className="flex flex-col gap-2 p-3 lg:hidden">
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

        {bottomTab === "notes" && (
          <div className="hidden lg:block">
            <NotesTable
              notes={notes}
              canWithdraw={Boolean(address) && !busy}
              onWithdraw={onWithdrawNote}
              onDownload={onDownloadNote}
              onDownloadAll={() => onDownloadNotes()}
            />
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

        {bottomTab === "orderHistory" && (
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

        {bottomTab === "history" && (
          <div className="flex h-full items-center justify-center p-6 text-sm text-fog lg:text-[12px] lg:tracking-[-0.24px] lg:text-white/50">
            Fill history stays local until you export notes.
          </div>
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
      {confirmAll ? (
        <CloseAllPopup
          items={shown.map((p) => {
            const entry = Number(p.entryPrice) / 1e8;
            const mark = liveMarkByMarket[p.marketId] ?? entry;
            const notional = Number(formatUnits(BigInt(p.size), 6));
            const margin = Number(formatUnits(BigInt(p.margin), 6));
            const pnl = entry > 0 ? (p.isLong ? 1 : -1) * ((mark - entry) / entry) * notional : 0;
            return {
              id: p.commitment,
              asset: `${closeAllLabel(p.marketId)} ${p.isLong ? "Long" : "Short"}`,
              pnl,
              pct: margin > 0 ? (pnl / margin) * 100 : 0,
            };
          })}
          busy={closingAll}
          onCancel={() => setConfirmAll(false)}
          onConfirm={(ids) => {
            void closeAll(ids).finally(() => setConfirmAll(false));
          }}
        />
      ) : null}
    </div>
  );
}

function closeAllLabel(marketId: number): string {
  if (marketId === markets.btc.id) return markets.btc.label;
  if (marketId === markets.eth.id) return markets.eth.label;
  return `Market ${marketId}`;
}

type PositionFilter = { market: "all" | 1 | 2; side: "all" | "long" | "short" };
const NO_FILTER: PositionFilter = { market: "all", side: "all" };
const FILTER_GROUPS = [
  {
    key: "market",
    label: "Market",
    options: [
      { value: "all", label: "All markets" },
      { value: 1, label: "BTC-PERP" },
      { value: 2, label: "ETH-PERP" },
    ],
  },
  {
    key: "side",
    label: "Side",
    options: [
      { value: "all", label: "All sides" },
      { value: "long", label: "Long" },
      { value: "short", label: "Short" },
    ],
  },
] as const;

/**
 * Filter trigger and its menu: the order book selectors' glass menu (black
 * 82%, 1px white 7% stroke, blur) with a Market and a Side group. The chosen
 * option is full white, the rest 50%, 80% on hover. Picking keeps the menu
 * open so both can be set; a click outside or Escape closes it. The trigger
 * stays full white while a filter is on.
 */
function FilterMenu({
  value,
  onChange,
}: {
  value: PositionFilter;
  /** Merges the picked option into the current filter. */
  onChange: (patch: Partial<PositionFilter>) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const on = value.market !== "all" || value.side !== "all";

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        className={`pos-head-btn ${open || on ? "is-on" : ""}`}
        onClick={() => setOpen((v) => !v)}
      >
        <span>{on ? "Filter (on)" : "Filter"}</span>
        <img src="/icons/funnel-20.svg" alt="" width={16} height={16} className="size-4" />
      </button>
      <div
        role="menu"
        aria-label="Filter positions"
        className={`absolute top-[calc(100%+8px)] right-0 z-30 flex w-[168px] flex-col gap-1 bg-black/[0.82] p-1 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)] backdrop-blur-[20px] transition-[opacity,translate] duration-150 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
          open ? "translate-y-0 opacity-100" : "pointer-events-none -translate-y-1 opacity-0"
        }`}
      >
        {FILTER_GROUPS.map((group) => (
          <div key={group.key} role="group" aria-label={group.label} className="flex flex-col">
            <span className={`px-2.5 pt-2 pb-1.5 text-white/40 ${CELL}`}>{group.label}</span>
            {group.options.map((option) => {
              const selected = value[group.key] === option.value;
              return (
                <button
                  key={String(option.value)}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  tabIndex={open ? 0 : -1}
                  onClick={() => onChange({ [group.key]: option.value })}
                  className={`flex h-7 w-full items-center px-2.5 transition-[opacity,background-color] duration-150 hover:bg-white/5 ${
                    selected ? "bg-white/10 opacity-100" : "opacity-50 hover:opacity-80"
                  }`}
                >
                  <span className={`text-white ${CELL}`}>{option.label}</span>
                </button>
              );
            })}
          </div>
        ))}
        <button
          type="button"
          tabIndex={open ? 0 : -1}
          disabled={!on}
          onClick={() => onChange(NO_FILTER)}
          className="mt-1 flex h-7 w-full items-center justify-center bg-white/10 transition-colors duration-150 hover:bg-white/15 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-white/10"
        >
          <span className={`text-white ${CELL}`}>Clear filter</span>
        </button>
      </div>
    </div>
  );
}

/**
 * The account panel's tab strip. When the panel is too narrow for every tab it
 * scrolls sideways, and the cut-off side fades out under a caret that scrolls
 * the hidden tabs into view, so Filter and Traders panel always keep their room.
 */
function OverflowTabs({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const max = el.scrollWidth - el.clientWidth;
      const left = el.scrollLeft > 1;
      const right = el.scrollLeft < max - 1;
      setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of Array.from(el.children)) observer.observe(child);
    return () => {
      el.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, []);

  const nudge = (dir: 1 | -1) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: dir * el.clientWidth * 0.6, behavior: "smooth" });
  };

  // 56px fade on each cut-off side; the caret sits over the faded part.
  const fade = 56;
  const mask = `linear-gradient(to right, ${edges.left ? `transparent, #000 ${fade}px` : "#000"}, ${
    edges.right ? `#000 calc(100% - ${fade}px), transparent` : "#000"
  })`;

  return (
    <div className="relative flex min-w-0 flex-1">
      {/* Scrolls sideways on narrow screens, which also clips vertically, so
          3px of bottom padding (offset by the margin) leaves room for the
          selected tab's 3px stroke below it. */}
      <div
        ref={ref}
        className="no-scrollbar -mb-[3px] flex min-w-0 items-center overflow-x-auto pb-[3px]"
        style={{ maskImage: mask, WebkitMaskImage: mask }}
      >
        {children}
      </div>
      {edges.left ? (
        <button
          type="button"
          aria-label="Show earlier tabs"
          onClick={() => nudge(-1)}
          className="absolute top-0 left-0 flex h-[19px] w-5 items-center justify-start opacity-70 transition-opacity duration-200 hover:opacity-100"
        >
          <img src="/logo/icon-caret-right.svg" alt="" width={16} height={16} className="size-4 rotate-180" />
        </button>
      ) : null}
      {edges.right ? (
        <button
          type="button"
          aria-label="Show more tabs"
          onClick={() => nudge(1)}
          className="absolute top-0 right-0 flex h-[19px] w-5 items-center justify-end opacity-70 transition-opacity duration-200 hover:opacity-100"
        >
          <img src="/logo/icon-caret-right.svg" alt="" width={16} height={16} className="size-4" />
        </button>
      ) : null}
    </div>
  );
}

/**
 * Notes tab on desktop, in the account table's style: Amount, Note and Status
 * columns, Unshield and Download in the action column, Download all in the
 * header. Live notes first, then pending, then spent ones.
 */
function NotesTable({
  notes,
  canWithdraw,
  onWithdraw,
  onDownload,
  onDownloadAll,
}: {
  notes: LocalNote[];
  canWithdraw: boolean;
  onWithdraw: (n: LocalNote) => void;
  onDownload: (n: LocalNote) => void;
  onDownloadAll: () => void;
}) {
  const rank = (n: LocalNote) => (n.spent ? 2 : n.pending ? 1 : 0);
  const sorted = [...notes].sort((a, b) => rank(a) - rank(b));
  // Unshield + the download icon need ~97px, so this table keeps 120px.
  const actionW = "w-[120px]";
  return (
    <>
      <TableHead
        cols={["Amount", "Note", "Status"]}
        actionW={actionW}
        action={
          notes.length > 0 ? (
            <GlassButton solid onClick={onDownloadAll}>
              Download all
            </GlassButton>
          ) : null
        }
      />
      <div className="flex flex-col gap-0.5">
        {notes.length === 0 && <EmptyRow>No shielded notes in this browser.</EmptyRow>}
        {sorted.map((n) => {
          const live = !n.spent && !n.pending;
          const short = `${n.commitment.slice(0, 6)}…${n.commitment.slice(-4)}`;
          return (
            <TableRow
              key={n.commitment}
              actionW={actionW}
              cells={[
                `${formatUsdw(formatUnits(BigInt(n.amount), 6))} USDW`,
                <span key="note" className="normal-case" title={n.commitment}>
                  {short}
                </span>,
                <NoteStatus key="status" note={n} />,
              ]}
              action={
                <>
                  {live ? (
                    <GlassButton disabled={!canWithdraw} onClick={() => onWithdraw(n)}>
                      Unshield
                    </GlassButton>
                  ) : null}
                  <button
                    type="button"
                    aria-label={`Download note ${short}`}
                    title="Download a backup of this note"
                    onClick={() => onDownload(n)}
                    className="flex size-[19px] items-center justify-center bg-white/10 transition-colors duration-200 hover:bg-white/15"
                  >
                    <img src="/icons/download-simple-16.svg" alt="" width={16} height={16} />
                  </button>
                </>
              }
            />
          );
        })}
      </div>
      <p className="mt-[10.94px] px-2.5 text-[12px] leading-normal tracking-[-0.24px] text-white/50">
        Closing a position pays out to a Live note; Unshield moves it to your wallet. Trade and
        Withdraw notes are already spent. Download a backup before clearing this browser&apos;s
        storage.
      </p>
    </>
  );
}

/** A note's status as table text: Live in the gain colour, Trade in the loss colour. */
function NoteStatus({ note }: { note: LocalNote }) {
  if (note.pending && !note.spent) return <span className="opacity-50">Pending</span>;
  if (!note.spent) return <span className={UP}>Live</span>;
  if (note.spentBy === "trade") return <span className={DOWN}>Spent · Trade</span>;
  if (note.spentBy === "withdraw") return <span className="opacity-50">Spent · Withdraw</span>;
  return <span className="opacity-50">Spent</span>;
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
