import { useLayoutEffect, useRef, useState } from "react";
import { markets } from "../../lib/config";
import {
  formatCompactUsd,
  formatCountdown,
  formatPct,
  formatUsd,
} from "../../lib/format";
import type { MarketKey } from "../../hooks/useTradeDesk";
import { useTokenSupply } from "../../hooks/use-token-supply";
import { useCmcQuote } from "../../hooks/useCmcQuote";
import { useLiveMark } from "../../hooks/use-live-mark";
import { useMarketStats } from "../../hooks/use-market-stats";
import { useNow } from "../../hooks/use-poll";
import { useReportReady } from "../../lib/page-ready";
import { useRhQuote } from "../../hooks/useRhQuote";
import { MarketPicker } from "./MarketPicker";

type Props = {
  marketKey: MarketKey;
  onSelect: (key: MarketKey) => void;
  /** Unused once Extended stats load; kept for call-site compatibility. */
  markUsd: number | null;
  leverage?: number;
};

/** Figma shows MCAP and FDV in billions with two decimals, e.g. $1,202.92B. */
function formatBillionsUsd(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return `$${(value / 1e9).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}B`;
}

export function MarketTicker({ marketKey, onSelect, markUsd, leverage }: Props) {
  const market = markets[marketKey];
  const { data: stats, loading: statsLoading } = useMarketStats(market.extendedMarket, 3000);
  const live = useLiveMark(market.extendedMarket);
  const cmc = useCmcQuote(market.cmcId || undefined);
  const rh = useRhQuote(market.extendedMarket ? "" : market.rh);
  const now = useNow();

  // Figma's layout is one row: the pair and price on the left, the stats on
  // the right (up to 813px). When the stats don't fit beside the pair, MCAP
  // and FDV (tier 1) go first; if that isn't enough, the stats take their own
  // row under the pair rather than losing Oracle too. On
  // that row tiers drop again only if they still don't fit. Each stat's width is remembered from the last time it showed, so
  // hidden ones still count when checking whether they'd fit again.
  const tickerRef = useRef<HTMLDivElement>(null);
  const pairRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const statsRef = useRef<HTMLDivElement>(null);
  const widths = useRef(new Map<string, number>());
  const [layout, setLayout] = useState({ inline: true, dropped: 0 });
  const dropped = layout.dropped;
  useLayoutEffect(() => {
    const ticker = tickerRef.current;
    const pair = pairRef.current;
    const strip = stripRef.current;
    const row = statsRef.current;
    if (!ticker || !pair || !strip || !row) return;
    // Same answer as before: keep the old object, so nothing redraws.
    const apply = (inline: boolean, tier: number) =>
      setLayout((now) => (now.inline === inline && now.dropped === tier ? now : { inline, dropped: tier }));
    const check = () => {
      // Below lg the stats strip is hidden; nothing to fit.
      if (strip.offsetParent == null) return;
      const items = [...row.children] as HTMLElement[];
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
      for (const el of items) {
        if (el.offsetWidth > 0) widths.current.set(el.dataset.stat ?? "", el.offsetWidth);
      }
      const widthAt = (tier: number) => {
        const kept = items.filter((el) => Number(el.dataset.drop ?? 0) === 0 || Number(el.dataset.drop) > tier);
        const sum = kept.reduce((total, el) => total + (widths.current.get(el.dataset.stat ?? "") ?? 0), 0);
        return sum + gap * Math.max(0, kept.length - 1);
      };
      // The pair's own width, whether or not it's stretched in the stacked layout.
      const pairParts = [...pair.children] as HTMLElement[];
      const pairGap = parseFloat(getComputedStyle(pair).columnGap) || 0;
      const pairWidth =
        pairParts.reduce((total, el) => total + el.offsetWidth, 0) + pairGap * Math.max(0, pairParts.length - 1);
      const beside = Math.min(813, ticker.clientWidth - pairWidth - 18);
      // Beside the pair only MCAP and FDV may go. If Oracle
      // would have to go too, the stats take their own row instead, so a
      // wider window never shows fewer stats than a narrower one.
      for (let tier = 0; tier <= 1; tier += 1) {
        if (widthAt(tier) <= beside) {
          apply(true, tier);
          return;
        }
      }
      // MCAP and FDV stay out here too: all eight may not fit beside the pair,
      // so showing them only on the stacked row would mean a narrower window
      // showing more than a wider one.
      let tier = 1;
      while (tier < 2 && widthAt(tier) > ticker.clientWidth) tier += 1;
      apply(false, tier);
    };
    // The observer also reports once at the start, right after the browser's own
    // layout, when measuring is free. Measuring here would force an extra one.
    const observer = new ResizeObserver(check);
    observer.observe(ticker);
    for (const part of pair.children) observer.observe(part);
    for (const item of row.children) observer.observe(item);
    return () => observer.disconnect();
  }, []);
  const decimals = market.priceDecimals;

  const mark = live ?? stats?.markPrice ?? rh.price ?? cmc.price ?? markUsd;
  useReportReady("ticker", mark != null && (!market.extendedMarket || !statsLoading));
  // MCAP = circulating supply × the live mark shown beside it; FDV uses the
  // max supply instead (total supply when a coin has no cap). Supply: CoinGecko.
  const supply = useTokenSupply(marketKey);
  const mcap = supply != null && mark != null ? supply.circulating * mark : null;
  const fdv = supply != null && mark != null ? supply.fullyDiluted * mark : null;
  const oracle = stats?.indexPrice ?? markUsd ?? rh.price ?? cmc.price ?? null;
  const changePct = cmc.changePct ?? stats?.dailyChangePct ?? null;
  // The percentage sits beside the price, so this column gives it in dollars.
  const changeUsd =
    mark != null && changePct != null && changePct > -100 ? mark - mark / (1 + changePct / 100) : null;
  const changeUp = changePct == null ? undefined : changePct >= 0;
  const funding = stats?.fundingRate;
  const fundingUp = funding == null ? undefined : funding >= 0;
  const fundingCountdown =
    stats && now > 0
      ? formatCountdown(stats.nextFundingTs / 1000 - now).slice(3)
      : null;

  return (
    // Figma ticker row; see the layout note above for when it stacks.
    <div
      ref={tickerRef}
      className={`trade-ticker flex flex-col items-stretch gap-3 ${
        layout.inline ? "lg:flex-row lg:items-start lg:justify-between lg:gap-[18px]" : ""
      }`}
    >
      <div
        ref={pairRef}
        className="trade-ticker-pair flex min-w-0 items-center justify-between gap-3 lg:shrink-0 lg:justify-start lg:gap-[23px]"
      >
        <div className="trade-ticker-id flex min-w-0 flex-col items-start gap-[5px]">
          <MarketPicker
            marketKey={marketKey}
            onSelect={onSelect}
            leverage={market.maxLeverage > 0 ? leverage : undefined}
          />
        </div>
        <div className="trade-ticker-quote">
          <span className="trade-ticker-quote-px">
            {formatUsd(mark, decimals === 0 ? 1 : decimals)}
          </span>
          <span
            className={`trade-ticker-quote-chg ${
              changeUp === true ? "is-up" : changeUp === false ? "is-down" : ""
            }`}
          >
            {formatPct(changePct, 1, true)} (24h)
          </span>
        </div>
      </div>

      <div
        ref={stripRef}
        className={`trade-ticker-scroll no-scrollbar -mx-4 hidden min-w-0 overflow-x-auto px-4 sm:-mx-6 sm:px-6 lg:mx-0 lg:block lg:px-0 ${
          layout.inline ? "lg:max-w-[813px] lg:flex-1" : ""
        }`}
      >
        <div ref={statsRef} className="trade-ticker-stats flex w-max min-w-full items-center justify-between gap-[14px] uppercase">
          <TickerStat label="Mcap" value={formatBillionsUsd(mcap)} drop={1} hidden={dropped >= 1} />
          <TickerStat
            label="Mark"
            value={formatUsd(mark, decimals === 0 ? 2 : decimals)}
          />
          <TickerStat
            label="Oracle"
            value={formatUsd(oracle, decimals === 0 ? 3 : Math.max(decimals, 2))}
            drop={2}
            hidden={dropped >= 2}
          />
          <TickerStat label="FDV" value={formatBillionsUsd(fdv)} drop={1} hidden={dropped >= 1} />
          <TickerStat
            label="24h change"
            value={changeUsd == null ? "—" : `${changeUsd < 0 ? "-" : ""}${formatUsd(Math.abs(changeUsd), Math.max(decimals, 2))}`}
            tone={changeUp === true ? "up" : changeUp === false ? "down" : undefined}
          />
          <TickerStat
            label="24h volume"
            value={formatCompactUsd(stats?.dailyVolume ?? rh.volume ?? cmc.volume)}
          />
          <TickerStat
            label="Open interest"
            value={formatCompactUsd(stats?.openInterest)}
          />
          <TickerStat
            label="Funding/countdown"
            value={
              funding == null
                ? "—"
                : `${funding.toFixed(4)}%${fundingCountdown ? ` ${fundingCountdown}` : ""}`
            }
            tone={fundingUp === true ? "up" : fundingUp === false ? "down" : undefined}
          />
        </div>
      </div>
    </div>
  );
}

function TickerStat({
  label,
  value,
  tone,
  drop,
  hidden = false,
}: {
  label: string;
  value: string;
  tone?: "up" | "down";
  /** When the strip is too narrow: 1 goes first (MCAP, FDV), then 2 (Oracle). */
  drop?: 1 | 2;
  hidden?: boolean;
}) {
  return (
    <div
      className="trade-ticker-stat"
      data-stat={label}
      data-drop={drop}
      style={hidden ? { display: "none" } : undefined}
    >
      <span className="trade-ticker-label">{label}</span>
      <span
        className={`trade-ticker-value ${
          tone === "up" ? "is-up" : tone === "down" ? "is-down" : ""
        }`}
      >
        {value}
      </span>
    </div>
  );
}
