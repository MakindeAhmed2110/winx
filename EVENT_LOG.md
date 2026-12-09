# Event log

Backend and integration changes, newest first.

## 2026-12-09 — Read Hyperliquid prices (read-only)

First Hyperliquid integration, display only:
- Added the TypeScript SDK `@nktkas/hyperliquid` (0.33.3).
- `app/hooks/useHyperliquidMid.ts`: one shared `allMids` request every 5s
  while something is watching, straight from the browser (Hyperliquid allows
  it). Nothing signs, trades or needs an account.
- Trade ticker: new "Hyperliquid" stat next to Oracle for crypto markets.
  Like Oracle it is dropped first when the ticker is narrow (shown at 1920px,
  hidden at 1440px).
- Reads Hyperliquid **mainnet** data by default, since its testnet prices are
  not real (e.g. ZEC 138 vs 776). `VITE_HL_TESTNET=1` switches to testnet.
  Anything that signs or trades must stay on testnet until mainnet is decided.
- Stocks are skipped: Hyperliquid's stock perps live on builder markets under
  other names.

## 2026-12-09 — Undo the trade-speed changes

Opening and closing positions is back to its earlier pace:
- `app/lib/config.ts`: removed `blockTime: 250` from the chain, so viem goes
  back to its default receipt polling (about every 4s) for shield, open and
  close transactions.
- `app/hooks/useDemoDesk.ts`: the demo open waits 1.4s again and the demo
  close 1.1s.
- `app/lib/demo-account.ts`: `demoMark` fetches the mark from Extended every
  time again instead of reusing the shared stats poll.

Checked: a demo open on the merged branch takes about 2.5s.

## 2026-12-09 — Merge `main` into `Main-v2` (branch `merge/main-v2-with-main`)

Main-v2 (new Figma UI) + main (backend features). Main-v2's UI was kept in every
conflict; main's logic was wired into it.

Brought in from main:
- Limit orders (private, proven in the browser, filled by relayer): order form
  Limit tab with USD/% price, click a book row to set the price, "Open orders"
  and "Order history" tabs in the positions panel.
- Private TP/SL: per-position editor (the row's settings button now opens it;
  the "Position settings, coming soon" popup is gone), TP/SL fields in the
  order form and the phone order sheet.
- Stock and extra crypto markets: Robinhood quotes (`rh`), CoinMarketCap quotes
  and charts (`cmc`), `market.book` venue, `MarketIcon`, candle chart from the
  Extended book for markets with no TradingView symbol, "Price only" for
  markets that can't be traded yet.
- Docs page (`/docs`), faucet gas-only (ETH) claim, quiet "Close all",
  relayed open, server mark sync, `api/*` and `server/*` endpoints.

Fixes made during the merge:
- `useLiveMark` / `useRhQuote` tag their value with the market, so the old
  market's price is never shown for one render after a switch (the limit price
  kept BTC's price after switching to a stock).
- Token supply (MCAP/FDV) covers every crypto market; stocks show "—".
- Portfolio swap marks typed for the full market list.
- Close all (trade page and portfolio) closes quietly and stops at the first
  failed close.

Main-v2's trade-speed changes came along in the merge; they are undone in
the next entry.

Known type errors that came from main as-is (not from the merge):
`server/*.ts` `.ts` import paths, `app/lib/syncMarks.ts`, and
`app/hooks/useTradeDesk.ts` around the relayed-open code.
