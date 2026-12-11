import { useEffect, useMemo, useState } from "react";
import { CardGlow } from "../CardGlow";
import { MorphStage } from "../MorphStage";
import { MarketsCardSkeleton, MarketsTabsSkeleton } from "../PageSkeletons";
import { SkeletonCover, skelHost } from "../trade/TradeSkeletons";
import { usePageReadyGate } from "../../lib/page-ready";
import { PageBackdrop } from "../PageBackdrop";
import { TabFrame } from "../TabFrame";
import { MARKETS_GLOW } from "./markets-glow";
import { TradeFooter } from "../trade/TradeFooter";
import { TradeHeader } from "../trade/TradeHeader";
import { useCmcQuotes } from "../../hooks/useCmcQuote";
import { useListedMarkets } from "../../hooks/useListedMarkets";
import { useMarketsBoard } from "../../hooks/useMarketsBoard";
import { useNow } from "../../hooks/use-poll";
import { demoActive, readDemoState } from "../../lib/demo-account";
import { loadStore, type LocalPosition } from "../../lib/privacy/notes";
import { MARKET_RANGES, type RangeId } from "../../lib/markets-board";
import { MarketsHeatmap } from "./MarketsHeatmap";
import { MarketsTable } from "./MarketsTable";

type Tab = "overview" | "heatmap" | "watchlist";
const WATCH_KEY = "winx.watchlist.v1";

function readWatch(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(WATCH_KEY);
    const list = raw ? (JSON.parse(raw) as string[]) : [];
    return new Set(Array.isArray(list) ? list : []);
  } catch {
    return new Set();
  }
}

export function MarketsPage() {
  const listed = useListedMarkets();
  const [tab, setTab] = useState<Tab>("overview");
  const [range, setRange] = useState<RangeId>("1d");
  const [query, setQuery] = useState("");
  const [watched, setWatched] = useState<Set<string>>(() => readWatch());
  const [positions, setPositions] = useState<LocalPosition[]>([]);
  const quotes = useMarketsBoard(listed, range);
  // Perps' skeleton behaviour: shimmer until the list, every market's quote,
  // images and fonts are in, then fade the content in once.
  const { phase, revealed } = usePageReadyGate(
    listed != null && listed.every((m) => quotes[m.key]?.stats != null),
  );
  const cmc = useCmcQuotes((listed ?? []).map((market) => market.cmcId));
  const now = useNow();

  useEffect(() => {
    const read = () => setPositions(demoActive() ? readDemoState().positions : loadStore().positions);
    read();
    const id = window.setInterval(read, 3_000);
    window.addEventListener("storage", read);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("storage", read);
    };
  }, []);

  const toggleWatch = (key: string) => {
    setWatched((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      window.localStorage.setItem(WATCH_KEY, JSON.stringify([...next]));
      return next;
    });
  };

  const moves = useMemo(() => {
    const out: Record<string, number | null> = {};
    for (const market of listed ?? []) {
      if (range === "1d") {
        out[market.key] = cmc[market.cmcId]?.changePct ?? quotes[market.key]?.dayMove?.changePct ?? null;
        continue;
      }
      const quote = quotes[market.key];
      const closes = quote?.closes ?? [];
      if (closes.length < 2 || closes[0] === 0) {
        out[market.key] = null;
        continue;
      }
      const first = closes[0]!;
      const last = closes[closes.length - 1]!;
      out[market.key] = ((last - first) / first) * 100;
    }
    return out;
  }, [listed, quotes, range, cmc]);

  // Figma timeframe selector: sits at the right of the card's top row.
  const ranges = (
    <div className="markets-ranges" role="group" aria-label="Range">
      {MARKET_RANGES.map((item) => (
        <button
          key={item.id}
          type="button"
          aria-pressed={range === item.id}
          className={range === item.id ? "is-active" : ""}
          onClick={() => setRange(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );

  return (
    <div className="markets-page">
      <PageBackdrop streak="markets" />
      <TradeHeader />
      {/* Figma "Markets": a 1368px column, the 40px title, then 50px down the
          tabs, and 17px under them the card. */}
      <main className="markets-main">
        <h1 className="markets-title">Markets</h1>

        {/* One frame slides between the tabs instead of each drawing its own. */}
        <div
          className={`markets-tabs has-frame ${skelHost(phase)}`}
          role="tablist"
          aria-label="Market views"
          aria-busy={!revealed}
        >
          <SkeletonCover phase={phase}>
            <MarketsTabsSkeleton />
          </SkeletonCover>
          <TabFrame active={tab} />
          {(
            [
              ["overview", "Overview"],
              ["heatmap", "Heatmap"],
              ["watchlist", "Watchlist"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`markets-tab ${tab === id ? "is-active" : ""}`}
              onClick={() => setTab(id)}
            >
              <span>{label}</span>
            </button>
          ))}
        </div>

        {/* Switching tabs blur-morphs the card's contents and eases its size. */}
        <div className={`markets-stage-host ${skelHost(phase)}`} aria-busy={!revealed}>
          <SkeletonCover phase={phase}>
            <MarketsCardSkeleton />
          </SkeletonCover>
        <MorphStage
          className="markets-stage"
          animate={phase === "done"}
          id={listed == null ? "loading" : tab}
        >
          {listed == null ? (
            <section className="markets-panel markets-loading">Loading listed markets…</section>
          ) : tab === "heatmap" ? (
            <MarketsHeatmap
              listed={listed}
              quotes={quotes}
              moves={moves}
              ranges={ranges}
              caps={Object.fromEntries(listed.map((m) => [m.key, cmc[m.cmcId]?.marketCap]))}
            />
          ) : (
            <section className="markets-panel">
              <CardGlow layers={MARKETS_GLOW} className="-z-10" />
              <div className="markets-toolbar">
                <label className="markets-search">
                  <span className="sr-only">Search markets</span>
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search"
                  />
                  <img
                    src="/icons/magnifying-glass-16.svg"
                    alt=""
                    width={16}
                    height={16}
                    className="markets-search-icon"
                  />
                </label>
                {ranges}
              </div>
              <MarketsTable
                listed={listed}
                quotes={quotes}
                range={range}
                query={query}
                watchOnly={tab === "watchlist"}
                watched={watched}
                onToggleWatch={toggleWatch}
                positions={positions}
                now={now}
              />
            </section>
          )}
        </MorphStage>
        </div>
      </main>
      <TradeFooter />
    </div>
  );
}

