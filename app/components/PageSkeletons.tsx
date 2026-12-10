import { Bone } from "./trade/TradeSkeletons";

/**
 * Skeleton screens for Markets and Portfolio, in the Perps style
 * (TradeSkeletons.tsx): shimmering bones laid out like the real panel, shown
 * by SkeletonCover while the page's ready gate is loading.
 */

/** Overview / Heatmap / Watchlist. */
export function MarketsTabsSkeleton() {
  return (
    <div className="flex h-full items-center gap-0 lg:gap-0">
      {[0, 1, 2].map((i) => (
        <span key={i} className="flex h-full flex-1 items-center justify-center px-5 lg:w-[177.67px] lg:flex-none">
          <Bone className="h-2.5 w-16" />
        </span>
      ))}
    </div>
  );
}

/** The markets card: search and ranges, the column header, then market rows. */
export function MarketsCardSkeleton() {
  return (
    <div className="flex h-full w-full flex-col gap-5 overflow-hidden lg:gap-8 lg:bg-black/[0.22] lg:p-2.5 lg:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)]">
      <div className="flex items-center justify-between gap-4">
        <Bone className="h-8 w-full lg:w-[471px]" />
        <div className="hidden items-center gap-4 lg:flex">
          {Array.from({ length: 5 }, (_, i) => (
            <Bone key={i} className="h-3 w-6" />
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-4 lg:gap-3">
        <div className="flex items-center justify-between gap-6 pb-1 lg:px-2.5">
          <Bone className="h-2.5 w-14" />
          <div className="hidden flex-1 items-center justify-end gap-10 lg:flex">
            {Array.from({ length: 8 }, (_, i) => (
              <Bone key={i} className="h-2.5 w-14" />
            ))}
          </div>
          <Bone className="h-2.5 w-24 lg:hidden" />
        </div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center justify-between gap-4 lg:px-2.5">
            <div className="flex items-center gap-2.5">
              <Bone className="size-4" />
              <Bone className="size-5 rounded-full" />
              <Bone className="h-3.5 w-20" />
            </div>
            <div className="hidden flex-1 items-center justify-end gap-10 lg:flex">
              {Array.from({ length: 8 }, (_, j) => (
                <Bone key={j} className="h-3 w-14" />
              ))}
            </div>
            <div className="flex flex-col items-end gap-1.5 lg:hidden">
              <Bone className="h-3.5 w-20" />
              <Bone className="h-2.5 w-12" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Portfolio overview card: tabs, the total, the ranges, the chart and the stat rows. */
function WorthTabs() {
  return (
    <div className="flex">
      {[0, 1, 2].map((i) => (
        <span key={i} className="flex h-[19px] flex-1 items-center justify-center lg:flex-none lg:px-5">
          <Bone className="h-2.5 w-14" />
        </span>
      ))}
    </div>
  );
}

function Total() {
  return (
    <div className="flex flex-col gap-2.5">
      <Bone className="h-3 w-28" />
      <Bone className="h-8 w-52" />
    </div>
  );
}

function Ranges() {
  return (
    <div className="flex justify-between gap-2 lg:justify-end lg:gap-4">
      {Array.from({ length: 6 }, (_, i) => (
        <Bone key={i} className="h-3 w-7" />
      ))}
    </div>
  );
}

function StatRows() {
  return (
    <div className="flex flex-col gap-3">
      {Array.from({ length: 7 }, (_, i) => (
        <div key={i} className="flex items-center justify-between">
          <Bone className="h-3 w-24" />
          <Bone className="h-3 w-20" />
        </div>
      ))}
    </div>
  );
}

export function PortfolioOverviewSkeleton() {
  return (
    <div className="h-full w-full overflow-hidden">
      {/* Phones and tablets: one column, as the card stacks. */}
      <div className="flex flex-col gap-5 px-3 pt-4 pb-3 lg:hidden">
        <WorthTabs />
        <Total />
        <Ranges />
        <Bone className="h-[225px] w-full" />
        <StatRows />
      </div>
      {/* Desktop: the copy and stats on the left, the ranges and chart on the right. */}
      <div className="hidden h-full gap-2.5 lg:flex">
        <div className="flex w-[39.5%] shrink-0 flex-col gap-6 p-5">
          <WorthTabs />
          <Total />
          <StatRows />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-5 p-5">
          <Ranges />
          <Bone className="min-h-0 w-full flex-1" />
        </div>
      </div>
    </div>
  );
}
