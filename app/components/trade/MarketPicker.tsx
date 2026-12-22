import { useEffect, useId, useMemo, useRef, useState } from "react";
import { markets } from "../../lib/config";
import { useListedLeverage } from "../../lib/usdg-cap";
import { formatUsd } from "../../lib/format";
import type { MarketKey } from "../../hooks/useTradeDesk";
import { useCmcQuote } from "../../hooks/useCmcQuote";
import { useRhQuote } from "../../hooks/useRhQuote";
import { useLiveMark } from "../../hooks/use-live-mark";
import { useMarketStats } from "../../hooks/use-market-stats";
import { MarketIcon } from "./MarketIcon";

type Props = {
  marketKey: MarketKey;
  onSelect: (key: MarketKey) => void;
  /** Phones show the chosen leverage under the pair, inside the trigger. */
  leverage?: number;
};

const WATCH_KEY = "winx.watchlist.v1";

const TABS = [
  { id: "watch", label: "Watchlist" },
  { id: "all", label: "All" },
  { id: "new", label: "New" },
  { id: "crypto", label: "Crypto" },
  { id: "xstocks", label: "xStocks" },
  { id: "equities", label: "Equities" },
  { id: "commodities", label: "Commodities" },
  { id: "indices", label: "Indices" },
] as const;

type TabId = (typeof TABS)[number]["id"];
type SortKey = "market" | "price" | "change" | "volume";

const SEARCH_ALIASES: Partial<Record<MarketKey, string>> = {
  ant: "anthropic",
  spcx: "spacex",
  nvda: "nvidia",
  tsla: "tesla",
  googl: "google alphabet",
  aapl: "apple",
  coin: "coinbase",
  meta: "facebook",
};

const MARKET_KEYS = Object.keys(markets) as MarketKey[];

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

function formatChange(change: number, changePct: number) {
  const abs = Math.abs(change);
  const digits = abs >= 100 ? 2 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  const money = abs.toLocaleString("en-US", {
    minimumFractionDigits: digits > 2 ? 2 : 0,
    maximumFractionDigits: digits,
  });
  // Figma: no "+" on gains, a plain "-" on losses.
  return `${changePct >= 0 ? "" : "-"}$${money}/${Math.abs(changePct).toFixed(2)}%`;
}

function volumeLabel(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value) || value <= 0) return "—";
  const abs = Math.abs(value);
  const scaled =
    abs >= 1e9
      ? `${(abs / 1e9).toFixed(1)}B`
      : abs >= 1e6
        ? `${(abs / 1e6).toFixed(abs >= 10e6 ? 0 : 1)}M`
        : abs >= 1e3
          ? `${(abs / 1e3).toFixed(0)}K`
          : abs.toFixed(0);
  return `$${scaled}`;
}

export function MarketPicker({ marketKey, onSelect, leverage }: Props) {
  const market = markets[marketKey];
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const [tab, setTab] = useState<TabId>("all");
  const [sortKey, setSortKey] = useState<SortKey>("market");
  const [sortDir, setSortDir] = useState<1 | -1>(1);
  const [watched, setWatched] = useState<Set<string>>(() => readWatch());
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return MARKET_KEYS.filter((k) => {
      const m = markets[k];
      if (tab === "watch" && !watched.has(k)) return false;
      if (tab === "new" && k !== "ant") return false;
      if (tab === "commodities" || tab === "indices") return false;
      if ((tab === "equities" || tab === "xstocks") && markets[k].category !== "equities") return false;
      if (tab === "crypto" && markets[k].category !== "crypto") return false;
      if (!q) return true;
      return (
        m.pair.toLowerCase().includes(q) ||
        m.label.toLowerCase().includes(q) ||
        k.includes(q) ||
        (SEARCH_ALIASES[k]?.includes(q) ?? false)
      );
    });
  }, [query, tab, watched]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    const t = window.setTimeout(() => searchRef.current?.focus(), 60);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
      window.clearTimeout(t);
    };
  }, [open]);

  useEffect(() => {
    if (!open) setQuery("");
  }, [open]);

  const pick = (key: MarketKey) => {
    onSelect(key);
    setOpen(false);
  };

  const toggleWatch = (key: string) => {
    setWatched((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      window.localStorage.setItem(WATCH_KEY, JSON.stringify([...next]));
      return next;
    });
  };

  const sortBy = (key: SortKey) => {
    setSortKey((current) => {
      if (current === key) {
        setSortDir((dir) => (dir === 1 ? -1 : 1));
        return current;
      }
      setSortDir(key === "market" ? 1 : -1);
      return key;
    });
  };

  return (
    <div className={`market-picker ${open ? "is-open" : ""}`} ref={rootRef}>
      <button
        type="button"
        className="trade-pair-lockup"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((v) => !v)}
      >
        {/* Figma "Token dropdown": 24px logo, pair in Orbitron 16px, 20px
            caret, 10px apart. */}
        <MarketIcon symbol={market.pair.split("-")[0] ?? ""} icon={market.icon} size={24} className="trade-pair-icon" />
        <span className="trade-pair-text">
          <span className="trade-pair-title">{market.pair.replace("-", "/")}</span>
          {/* Phones: Figma puts the chosen leverage under the pair. */}
          {leverage != null ? <span className="trade-pair-lev lg:hidden">{leverage}x</span> : null}
        </span>
        <img
          src="/icons/caret-down-20.svg"
          alt=""
          aria-hidden
          width={20}
          height={20}
          className="trade-pair-caret"
        />
      </button>

      <div
        className="market-picker-panel"
        id={listId}
        role="listbox"
        aria-label="Select market"
        aria-hidden={!open}
      >
        {/* Figma "Market selector" at every size (the phone styles narrow it).
            Figma search: Idle reads SEARCH; focused it reads "Type a market
            name" with a brighter edge; with text, an X clears it. */}
        <div className="market-picker-search">
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder={searchFocused ? "Type a market name" : "Search"}
            aria-label="Search markets"
            autoComplete="off"
            spellCheck={false}
          />
          {query ? (
            <button
              type="button"
              className="market-picker-search-clear"
              aria-label="Clear search"
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
            >
              <img src="/icons/x-16.svg" alt="" width={16} height={16} />
            </button>
          ) : (
            <img src="/icons/magnifying-glass-16.svg" alt="" aria-hidden width={16} height={16} />
          )}
        </div>

        {/* Figma tabs: the account-panel tab style, with a 28px star tab first. */}
        <div className="market-picker-tabs" role="tablist">
          {TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              aria-label={item.label}
              className={`trade-tab ${item.id === "watch" ? "market-picker-fav" : ""} ${
                tab === item.id ? "is-active" : ""
              }`}
              onClick={() => setTab(item.id)}
            >
              {item.id === "watch" ? (
                <img src="/icons/star-16.svg" alt="" width={16} height={16} />
              ) : (
                <span>{item.label}</span>
              )}
            </button>
          ))}
        </div>

        <div className="market-picker-head">
          <SortButton label="Market" active={sortKey === "market"} dir={sortDir} onClick={() => sortBy("market")} />
          <SortButton label="Mark price" active={sortKey === "price"} dir={sortDir} onClick={() => sortBy("price")} />
          <SortButton label="24h change" active={sortKey === "change"} dir={sortDir} onClick={() => sortBy("change")} />
          <SortButton label="24h volume" active={sortKey === "volume"} dir={sortDir} onClick={() => sortBy("volume")} />
        </div>

        <PickerList
          keys={filtered}
          query={query}
          tab={tab}
          sortKey={sortKey}
          sortDir={sortDir}
          marketKey={marketKey}
          watched={watched}
          onPick={pick}
          onToggleWatch={toggleWatch}
        />
      </div>
    </div>
  );
}

function PickerList({
  keys,
  query,
  tab,
  sortKey,
  sortDir,
  marketKey,
  watched,
  onPick,
  onToggleWatch,
}: {
  keys: MarketKey[];
  query: string;
  tab: TabId;
  sortKey: SortKey;
  sortDir: 1 | -1;
  marketKey: MarketKey;
  watched: Set<string>;
  onPick: (key: MarketKey) => void;
  onToggleWatch: (key: string) => void;
}) {
  if (keys.length === 0) {
    return (
      <p className="market-picker-empty">
        {query
          ? `No markets match “${query}”`
          : tab === "watch"
            ? "No markets on your watchlist. Star one from All."
            : "No listed markets in this category."}
      </p>
    );
  }

  return (
    <div className="market-picker-list">
      {keys.map((key, i) => (
        <MarketRow
          key={key}
          marketKey={key}
          active={key === marketKey}
          watched={watched.has(key)}
          index={i}
          sortKey={sortKey}
          sortDir={sortDir}
          onPick={onPick}
          onToggleWatch={onToggleWatch}
        />
      ))}
    </div>
  );
}

function SortButton({
  label,
  active,
  dir,
  onClick,
}: {
  label: string;
  active: boolean;
  dir: 1 | -1;
  onClick: () => void;
}) {
  // Figma header cell: label at 50% and the caret-up-down icon (50% in the
  // file), 4px apart. Figma shows no active-sort styling, so the direction is
  // exposed to assistive tech only.
  return (
    <button
      type="button"
      className={active ? "is-active" : undefined}
      aria-label={
        active ? `${label}, sorted ${dir < 0 ? "descending" : "ascending"}` : `Sort by ${label}`
      }
      onClick={onClick}
    >
      <span>{label}</span>
      <img src="/icons/caret-up-down-18.svg" alt="" aria-hidden width={18.72} height={18.72} />
    </button>
  );
}

function MarketRow({
  marketKey,
  active,
  watched,
  index,
  sortKey,
  sortDir,
  onPick,
  onToggleWatch,
}: {
  marketKey: MarketKey;
  active: boolean;
  watched: boolean;
  index: number;
  sortKey: SortKey;
  sortDir: 1 | -1;
  onPick: (key: MarketKey) => void;
  onToggleWatch: (key: string) => void;
}) {
  const listedLeverage = useListedLeverage();
  const m = markets[marketKey];
  const { data: stats } = useMarketStats(m.extendedMarket, 5000);
  const live = useLiveMark(m.extendedMarket, true);
  const cmc = useCmcQuote(m.cmcId || undefined);
  const rh = useRhQuote(m.extendedMarket ? "" : m.rh);
  const price = live ?? stats?.markPrice ?? rh.price ?? cmc.price ?? undefined;
  const change = cmc.change ?? undefined;
  const changePct = cmc.changePct ?? undefined;
  const up = changePct == null ? undefined : changePct >= 0;
  const volume = stats?.dailyVolume ?? rh.volume ?? cmc.volume ?? undefined;
  const order = sortRank(sortKey, m.label, price, changePct, volume) * sortDir;

  return (
    <div
      className={`market-picker-row ${active ? "is-active" : ""}`}
      style={{ animationDelay: `${index * 45}ms`, order }}
      role="option"
      aria-selected={active}
      // The whole row picks the market, gaps and padding included. The cells
      // stay buttons for the keyboard; their clicks bubble up to here.
      onClick={() => onPick(marketKey)}
    >
      <div className="market-picker-market">
        {/* Figma: solid star when watched, outline star when not. */}
        <button
          type="button"
          className="market-picker-star"
          aria-label={watched ? `Remove ${m.label} from watchlist` : `Add ${m.label} to watchlist`}
          aria-pressed={watched}
          onClick={(event) => {
            // Starring doesn't also pick the market.
            event.stopPropagation();
            onToggleWatch(marketKey);
          }}
        >
          <img
            src={watched ? "/icons/star-filled-16.svg" : "/icons/star-16.svg"}
            alt=""
            width={16}
            height={16}
          />
        </button>
        <button type="button" className="market-picker-select">
          <MarketIcon symbol={m.pair.split("-")[0] ?? ""} icon={m.icon} size={19} />
          <span className="market-picker-pair">{m.label}</span>
          {listedLeverage(m.maxLeverage, m) > 0 ? (
            <span className="market-picker-lev">
              <span>{listedLeverage(m.maxLeverage, m)}x</span>
            </span>
          ) : null}
        </button>
      </div>
      <button type="button" className="market-picker-cell tabular-nums">
        {price == null ? "—" : formatUsd(price, m.priceDecimals === 0 ? 0 : m.priceDecimals)}
      </button>
      {/* Figma: "$1,842/1.93%" in green; losses in red with a minus sign. */}
      <button
        type="button"
        className={`market-picker-cell tabular-nums ${up === true ? "is-up" : up === false ? "is-down" : ""}`}
      >
        {change == null || changePct == null ? "—" : formatChange(change, changePct)}
      </button>
      <button type="button" className="market-picker-cell tabular-nums">
        {volumeLabel(volume)}
      </button>
    </div>
  );
}

function sortRank(
  key: SortKey,
  label: string,
  price: number | undefined,
  change: number | undefined,
  volume: number | undefined,
) {
  if (key === "market") {
    return [...label].reduce((sum, char, i) => sum + char.charCodeAt(0) / 100 ** i, 0);
  }
  if (key === "price") return price ?? -1;
  if (key === "change") return change ?? -1e6;
  return (volume ?? -1) / 1e6;
}
