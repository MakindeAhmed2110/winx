import { useEffect, useMemo, useRef, useState } from "react";
import { useVenue } from "../../lib/venue";
import { erc20Abi, formatEther, formatUnits, getAddress } from "viem";
import { usePublicClient, useReadContract } from "wagmi";
import { usePrivy } from "@privy-io/react-auth";
import { usePrivyStatus } from "../auth/privy-status";
import { PrivyAddressSync } from "../../hooks/useSessionAddress";
import { useTradeDesk } from "../../hooks/useTradeDesk";
import { useSettlementMarks } from "../../hooks/useSettlementMarks";
import { addresses, marketById, markets, robinhoodTestnet } from "../../lib/config";
import {
  embeddedWalletAddress,
  externalWalletAddress,
  isDirectWallet,
  useTradingAddress,
} from "../../lib/operating-wallet";
import type { LocalPosition } from "../../lib/privacy/notes";
import { PositionsPanel } from "../trade/PositionsPanel";
import { TradeHeader } from "../trade/TradeHeader";
import { openHlFunds } from "../trade/HlFundsModal";
import { hlBalances, useHlAccount } from "../../lib/hyperliquid/account";
import { SettingsMenu } from "../trade/SettingsMenu";
import { TradeFooter } from "../trade/TradeFooter";
import { CardGlow, type GlowLayer } from "../CardGlow";
import { PageBackdrop } from "../PageBackdrop";
import { CloseAllPopup } from "../Popup";
import { BlurMorph } from "../BlurMorph";
import { MorphStage } from "../MorphStage";
import { PortfolioOverviewSkeleton } from "../PageSkeletons";
import { PositionsSkeleton, SkeletonCover, skelHost } from "../trade/TradeSkeletons";
import { usePageReadyGate } from "../../lib/page-ready";

/** The Portfolio overview card's two Figma glows (card 1678 x 516 in Figma). */
const PORTFOLIO_GLOW: readonly GlowLayer[] = [
  { left: "-85.37%", top: "-49.71%", width: "176.14%", height: "99.42%", rotate: 44 },
  { left: "-6.75%", top: "-36.19%", width: "128.27%", height: "72.39%", rotate: 42.6 },
];
import { TradeSuccessModal } from "../trade/TradeSuccessModal";
import { useUsdwSeries } from "../../hooks/useUsdwSeries";
import { PortfolioCashModal } from "./PortfolioCashModal";
import { openEmbeddedSend } from "../../lib/embedded-send";
import { PortfolioChart } from "./PortfolioChart";

type WorthView = "all" | "shielded" | "unshielded";
type MobilePane = "worth" | "positions";
type AccountTab = "positions" | "balances" | "tools" | "orders" | "trades";

const WORTH_TABS: { id: WorthView; label: string }[] = [
  { id: "all", label: "All" },
  { id: "shielded", label: "Shielded" },
  { id: "unshielded", label: "Unshielded" },
];

const RANGES = ["1D", "2D", "7D", "2W", "1M", "All"];

const ACCOUNT_TABS: { id: AccountTab; label: string }[] = [
  { id: "positions", label: "Positions" },
  { id: "balances", label: "Balances" },
  { id: "tools", label: "Notes" },
  { id: "orders", label: "Open orders" },
  { id: "trades", label: "Trade history" },
];

function marketLabel(marketId: number): string {
  return marketById(marketId)?.label ?? `Market ${marketId}`;
}

function money(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return "—";
  return value.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

export function PortfolioPage() {
  const desk = useTradeDesk();
  const hl = useVenue() === "hyperliquid";
  const privyStatus = usePrivyStatus();
  const marks = useSettlementMarks();
  const [view, setView] = useState<WorthView>("all");
  const [range, setRange] = useState("All");
  const [pane, setPane] = useState<MobilePane>("worth");
  const [accountTab, setAccountTab] = useState<AccountTab>("positions");
  useEffect(() => {
    if (hl && accountTab === "tools") setAccountTab("positions");
  }, [hl, accountTab]);
  const [cash, setCash] = useState<"deposit" | "withdraw" | "swap" | null>(null);
  // A venue switch closes the private cash window.
  useEffect(() => setCash(null), [hl]);
  const [sellAll, setSellAll] = useState(false);
  const [closingAll, setClosingAll] = useState(false);

  const rowsOf = (positions: typeof desk.positions) =>
    positions.map((position) => {
      const entry = Number(position.entryPrice) / 1e8;
      const live = marks[position.marketId];
      const mark = live != null && live > 0 ? live : entry;
      const margin = Number(formatUnits(BigInt(position.margin), 6));
      const notional = Number(formatUnits(BigInt(position.size), 6));
      const dir = position.isLong ? 1 : -1;
      const pnl = entry > 0 ? dir * ((mark - entry) / entry) * notional : 0;
      const pct = margin > 0 ? (pnl / margin) * 100 : 0;
      const qty = mark > 0 ? notional / mark : 0;
      return { position, entry, mark, margin, notional, pnl, pct, qty };
    });
  const rows = useMemo(() => rowsOf(desk.positions), [desk.positions, marks]); // eslint-disable-line react-hooks/exhaustive-deps
  // One balance: private positions count in Public mode too.
  const privateRows = useMemo(
    () => (hl && desk.money.on ? rowsOf(desk.privateSide.positions) : rows),
    [hl, desk.money.on, desk.privateSide.positions, rows, marks], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const { user, authenticated } = usePrivy();
  const external = authenticated ? externalWalletAddress(user) : undefined;
  const embedded = authenticated ? embeddedWalletAddress(user) : undefined;
  const direct = isDirectWallet(external);
  const showWalletSwitch = Boolean(embedded && external && !direct);
  const canSendEmbedded = Boolean(embedded && external && direct);
  const [hold, setHold] = useState<"embedded" | "external">("external");
  const walletBals = useSplitBalances(
    showWalletSwitch || canSendEmbedded ? embedded : undefined,
    showWalletSwitch || canSendEmbedded ? external : undefined,
  );
  const picked = showWalletSwitch ? walletBals[hold] : undefined;
  const wallet = picked
    ? picked.usdg
    : desk.usdwBal !== undefined
      ? Number(desk.usdwBal) / 1e6
      : 0;
  const ethText =
    view === "shielded"
      ? (0).toFixed(6)
      : picked
        ? picked.eth.toFixed(6)
        : desk.ethDisplay;
  // Wallet USDG on Robinhood Chain, read for the trading address in both venues.
  const { data: walletUsdwRaw } = useReadContract({
    address: addresses.usdw,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: desk.address ? [desk.address] : undefined,
    chainId: robinhoodTestnet.id,
    query: { enabled: Boolean(desk.address), refetchInterval: 8_000 },
  });
  const walletUsdw = walletUsdwRaw != null ? Number(walletUsdwRaw) / 1e6 : 0;
  // USDC in the user's Hyperliquid account (positions included), in both venues.
  // The trading wallet is known a moment before wagmi adopts it.
  const trading = useTradingAddress();
  const hlAccount = useHlAccount(desk.address ?? trading);
  const hlUsdc = hlBalances(hlAccount).value;
  // One balance: both modes show the same total, made of both sides. Public
  // (Hyperliquid) money is never shielded; only shielded notes and private
  // positions are. Off in the demo, where each mode shows its own side.
  const one = desk.money.on;
  const shielded = one ? Number(desk.privateSide.shieldedBal) / 1e6 : hl ? 0 : Number(desk.shieldedBal) / 1e6;
  const walletSide = one ? (picked ? picked.usdg : Number(desk.privateSide.usdgBal ?? 0n) / 1e6) : wallet;
  // Wallet ETH, priced at the ETH mark, so the total is USDG plus that dollar value.
  const ethQty = picked ? picked.eth : Number(desk.ethDisplay);
  const ethHeld = Number.isFinite(ethQty) ? ethQty : 0;
  const ethPrice = marks[markets.eth.id];
  const ethUsd = ethPrice != null && ethPrice > 0 ? ethHeld * ethPrice : 0;
  // Each open position is worth its margin plus its P&L, and never less than
  // nothing (a position can't lose more than its margin), so one deep loser
  // doesn't cancel out the others' value.
  const perpsEquity = rows.reduce((sum, row) => sum + Math.max(0, row.margin + row.pnl), 0);
  const pnl = rows.reduce((sum, row) => sum + row.pnl, 0);
  const privateEquity = privateRows.reduce((sum, row) => sum + Math.max(0, row.margin + row.pnl), 0);
  const unshielded = walletSide + hlUsdc + ethUsd;
  const totalEquity = one
    ? unshielded + shielded + privateEquity
    : hl
      ? hlUsdc + walletUsdw + ethUsd
      : wallet + shielded + perpsEquity + ethUsd;
  // Private positions are shielded, so the Shielded tab counts them (and moves
  // with their P&L). Unshielded is the wallet's USDG plus its ETH. Together they make All.
  const headline =
    view === "shielded"
      ? one
        ? shielded + privateEquity
        : hl
          ? 0
          : shielded + perpsEquity
      : view === "unshielded"
        ? one
          ? unshielded
          : hl
            ? totalEquity
            : wallet + ethUsd
        : totalEquity;
  const connected = Boolean(desk.address) || desk.usdwBal !== undefined;
  // The chips under the headline follow the balance tab: Shielded is the
  // shielded USDG and the private positions (no ETH: it only sits in the
  // wallet, for gas); Unshielded is the wallet's USDG and ETH (no positions).
  const chipUsdw = view === "shielded" ? shielded : view === "unshielded" ? wallet : wallet + shielded;

  const curvePositions = useMemo(
    () =>
      // Public positions already move the Hyperliquid balance itself.
      (desk.money.on ? privateRows : rows).map((row) => ({
        marketId: row.position.marketId,
        isLong: row.position.isLong,
        entry: row.entry,
        notional: row.notional,
        createdAt: row.position.createdAt,
        mark: row.mark,
      })),
    [rows, privateRows, desk.money.on],
  );
  const marginBooked = rows.reduce((sum, row) => sum + row.margin, 0);
  const book = wallet + shielded + marginBooked;
  // The chart and its % follow the balance tab (All / Shielded / Unshielded).
  // ETH's dollar value sits in All and Unshielded, with the wallet that holds it.
  const usdw = useUsdwSeries(
    desk.address,
    connected
      ? one
        ? {
            total: unshielded + shielded + privateRows.reduce((sum, row) => sum + row.margin, 0),
            shielded: shielded + privateRows.reduce((sum, row) => sum + row.margin, 0),
            wallet: unshielded,
          }
        : hl
        ? { total: totalEquity, shielded: 0, wallet: totalEquity }
        : { total: book + ethUsd, shielded: book - wallet, wallet: wallet + ethUsd }
      : { total: 0, shielded: 0, wallet: 0 },
    curvePositions,
    range,
    view,
  );
  const usdwStart = usdw.points[0]?.v ?? 0;
  const usdwEnd = usdw.points[usdw.points.length - 1]?.v ?? (connected ? totalEquity : 0);
  const usdwChange = usdwEnd - usdwStart;
  // Perps' skeleton behaviour: shimmer until sign-in, the wallet reads and the
  // chart history are in (then images and fonts), and fade the content in once.
  const { phase, revealed } = usePageReadyGate(
    privyStatus !== "loading" && !desk.loading,
  );
  // Figma shows the move over the chart's range as a percentage (+2.36%).
  const usdwChangePct = usdwStart > 0 ? (usdwChange / usdwStart) * 100 : 0;

  const stats = [
    ["shielded", "Shielded", `${money(connected ? shielded : 0)} USDG`, false],
    [
      "unshielded",
      "Unshielded",
      hl || one
        ? `${money(connected ? hlUsdc : 0)} USDC · ${money(connected ? (one ? walletSide : walletUsdw) : 0)} USDG`
        : `${money(connected ? wallet : 0)} USDG`,
      false,
    ],
    ["pnl", "PNL", `${connected && pnl < 0 ? "" : "+"}${money(connected ? pnl : 0)} USDG`, pnl >= 0],
    ["volume", "Volume", "—", false],
    ["drawdown", "Max drawdown", "—", false],
    ["equity", "Total equity", `${one ? "$" : ""}${money(connected ? totalEquity : 0)}${one ? "" : " USDG"}`, false],
    ["perps", "Perps account equity", `${money(connected ? perpsEquity : 0)} USDG`, false],
  ] as const;

  return (
    <div className={`portfolio-page is-${pane}`}>
      <div className="portfolio-glow" aria-hidden="true" />
      <PageBackdrop streak="portfolio" />
      {privyStatus === "ready" ? <PrivyAddressSync onAddress={desk.onPrivyAddress} /> : null}
      <TradeHeader onFaucetClaimed={() => void desk.refetchUsdw?.()} />

      <main className="portfolio-main">
        <header className="portfolio-head">
          <div className="portfolio-title">
            <div className="portfolio-title-row">
              <h1>Portfolio</h1>
              <WalletKind />
            </div>
          </div>
          <div className="portfolio-actions">
            {/* On Hyperliquid these open the real Deposit / Withdraw / Swap
                window; the private venue keeps its USDG cash window. */}
            {/* Swap is left out on purpose: money moves between sides by itself. */}
            {(["deposit", "withdraw"] as const).map((mode) => (
              <button key={mode} type="button" onClick={() => (hl ? openHlFunds(mode) : setCash(mode))}>
                <span>{mode === "deposit" ? "Receive" : "Send"}</span>
              </button>
            ))}
            <SettingsMenu className="portfolio-gear" />
          </div>
        </header>

        {desk.status.kind === "work" || desk.status.kind === "err" || desk.status.kind === "ok" ? (
          <p className={`portfolio-status is-${desk.status.kind}`}>{desk.status.text}</p>
        ) : null}

        {desk.money.note ? (
          <p className="portfolio-status is-work" role="status">
            {desk.money.note}
          </p>
        ) : null}

        {canSendEmbedded ? (
          <div className="portfolio-embedded">
            <div>
              <p>Embedded account</p>
              <strong>
                {walletBals.embedded
                  ? `${money(walletBals.embedded.usdg)} USDG · ${walletBals.embedded.eth.toFixed(6)} ETH`
                  : "…"}
                {desk.shieldedBal > 0n ? ` · Shielded ${desk.shieldedDisplay} USDG` : ""}
              </strong>
            </div>
            <div className="portfolio-embedded-actions">
              <button type="button" onClick={() => openEmbeddedSend()}>
                Send to wallet
              </button>
              {desk.shieldedBal > 0n ? (
                <button
                  type="button"
                  className="is-ghost"
                  disabled={desk.busy || !connected}
                  onClick={() => void desk.onWithdraw()}
                >
                  Unshield
                </button>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="portfolio-mobile-switch" role="tablist" aria-label="Portfolio">
          <button
            type="button"
            className={pane === "worth" ? "is-active" : ""}
            onClick={() => setPane("worth")}
          >
            <span>Total worth</span>
          </button>
          <button
            type="button"
            className={pane === "positions" ? "is-active" : ""}
            onClick={() => setPane("positions")}
          >
            <span>Positions</span>
          </button>
        </div>

        <section className={`portfolio-overview ${skelHost(phase)}`} aria-busy={!revealed}>
          <SkeletonCover phase={phase}>
            <PortfolioOverviewSkeleton />
          </SkeletonCover>
          <CardGlow layers={PORTFOLIO_GLOW} className="-z-10" />
          <div className="portfolio-overview-copy">
            <div className="portfolio-tabs" role="tablist" aria-label="Balance view">
              {WORTH_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  className={view === tab.id ? "is-active" : ""}
                  onClick={() => setView(tab.id)}
                >
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>
            <p className="portfolio-kicker">Total portfolio</p>
            <div className="portfolio-total">
              <strong>
                <BlurMorph morphKey={view} variant="stage">${money(connected ? headline : 0)}</BlurMorph>
              </strong>
              <span className={usdwChange >= 0 ? "is-up" : "is-down"}>
                <BlurMorph morphKey={view} variant="stage">
                  {usdwChange >= 0 ? "+" : "-"}
                  {Math.abs(usdwChangePct).toFixed(2)}%
                </BlurMorph>
              </span>
            </div>
            {showWalletSwitch ? (
              <div className="portfolio-tabs portfolio-wallet-switch" role="tablist" aria-label="Wallet">
                <button
                  type="button"
                  className={hold === "embedded" ? "is-active" : ""}
                  aria-selected={hold === "embedded"}
                  onClick={() => setHold("embedded")}
                >
                  <span>Embedded</span>
                </button>
                <button
                  type="button"
                  className={hold === "external" ? "is-active" : ""}
                  aria-selected={hold === "external"}
                  onClick={() => setHold("external")}
                >
                  <span>External</span>
                </button>
              </div>
            ) : null}
            <div className="portfolio-chips">
              {/* The Winx currencies per tab: All shows USDG (Private, Robinhood
                  Chain), USDC (Hyperliquid account) and ETH (gas); Shielded
                  shows only USDG; Unshielded only USDC. */}
              {[
                view !== "unshielded" ? (
                  <span key="usdg">
                    {/* The icon morphs with its value, so the whole chip blurs across. */}
                    <BlurMorph morphKey={view} variant="stage">
                      <img src="/assets/usdg.png" alt="USDG" width={16} height={16} />
                      {!connected
                        ? money(0, 2)
                        : one
                          ? money((view === "shielded" ? 0 : walletSide) + shielded, 2)
                          : hl
                          ? !desk.address
                            ? money(0, 2)
                            : walletUsdwRaw == null
                            ? "…"
                            : money(view === "shielded" ? 0 : walletUsdw, 2)
                          : money(chipUsdw, 2)}
                    </BlurMorph>
                  </span>
                ) : null,
                view !== "shielded" ? (
                  <span key="usdc">
                    <BlurMorph morphKey={view} variant="stage">
                      <img src="/assets/usdc.svg" alt="USDC" width={16} height={16} />
                      {money(connected ? hlUsdc : 0, 2)}
                    </BlurMorph>
                  </span>
                ) : null,
                view === "all" ? (
                  <span key="eth">
                    <BlurMorph morphKey={view} variant="stage">
                      <img src="/assets/eth.svg" alt="" width={16} height={16} />
                      {ethText}
                      {/* The ETH amount's dollar value, so nobody has to work it out. */}
                      {ethText !== "—" && ethPrice != null && ethPrice > 0 ? (
                        <span className="opacity-50">{` / $${money(ethUsd)}`}</span>
                      ) : null}
                    </BlurMorph>
                  </span>
                ) : null,
              ]
                .filter(Boolean)
                .flatMap((chip, i) => (i === 0 ? [chip] : [<i key={`sep-${i}`} />, chip]))}
            </div>
          </div>
          <div className="portfolio-overview-chart">
            <div className="portfolio-ranges" role="group" aria-label="Range">
              {RANGES.map((item) => (
                <button
                  key={item}
                  type="button"
                  aria-pressed={range === item}
                  className={range === item ? "is-active" : ""}
                  onClick={() => setRange(item)}
                >
                  <span>{item}</span>
                </button>
              ))}
            </div>
            <PortfolioChart
              points={usdw.points}
              start={usdw.start}
              end={usdw.end}
              sample={usdw.sample}
              breakdown={usdw.breakdown}
            />
          </div>
          <div className="portfolio-stats">
            {/* The Shielded and Unshielded rows are the split shown under All;
                on those tabs the headline already is that balance. */}
            {/* Switching All / Shielded / Unshielded morphs the list as the Markets
                tabs do: the old rows blur out, the new ones blur in, the height eases. */}
            <MorphStage id={view} animate={phase === "done"}>
            {stats
              .filter(([key]) => view === "all" || (key !== "shielded" && key !== "unshielded"))
              .map(([key, label, value, up]) => (
              <div key={key} className={`portfolio-stat is-${key}`}>
                <span className={key === "volume" ? "is-dotted" : undefined}>{label}</span>
                <span className="portfolio-stat-end">
                  <b className={key === "pnl" ? (up ? "is-up" : "is-down") : undefined}>
                    {value}
                  </b>
                  {key === "shielded" && desk.shieldedBal > 0n ? (
                    <button
                      type="button"
                      className="portfolio-unshield"
                      disabled={desk.busy || !connected}
                      onClick={() => void desk.onWithdraw()}
                    >
                      Unshield
                    </button>
                  ) : null}
                </span>
              </div>
            ))}
            </MorphStage>
          </div>
        </section>

        <section className={`portfolio-account ${skelHost(phase)}`} aria-busy={!revealed}>
          <SkeletonCover phase={phase}>
            <PositionsSkeleton />
          </SkeletonCover>
          {/* Phones: Figma "Positions" pane, the same cards as the Perps screen. */}
          <div className="portfolio-mobile-positions lg:hidden">
            <PositionsPanel desk={desk} variant="portfolio" />
          </div>

          <div className="max-lg:hidden">
            <div className="portfolio-account-bar">
              <div className="portfolio-tabs" role="tablist" aria-label="Account">
                {/* Public trades are not shielded, so Public mode has no Notes tab. */}
                {ACCOUNT_TABS.filter((tab) => !(hl && tab.id === "tools")).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    className={accountTab === tab.id ? "is-active" : ""}
                    onClick={() => setAccountTab(tab.id)}
                  >
                    <span>{tab.label}</span>
                  </button>
                ))}
              </div>
              {/* Figma Filter trigger (50%). Filtering isn't built yet. */}
              <button
                type="button"
                className="portfolio-filter"
                disabled
                title="Filters are coming soon"
              >
                <span>Filter</span>
                <img src="/icons/funnel-20.svg" alt="" width={20} height={20} />
              </button>
            </div>

            {accountTab === "positions" ? (
              <PositionsTable
                rows={rows}
                busy={desk.busy}
                canClose={connected}
                onClose={(position) => void desk.onClosePosition(position)}
                onSellAll={() => setSellAll(true)}
                isPublic={hl}
              />
            ) : null}

            {accountTab === "balances" ? (
              <div className="portfolio-table-wrap">
                <div className="portfolio-row is-head">
                  <span>Asset</span>
                  <span>Wallet</span>
                  <span>Shielded</span>
                  <span />
                </div>
                <div className="portfolio-row">
                  <span>USDG</span>
                  <span>{desk.usdwDisplay}</span>
                  <span>{desk.shieldedDisplay}</span>
                  <span className="portfolio-row-action">
                    {desk.shieldedBal > 0n ? (
                      <button
                        type="button"
                        className="portfolio-unshield"
                        disabled={desk.busy || !connected}
                        onClick={() => void desk.onWithdraw()}
                      >
                        Unshield
                      </button>
                    ) : null}
                  </span>
                </div>
                <div className="portfolio-row">
                  <span>ETH</span>
                  <span>{desk.ethDisplay}</span>
                  <span>—</span>
                  <span />
                </div>
              </div>
            ) : null}

            {accountTab !== "positions" && accountTab !== "balances" ? (
              <p className="portfolio-empty">Nothing here yet.</p>
            ) : null}
          </div>
        </section>
      </main>

      <TradeFooter />


      {cash ? (
        <PortfolioCashModal
          mode={cash}
          address={desk.address}
          unshielded={connected ? wallet : 0}
          onClose={() => setCash(null)}
          onDone={() => {
            void desk.refetchUsdw?.();
          }}
        />
      ) : null}

      {sellAll ? (
        <CloseAllPopup
          items={rows.map((row) => ({
            id: row.position.commitment,
            asset: `${marketLabel(row.position.marketId)} ${row.position.isLong ? "Long" : "Short"}`,
            pnl: row.pnl,
            pct: row.pct,
          }))}
          busy={closingAll}
          onCancel={() => setSellAll(false)}
          onConfirm={(ids) => {
            void (async () => {
              setClosingAll(true);
              try {
                // Closes go one after another; each proves and settles on its own.
                // A batch closes quietly (one summary, no popup per trade) and
                // stops at the first failure.
                const picked = rows.filter((row) => ids.includes(row.position.commitment));
                const batch = picked.length > 1;
                for (const row of picked) {
                  const ok = await desk.onClosePosition(row.position, batch ? { quiet: true } : undefined);
                  if (ok === false) break;
                }
              } finally {
                setClosingAll(false);
                setSellAll(false);
              }
            })();
          }}
        />
      ) : null}

      {desk.success ? (
        <TradeSuccessModal
          result={desk.success}
          onClose={desk.dismissSuccess}
          onPrimary={() => {
            if (desk.success?.kind === "unshield") setAccountTab("balances");
            else desk.setBottomTab("positions");
          }}
        />
      ) : null}
    </div>
  );
}

function useSplitBalances(embedded?: `0x${string}`, external?: `0x${string}`) {
  const publicClient = usePublicClient({ chainId: robinhoodTestnet.id });
  const [balances, setBalances] = useState<{
    embedded?: { usdg: number; eth: number };
    external?: { usdg: number; eth: number };
  }>({});

  useEffect(() => {
    const targets = [
      embedded ? (["embedded", embedded] as const) : null,
      external ? (["external", external] as const) : null,
    ].filter((row): row is readonly ["embedded" | "external", `0x${string}`] => row != null);
    if (!publicClient || targets.length === 0) return;
    let cancelled = false;
    const load = async () => {
      const next: typeof balances = {};
      await Promise.all(
        targets.map(async ([kind, holder]) => {
          const [usdg, eth] = await Promise.all([
            publicClient
              .readContract({
                address: addresses.usdw,
                abi: erc20Abi,
                functionName: "balanceOf",
                args: [holder],
              })
              .catch(() => 0n),
            publicClient.getBalance({ address: holder }).catch(() => 0n),
          ]);
          next[kind] = { usdg: Number(formatUnits(usdg, 6)), eth: Number(formatEther(eth)) };
        }),
      );
      if (!cancelled) setBalances(next);
    };
    void load();
    const id = window.setInterval(() => void load(), 8_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [publicClient, embedded, external]);

  return balances;
}

function WalletKind() {
  const { user, authenticated } = usePrivy();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!authenticated) return null;
  const external = externalWalletAddress(user);
  const embedded = embeddedWalletAddress(user);
  const direct = isDirectWallet(external);
  const trading = direct ? external : embedded;
  const tradingLabel = trading ? getAddress(trading) : "";
  const linked = !direct && external ? getAddress(external) : "";

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(value);
      window.setTimeout(() => setCopied((current) => (current === value ? null : current)), 1200);
    } catch {
      // Clipboard can be blocked. The address stays visible in the menu.
    }
  }

  return (
    <div className="portfolio-wallet" ref={rootRef}>
      <button
        type="button"
        className="portfolio-wallet-trigger"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Wallet addresses"
        onClick={() => setOpen((value) => !value)}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
          <rect x="2.5" y="6" width="19" height="13" rx="2" stroke="currentColor" strokeWidth="1.6" />
          <path d="M2.5 10h19" stroke="currentColor" strokeWidth="1.6" />
          <circle cx="16.5" cy="14.5" r="1.15" fill="currentColor" />
        </svg>
      </button>
      {open ? (
        <div className="portfolio-wallet-menu" role="dialog" aria-label="Wallet addresses">
          <button
            type="button"
            className="portfolio-wallet-row"
            disabled={!tradingLabel}
            onClick={() => tradingLabel && void copy(tradingLabel)}
          >
            <span>{direct ? "Direct wallet" : "Embedded wallet"}</span>
            <b>{tradingLabel || "Creating your trading wallet"}</b>
            {tradingLabel ? <em>{copied === tradingLabel ? "Copied" : "Copy"}</em> : null}
          </button>
          {linked ? (
            <button type="button" className="portfolio-wallet-row" onClick={() => void copy(linked)}>
              <span>Linked external</span>
              <b>{linked}</b>
              <em>{copied === linked ? "Copied" : "Copy"}</em>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function PositionsTable({
  rows,
  busy,
  canClose,
  onClose,
  onSellAll,
  isPublic = false,
}: {
  rows: {
    position: LocalPosition;
    entry: number;
    mark: number;
    margin: number;
    qty: number;
    pnl: number;
    pct: number;
  }[];
  busy: boolean;
  canClose: boolean;
  onClose: (position: LocalPosition) => void;
  /** Opens Figma's Close all popup. */
  onSellAll: () => void;
  /** Public (Hyperliquid) positions: not called private. */
  isPublic?: boolean;
}) {
  return (
    <div className="portfolio-table-wrap">
      <div className="portfolio-row is-head is-positions">
        <span>Asset</span>
        <span>Quantity</span>
        <span>Cost basis</span>
        <span>Entry price</span>
        <span>
          Mark price
          <img src="/icons/caret-up-down-18.svg" alt="" aria-hidden width={18.72} height={18.72} />
        </span>
        <span>Unrealized P&L</span>
        <span className="portfolio-row-action">
          <button
            type="button"
            className="portfolio-sell"
            disabled={busy || !canClose || rows.length === 0}
            onClick={onSellAll}
          >
            Close all
          </button>
        </span>
      </div>
      {rows.length === 0 ? (
        <p className="portfolio-empty">{isPublic ? "No positions yet." : "No private positions yet."}</p>
      ) : (
        rows.map((row) => {
          const up = row.pnl >= 0;
          return (
            <div className="portfolio-row is-positions" key={row.position.commitment}>
              <span>
                {marketLabel(row.position.marketId)}{" "}
                <span className={row.position.isLong ? "is-up" : "is-down"}>
                  {row.position.isLong ? "Long" : "Short"} {row.position.leverage}x
                </span>
              </span>
              <span>{row.qty.toLocaleString("en-US", { maximumFractionDigits: 4 })}</span>
              <span>${money(row.margin, 0)}</span>
              <span>${row.entry.toLocaleString("en-US", { maximumFractionDigits: 2 })}</span>
              <span>${row.mark.toLocaleString("en-US", { maximumFractionDigits: 2 })}</span>
              <span className={up ? "is-up" : "is-down"}>
                {up ? "" : "-"}${Math.abs(row.pnl).toLocaleString("en-US", { maximumFractionDigits: 0 })} (
                {Math.abs(row.pct).toFixed(1)}%)
              </span>
              {/* Figma row actions: the glass Close button and a More button. */}
              <span className="portfolio-row-action">
                <button
                  type="button"
                  className="portfolio-sell is-glass"
                  disabled={busy || !canClose}
                  onClick={() => onClose(row.position)}
                >
                  Close
                </button>
                <button
                  type="button"
                  className="portfolio-more"
                  disabled
                  title="More actions are coming soon"
                  aria-label="More actions"
                >
                  <img src="/icons/dots-three-vertical-16.svg" alt="" width={16} height={16} />
                </button>
              </span>
            </div>
          );
        })
      )}
    </div>
  );
}

