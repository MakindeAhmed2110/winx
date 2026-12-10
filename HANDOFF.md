# Winx Perp: Hyperliquid handoff (2026-12-10)

Read this before continuing the work in Cursor or another editor.

## Where things are

| What | Value |
|---|---|
| Folder | `C:\Users\josia\Documents\GitHub\winx` (main checkout) |
| Branch | **`Main-v2`**. Latest commit `f8be288`, nothing pushed |
| Dev server | `pnpm dev --port 5174 --strictPort`, then http://localhost:5174 |
| Package manager | **pnpm 12** (the global `pnpm`). `npx pnpm@10` wants to wipe `node_modules`, so don't use it |
| Old work branch | `merge/main-v2-with-main` (worktree `.claude/worktrees/perp-page-load-order-a047c7`). Everything on it has been copied onto `Main-v2`; keep working on `Main-v2` |

Not committed in the main folder:
- `.claude/launch.json`: port set to 5174.
- `app/app.css` and `app/components/portfolio/PortfolioPage.tsx`: the USDW icon edit, which shows the `/assets/usdw.svg` icon on the non-Hyperliquid Portfolio chip.

## Rules for this repo

- `CLAUDE.md` says: **every backend change must be logged in `EVENT_LOG.md`**. Add new entries at the top.
- `.env` is gitignored. It holds `VITE_PRIVY_APP_ID` and `PRIVY_APP_ID`. Never put the Privy app **secret** in `.env` or the code, and never give a server-only value a `VITE_` prefix, because that ships it to the browser.
- Real-money deposits, withdrawals and trades are done by the user, never by an agent.

## What the app does now (Hyperliquid mode)

Trading goes to **Hyperliquid mainnet** by default. Set `VITE_HL_TRADE_TESTNET=1` in `.env` to switch to testnet.

- **Wallet:** the user's own external wallet (Privy + wagmi), not a Privy embedded wallet (`lib/operating-wallet.ts`). The default chain is Arbitrum, and there is no wrong-network pill.
- **Orders:** signed by an approved agent key, so there's no wallet popup per order. The library is `@nktkas/hyperliquid` 0.33.x.
- **Funds window** (`components/trade/HlFundsModal.tsx`) has three tabs. Open it from code with `openHlFunds(tab)`; the header listens through `onOpenHlFunds`.
  - **Deposit** comes from Robinhood Chain, Ethereum, Arbitrum and BNB Chain (`FUNDING_CHAINS` in `lib/venue.ts`), routed by the LI.FI API (`lib/hyperliquid/funding.ts`, no key needed).
    - Steps: switch chain, get a fresh quote, approve the exact amount, send, then poll LI.FI status.
    - The minimum is about $6.
    - A new Hyperliquid account pays a $1 fee on its first deposit; the window takes it into account.
  - **Withdraw** uses `withdraw3`, signed by the user's wallet, and sends USDC to Arbitrum.
  - **Swap** trades USDC ↔ HYPE / BTC / ETH / SOL on Hyperliquid spot. It's an IOC order with a 1% price limit and a $10 minimum.
- **Where the window opens from:** the header's Deposit button (Faucet stays next to it), Portfolio's Deposit, Withdraw and Swap buttons, and the order form's Deposit prompt.
- **Balances** come from `hlBalances()` in `lib/hyperliquid/account.ts`, which adds perps and spot USDC. This matters for unified accounts. The Portfolio chip shows a USDC icon and the account value.
- **Separate trades** (`lib/hyperliquid/lots.ts` and `hooks/useHyperliquidDesk.ts`):
  - Hyperliquid keeps one position per coin, so Winx tags every order with a cloid (`0x57494e` + kind + lotId + nonce).
  - It rebuilds the separate "lots" from the user's fills.
  - Each lot is its own row and has its own Close and TP/SL.
- **Position rows** show "BTC-PERP Long 40x" (green) or "Short" (red), on the trade page and on Portfolio.

## Key files

```
app/lib/venue.ts                       VENUE / HL_VENUE, FUNDING_CHAINS, robinhoodChain
app/lib/hyperliquid/client.ts          clients, testnet flag, error text
app/lib/hyperliquid/account.ts         account polling, fills, hlBalances, refreshHlAccount
app/lib/hyperliquid/lots.ts            cloid tagging and lot rebuild
app/lib/hyperliquid/funding.ts         LI.FI quotes/status, source tokens per chain
app/hooks/useHyperliquidDesk.ts        open/close/TP-SL, lot rows, balances
app/hooks/useHyperliquidMid.ts         live HL price for the ticker
app/components/trade/HlFundsModal.tsx  Deposit / Withdraw / Swap window
app/components/trade/TradeHeader.tsx   Faucet + Deposit buttons
app/components/trade/PositionsPanel.tsx, app/components/portfolio/PortfolioPage.tsx
```

## Known limits and not yet tested

- Not yet tested with real money: a withdrawal, a swap, and close or TP/SL on separate trades.
- Check whether the perps account value plus the spot total double-counts once a position is open.
- One leverage per coin: every open trade on a coin must use the same leverage. You also can't hold a long and a short on the same coin.
- Closing an "untracked" lot (an order placed outside Winx) reduces the oldest tracked lot.
- Solana and Bitcoin deposits aren't supported.
- `tsc` shows errors that were there before this work, in `useTradeDesk.ts`, `syncMarks.ts`, `server/*` and `vite.config.ts`. None are in the Hyperliquid files.
- Some price APIs return 429 (rate limit) in the console. This also happened before this work.

## Quick start

```powershell
cd C:\Users\josia\Documents\GitHub\winx
git checkout Main-v2
pnpm install
pnpm dev --port 5174 --strictPort
```

For the full change history, see `EVENT_LOG.md` and `git log Main-v2`.
