import { useEffect, useRef, useState } from "react";
import type { MarketKey } from "../../hooks/useTradeDesk";
import { useReportReady } from "../../lib/page-ready";

declare global {
  interface Window {
    TradingView?: {
      widget: new (opts: Record<string, unknown>) => unknown;
    };
  }
}

const SYMBOLS: Record<MarketKey, string> = {
  btc: "BINANCE:BTCUSDT",
  eth: "BINANCE:ETHUSDT",
};

let tvScriptPromise: Promise<void> | null = null;

function loadTradingView(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.TradingView) return Promise.resolve();
  if (tvScriptPromise) return tvScriptPromise;
  tvScriptPromise = new Promise((resolve, reject) => {
    const existing = document.getElementById("tradingview-widget-script");
    if (existing) {
      existing.addEventListener("load", () => resolve());
      return;
    }
    const script = document.createElement("script");
    script.id = "tradingview-widget-script";
    script.src = "https://s3.tradingview.com/tv.js";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("TradingView failed to load"));
    document.head.appendChild(script);
  });
  return tvScriptPromise;
}

export function TradingChart({
  marketKey,
  divider = true,
}: {
  marketKey: MarketKey;
  /** The 1px line between the chart and the order book; off when the book is folded away. */
  divider?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const idRef = useRef(`tv_${marketKey}_${Math.random().toString(36).slice(2, 9)}`);
  const [ready, setReady] = useState(false);
  useReportReady("chart", ready);

  useEffect(() => {
    let cancelled = false;
    let observer: MutationObserver | undefined;
    setReady(false);
    const host = containerRef.current;
    if (!host) return;

    host.innerHTML = "";
    const mount = document.createElement("div");
    mount.id = idRef.current;
    mount.style.height = "100%";
    mount.style.width = "100%";
    host.appendChild(mount);

    // The widget renders into an iframe; the chart is up once that iframe loads.
    const done = () => {
      if (!cancelled) setReady(true);
    };
    const watchFrame = () => {
      const frame = mount.querySelector("iframe");
      if (!frame) return false;
      observer?.disconnect();
      frame.addEventListener("load", done, { once: true });
      return true;
    };
    if (!watchFrame()) {
      observer = new MutationObserver(() => void watchFrame());
      observer.observe(mount, { childList: true, subtree: true });
    }

    loadTradingView()
      .then(() => {
        if (cancelled || !window.TradingView) return;
        // eslint-disable-next-line no-new
        new window.TradingView.widget({
          autosize: true,
          symbol: SYMBOLS[marketKey],
          interval: "60",
          timezone: "Etc/UTC",
          theme: "dark",
          style: "1",
          locale: "en",
          // Transparent so the market card's background and glow show through,
          // as in Figma.
          toolbar_bg: "rgba(0, 0, 0, 0)",
          enable_publishing: false,
          // Figma chart: no top toolbar and no drawing tools; the date-range
          // bar (1D 5D 1M …) runs along the bottom.
          hide_top_toolbar: true,
          hide_side_toolbar: true,
          hide_legend: true,
          withdateranges: true,
          allow_symbol_change: false,
          details: false,
          hotlist: false,
          calendar: false,
          save_image: false,
          container_id: idRef.current,
          backgroundColor: "rgba(0, 0, 0, 0)",
          gridColor: "rgba(255, 255, 255, 0.1)",
          studies_overrides: {},
          disabled_features: [
            "header_widget",
            "header_symbol_search",
            "header_resolutions",
            "header_chart_type",
            "header_compare",
            "header_undo_redo",
            "header_screenshot",
            "header_saveload",
            "display_market_status",
            "legend_widget",
          ],
          enabled_features: ["seconds_resolution"],
          overrides: {
            "paneProperties.background": "rgba(0, 0, 0, 0)",
            "paneProperties.backgroundType": "solid",
            "paneProperties.vertGridProperties.color": "rgba(255,255,255,0.1)",
            "paneProperties.vertGridProperties.style": 0,
            "paneProperties.horzGridProperties.color": "rgba(255,255,255,0.1)",
            "paneProperties.horzGridProperties.style": 0,
            "paneProperties.separatorColor": "rgba(255,255,255,0.12)",
            // Figma candles: #10edbf up, #f63d6d down.
            "mainSeriesProperties.candleStyle.upColor": "#10edbf",
            "mainSeriesProperties.candleStyle.downColor": "#f63d6d",
            "mainSeriesProperties.candleStyle.borderUpColor": "#10edbf",
            "mainSeriesProperties.candleStyle.borderDownColor": "#f63d6d",
            "mainSeriesProperties.candleStyle.wickUpColor": "#10edbf",
            "mainSeriesProperties.candleStyle.wickDownColor": "#f63d6d",
            // Last-price line (both naming variants — free widget is picky)
            "mainSeriesProperties.showPriceLine": true,
            "mainSeriesProperties.priceLineVisible": true,
            "mainSeriesProperties.priceLineWidth": 1,
            "mainSeriesProperties.priceLineColor": "#10edbf",
            "mainSeriesProperties.priceLineStyle": 2,
            "mainSeriesProperties.highLowAvgPrice.highLowPriceLinesVisible": false,
            "scalesProperties.showSeriesLastValue": true,
            "scalesProperties.seriesLastValueMode": 1,
            "scalesProperties.lineColor": "rgba(255,255,255,0.12)",
            "scalesProperties.textColor": "rgba(255,255,255,0.55)",
          },
        });
      })
      .catch(() => {
        done();
        if (!cancelled && host) {
          host.innerHTML =
            '<div class="flex h-full items-center justify-center text-sm text-fog">Chart unavailable</div>';
        }
      });

    return () => {
      cancelled = true;
      observer?.disconnect();
      if (host) host.innerHTML = "";
    };
  }, [marketKey]);

  return (
    // Figma chart frame: rgba(1,2,4,0.2) fill. Its only stroke is the 1px line
    // on the right edge, between the chart and the order book beside it
    // (white 8% -> 20% top to bottom); no other border.
    <div className="trade-chart relative h-[420px] w-full overflow-hidden bg-black sm:h-[561px] lg:bg-[rgba(1,2,4,0.2)] xl:h-full">
      {/* The TradingView widget draws a 1px frame round the edge of its iframe,
          which no option turns off and our CSS can't reach. The host spills 1px
          past each side so that frame falls outside, clipped by overflow-hidden. */}
      {/* 20px of padding on the right, before the line by the order book.
          The wrapper clips, so the widget's frame still falls outside it. */}
      <div className="absolute inset-y-0 left-0 right-[20px] overflow-hidden">
        <div ref={containerRef} className="absolute -inset-px" />
      </div>
      <span
        aria-hidden
        className={`pointer-events-none absolute inset-y-0 right-0 hidden w-px bg-[linear-gradient(rgba(255,255,255,0.08),rgba(255,255,255,0.2))] transition-opacity duration-300 ease-out xl:block ${
          divider ? "opacity-100" : "opacity-0"
        }`}
      />
    </div>
  );
}
