import type { MarketKey } from "../hooks/useTradeDesk";
import { markets } from "./config";

export type RangeId = "1d" | "2d" | "7d" | "2w" | "1m";

export const MARKET_RANGES: {
  id: RangeId;
  label: string;
  interval: string;
  limit: number;
  changeLabel: string;
}[] = [
  { id: "1d", label: "1D", interval: "PT1H", limit: 24, changeLabel: "24H CHANGE" },
  { id: "2d", label: "2D", interval: "PT1H", limit: 48, changeLabel: "2D CHANGE" },
  { id: "7d", label: "7D", interval: "PT4H", limit: 42, changeLabel: "7D CHANGE" },
  { id: "2w", label: "2W", interval: "P1D", limit: 14, changeLabel: "2W CHANGE" },
  { id: "1m", label: "1M", interval: "P1D", limit: 30, changeLabel: "1M CHANGE" },
];

export type ListedMarket = {
  key: MarketKey;
  id: number;
  label: string;
  symbol: string;
  icon: string;
  extendedMarket: string;
  priceDecimals: number;
  maxLeverage: number;
  cmcId: number;
  tradable: boolean;
  category: "crypto" | "equities";
  rh: string;
};

const CATALOG: ListedMarket[] = (Object.keys(markets) as MarketKey[]).map((key) => {
  const market = markets[key];
  return {
    key,
    id: market.id,
    label: market.label,
    symbol: market.pair.split("-")[0] ?? key.toUpperCase(),
    icon: market.icon,
    extendedMarket: market.extendedMarket,
    priceDecimals: market.priceDecimals,
    maxLeverage: market.maxLeverage,
    cmcId: market.cmcId,
    tradable: market.tradable,
    category: market.category,
    rh: market.rh,
  };
});

export function marketCatalog(): ListedMarket[] {
  return CATALOG;
}

export function rangeSpec(id: RangeId) {
  return MARKET_RANGES.find((range) => range.id === id) ?? MARKET_RANGES[0];
}

/** Squarified treemap. Coordinates are percentages of the parent box. */
export function treemap(
  weights: number[],
  /** The map's width / height, so tiles come out near-square on screen. */
  aspect = 1,
  /** Smallest share of the map a tile gets, so tiny weights still show. */
  minShare = 0,
): { x: number; y: number; w: number; h: number }[] {
  const count = weights.length;
  if (count === 0) return [];
  const positive = weights.map((weight) => (Number.isFinite(weight) && weight > 0 ? weight : 0));
  const sum = positive.reduce((total, weight) => total + weight, 0);
  const shares = sum > 0 ? positive.map((weight) => weight / sum) : weights.map(() => 1 / count);
  const floored = shares.map((share) => Math.max(share, minShare));
  const floorSum = floored.reduce((total, share) => total + share, 0);
  // Lay out in a box with the map's proportions, then hand back percentages.
  const W = 100 * Math.max(0.1, aspect);
  const H = 100;
  const items = floored
    .map((share, index) => ({ index, area: (share / floorSum) * W * H }))
    .sort((x, y) => y.area - x.area);
  const placed: { index: number; x: number; y: number; w: number; h: number }[] = [];
  squarify(items, { x: 0, y: 0, w: W, h: H }, placed);
  return weights.map((_, index) => {
    const tile = placed.find((item) => item.index === index);
    return tile
      ? { x: (tile.x / W) * 100, y: tile.y, w: (tile.w / W) * 100, h: tile.h }
      : { x: 0, y: 0, w: 0, h: 0 };
  });
}

/**
 * Squarified treemap (Bruls, Huizing & van Wijk), as TradingView's heatmap
 * lays out: biggest first, each row along the box's shorter side, grown while
 * that keeps its tiles closer to square, then the rest fills what's left.
 */
function squarify(
  items: { index: number; area: number }[],
  box: { x: number; y: number; w: number; h: number },
  out: { index: number; x: number; y: number; w: number; h: number }[],
) {
  let rest = items;
  let free = { ...box };
  while (rest.length > 0 && free.w > 0 && free.h > 0) {
    const side = Math.min(free.w, free.h);
    const worst = (row: { area: number }[]) => {
      const total = row.reduce((t, item) => t + item.area, 0);
      const max = Math.max(...row.map((item) => item.area));
      const min = Math.min(...row.map((item) => item.area));
      return Math.max((side * side * max) / (total * total), (total * total) / (side * side * min));
    };
    let row = [rest[0]!];
    let i = 1;
    while (i < rest.length && worst([...row, rest[i]!]) <= worst(row)) {
      row = [...row, rest[i]!];
      i += 1;
    }
    rest = rest.slice(i);
    const total = row.reduce((t, item) => t + item.area, 0);
    if (rest.length === 0) {
      // Last row: fill the box exactly so rounding leaves no gap.
      layRow(row, total, free, free.w >= free.h, out);
      break;
    }
    const thick = total / side;
    if (free.w >= free.h) {
      // A column on the left.
      layRow(row, total, { x: free.x, y: free.y, w: thick, h: free.h }, true, out);
      free = { x: free.x + thick, y: free.y, w: free.w - thick, h: free.h };
    } else {
      // A row along the top.
      layRow(row, total, { x: free.x, y: free.y, w: free.w, h: thick }, false, out);
      free = { x: free.x, y: free.y + thick, w: free.w, h: free.h - thick };
    }
  }
}

function layRow(
  row: { index: number; area: number }[],
  total: number,
  box: { x: number; y: number; w: number; h: number },
  column: boolean,
  out: { index: number; x: number; y: number; w: number; h: number }[],
) {
  let cursor = 0;
  for (const item of row) {
    const share = total > 0 ? item.area / total : 1 / row.length;
    if (column) {
      const h = box.h * share;
      out.push({ index: item.index, x: box.x, y: box.y + cursor, w: box.w, h });
      cursor += h;
    } else {
      const w = box.w * share;
      out.push({ index: item.index, x: box.x + cursor, y: box.y, w, h: box.h });
      cursor += w;
    }
  }
}

export function heatStyle(pct: number | null): { background: string; ink: string } {
  if (pct == null || !Number.isFinite(pct) || Math.abs(pct) < 0.08) {
    return {
      background:
        "radial-gradient(120% 80% at 12% 0%, rgba(255,255,255,0.05), transparent 46%), #2a2c31",
      ink: "rgba(255,255,255,0.72)",
    };
  }
  const t = Math.max(-1, Math.min(1, pct / 13));
  if (t > 0) {
    const r = Math.round(12 + t * 20);
    const g = Math.round(52 + t * 130);
    const b = Math.round(58 + t * 40);
    return {
      background: `radial-gradient(130% 90% at 16% 0%, rgba(255,255,255,0.10), transparent 48%), rgb(${r},${g},${b})`,
      ink: t > 0.35 ? "#d8ffe8" : "#7dffa8",
    };
  }
  const mag = -t;
  const r = Math.round(58 + mag * 150);
  const g = Math.round(28 - mag * 8);
  const b = Math.round(42 + mag * 18);
  return {
    background: `radial-gradient(130% 90% at 16% 0%, rgba(255,255,255,0.06), transparent 46%), rgb(${r},${g},${b})`,
    ink: mag > 0.35 ? "#ffd0d8" : "#ff8fa3",
  };
}
