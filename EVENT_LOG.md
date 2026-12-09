# Event log

Backend and integration changes, newest first.

## 2026-12-09 — Hyperliquid trading switched to MAINNET

At the user's request, orders now go to Hyperliquid mainnet with real
money from each user's own Hyperliquid account.
- `app/lib/hyperliquid/client.ts`: mainnet is the default;
  `VITE_HL_TRADE_TESTNET=1` sends orders to testnet. (Replaces
  `VITE_HL_TRADE_MAINNET`.)
- Trading keys are stored per network, so a testnet approval doesn't carry
  over; the first mainnet order asks the wallet to approve once.
- Markets follow Hyperliquid mainnet: XRP, TRX and ZEC become tradable;
  stocks stay price-only.

Checked: the page only calls api.hyperliquid.xyz, XRP is tradable at 20x,
no console errors. Not yet checked: a real filled order (no order has been
placed on any network so far). No builder fee yet, so Winx earns nothing.

## 2026-12-09 — Trade on Hyperliquid (testnet)

Team decision: no liquidity of our own yet, so Hyperliquid is the venue and
Winx is the front-end. Users trade from their own Hyperliquid account; Winx
holds no funds.

- `app/lib/hyperliquid/client.ts`: venue switch (`VITE_VENUE`, default
  `hyperliquid`; `private` brings back the ZK engine), trading network
  (testnet unless `VITE_HL_TRADE_MAINNET=1`), market list loaded from
  Hyperliquid at runtime, price/size rounding to Hyperliquid's rules, and the
  one-time trading key: the user's wallet approves a key kept in the browser
  (`approveAgent`) that signs orders without pop-ups and cannot withdraw.
- `app/lib/hyperliquid/account.ts`: one shared 3s poll per user of
  positions, margin, open orders and prices.
- `app/hooks/useHyperliquidDesk.ts`: wraps the desk like demo mode does.
  Market orders (IOC, 3% slippage cap), limit orders (GTC), isolated
  leverage, TP/SL at open and per position, close, cancel. Positions and
  resting orders are mapped into the existing shapes, so the order form,
  positions panel and portfolio need no changes.
- Order form and phone sheet say USDC instead of USDW in this mode.
- Position P&L uses Hyperliquid's trading-network prices.
- Markets not on Hyperliquid testnet (XRP, TRX, ZEC, all stocks) show
  "Price only".

Checked: page loads with no errors, USDC labels, BTC capped at 40x, XRP is
price-only. Signed approve / leverage / order+TP requests reach Hyperliquid
testnet and are rejected only because the test account had no deposit.
Not yet checked: a real fill (needs a wallet with testnet USDC).

Not done yet: deposit/withdraw (users use Hyperliquid's site for now),
order and trade history, builder fee, hiding private-only UI (Notes tab,
shield/unshield, USDW faucet and swap).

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
