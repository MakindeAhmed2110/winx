# Mobile redesign change log

All changes made in the "recreate the mobile viewport 1:1 with Figma" chat, 28 November 2026.

- **Design source:** Figma file "WINX Perp" (key `qzi7tRk0QUSMGq4FN0g0bq`), section "To be developed" (569:34299). The phone frames are 412px wide: Perps · Mobile (456:47006), Markets · Mobile (461:29806) and Portfolio · Mobile (466:29010). The top 55px of each frame is browser chrome, not app content.
- **Where the code is:** the main checkout on branch `New-Frontend`, served at `localhost:5175`. The first version was built in the worktree `.claude/worktrees/mobile-viewport-figma-76bc40` (branch `claude/mobile-viewport-figma-76bc40`, port 5176) and then ported over. That worktree still holds the original copy.
- **State:** nothing is committed.
- **Left alone:** your pending edits to `package.json`, `pnpm-lock.yaml` and `components.json`. They're unrelated to this work, so leave them out of the commit for it.

## Requests, in order

| # | Request | Outcome |
|---|---------|---------|
| 1 | "recreate the mobile viewport that's 1:1 with the figma designs" | Perps, Markets and Portfolio phone screens built in the worktree (Phase 1) |
| 2 | "I'm not seeing it" | No code change. Restarted the Figma-vs-app comparison page and explained that the work was only in the worktree on port 5176 |
| 3 | "Finish what you where busy with… move this mobile design to port 5175" | Phone design merged into `New-Frontend` (Phase 2) |
| 4 | "Be more straight forward… this isn't guesswork" | Worked straight from the Figma values from then on |
| 5 | "The full mobile redesign isn't finished… emphasis on the orderflow component" | Figma "Order flow" order ticket built (Phase 3) |
| 6 | "Yes, continue" | Market dropdown plus the Sell all, Deposit, Withdraw and Swap popups (Phase 4) |
| 7 | "Create log of all changes in the chat" | This file |
| 8 | "Could I have a template account to test this product better" | A dev-only demo account (Phase 5) |

---

## Phase 1: phone screens (Perps, Markets, Portfolio)

### Header (`TradeHeader.tsx`, `app.css`)
- The phone header is one 56px row, as in Figma's "Header / Device=Mobile".
- Faucet becomes a 28px green drop icon (Phosphor "Drop") to the left of Connect wallet, because the one-row header has no room for a text button. Desktop keeps the text button. Keeping Faucet at all was your call, since Figma has no Faucet button.
- Below 390px wide the wordmark drops out so the row still fits.
- In the worktree the phone header also hid the Docs link. `New-Frontend`'s header has no Docs link, so that change didn't come across.

### Bottom bar (`MobileTradeDock.tsx`, `app.css`)
- Uses Figma's exact nav icons. They were already in `public/logo/mobile/` but unused.
- Sits 20px in from the sides and 17px up from the bottom, with the glow under Long and a 118px blurred strip behind it.

### Perps screen (`TradePage.tsx`, `MarketTicker.tsx`, `MarketPicker.tsx`, `app.css`)
- The pair row, the Chart / Order book / Trades tabs and the selected pane now sit inside one bordered "Market header" card with Figma's gradient.
- The chosen leverage shows under the pair, inside the picker button.
- The phone page background is `#010204` (Figma's fill), not pure black.
- TradingView can't draw a see-through or gradient background, so CSS lays the card's purple haze over a black chart.
- Phone numbers use proportional digits, as Figma does. Tabular digits made them a few pixels wider.

### Positions panel (`PositionsPanel.tsx`, `app.css`)
- Figma's tabs: 28px tall, with a 3px underline inside the box.
- Figma's position cards: 90px tall, 14px sides, 12px between rows.
- The close button reads "Sell" on longs and "Buy" on shorts. It used to say "Close".
- A new `variant="portfolio"` mode adds a "Balances" tab label and a summary row: the open-position count on the left, a red "Sell all" button on the right.

### Markets page (`MarketsTable.tsx`, `Sparkline.tsx`, `app.css`)
- Figma's title, tabs, 32px search box, column header and 68px rows.
- Leverage badge: 18px tall, at 70% opacity.
- Sparklines sit in a 66px cell with a 0.6px line. `Sparkline` gained a `strokeWidth` prop for this; the default stays 1px.
- The search and outline-star icons are replaced with Figma's exact 16px files (`public/logo/markets/search.svg`, `star.svg`). This also makes the search icon on desktop Markets slightly smaller.

### Portfolio page (`PortfolioPage.tsx`, `PortfolioChart.tsx`, `app.css`)
- Figma's three small buttons (Deposit / Withdraw / Swap), the Total worth / Positions switch and the overview card.
- All / Shielded / Unshielded tabs, the six-button timeframe selector with a glow under the active range, and Figma's chart sizes.
- The chart's "Now" marker colour moved into CSS variables (`--now`, `--now-ring`) so the phone styles can restyle it as Figma's white ellipse with a green glow.
- The phone Positions tab shows the Perps-style position cards (`PositionsPanel` with `variant="portfolio"`) instead of the wide desktop table. The desktop table is unchanged.
- The wallet icon next to the title and the settings gear are hidden on phones, because Figma has neither.

### Existing phone bugs fixed along the way
- Several phone rules in `app.css` came before the base rules they meant to override, so they silently lost. That is why the positions panel still showed a desktop border and box. All phone CSS now sits in one block at the end of `app.css`.
- In the market picker, the leverage badge collided with the price. Price now sits above the 24h change.

## Phase 2: port into `New-Frontend` (port 5175)

- 12 components, the two market icons and the phone CSS block were merged into the main checkout.
- Where `New-Frontend` already matched Figma, its version was kept:
  - the "BTC/USD" pair format;
  - the wallet address button (`ConnectedPrivyButton.tsx`, not touched);
  - the percentage change on Portfolio;
  - its TradingView setup (`TradingChart.tsx`, not touched).
- The Portfolio close-all closes positions one after another, because `New-Frontend`'s close handler has no batch option.
- A regression from the merge was fixed: the phone chart tabs were briefly showing on desktop.

## Phase 3: Figma "Order flow" order ticket (270:8961)

On phones, tapping Long or Short now grows the bottom bar into the order ticket. The Perps / Markets / Portfolio tabs stay at the bottom of the same card.

**Files**
- `MobileOrderSheet.tsx`: rewritten.
- `MobileTradeDock.tsx`: new `flow` and `onDismissFlow` props. While the ticket is open, the dock gets the `is-flow` class, and tapping outside the ticket closes it.
- `TradePage.tsx`: passes the ticket into the dock instead of rendering a separate sheet. Closing is blocked while an order is in flight.
- `OrderBook.tsx`: `TICKS` is now exported, so the ticket can read the best bid and ask.
- Eight new icons in `public/icons/`: `arrows-down-up-16`, `backspace-24`, `caret-double-right-16`, `caret-left-16`, `check-circle-235`, `pencil-simple-16`, `question-16`, `slider-knob-19`.

**Screens**
- **Ticket:**
  - Market / Limit / Trigger tabs and the "Long BTC-PERP" title.
  - A live "Bid · Ask" line.
  - The amount, with a USD / coin toggle.
  - A percent slider that rounds down so it never goes over your balance.
  - Leverage row that opens a leverage slider from 1x to the market's maximum.
  - Est. margin required and Isolated margin available.
  - Reduce only and TP/SL checkboxes, with the TP/SL fields.
  - A Review button.
- **Keypad:** opens when you tap the amount. The backspace icon is recoloured white, because Figma's is near-black and invisible.
- **Review:**
  - Rows for Est. order size, Est. liquidation price, Mark price, Est. margin required, Est. open fee and Max slippage.
  - A disclaimer, then swipe to confirm.
  - The swipe handle slides out once as a hint (Figma "Step 5 hint").
  - If the wallet is on the wrong network, confirming switches it first.
- **Loading:** a full-width white bar with a spoke spinner.
- **Filled:** a large check, "Order has been filled", and a Done button.

## Phase 4: market dropdown and popups

### Phone market dropdown (`MarketPicker.tsx`, `MarketsTable.tsx`, `app.css`)
- On phones the picker opens Figma's 350px "Market dropdown" (498:31800) just under the pair.
- It holds the Markets page's phone list: Overview / Heatmap / Watchlist tabs, search, and rows showing star, leverage, volume, sparkline and price. The watchlist is shared with the Markets page.
- Tapping a row switches market and closes the dropdown. Desktop still opens its table.
- `MarketsTable` gained `onPick` (rows become buttons) and `listOnly` (skips the desktop grid). `positions` and `now` became optional.

### Shared popup (`app/components/Popup.tsx`, new)
- `Popup`: the Figma popup card over a 60% backdrop. Escape closes it unless an action is running.
- `PopupRow`: one label / value row.
- `SellAllPopup`: a warning note, then Positions to close, Unrealized P&L and Est. closing fees, with Cancel and a red "Sell all".
- Phones get a 350px card; desktop gets 403px, which is what Figma's desktop Portfolio frame uses.

### Sell all (`PortfolioPage.tsx`, `PositionsPanel.tsx`)
- Both Sell all buttons now open the popup, and confirming closes every position one after another.
- On desktop, Sell all used to close only the first position.
- The phone button label changed from "Close all" to "Sell all", as in Figma.

### Deposit / Withdraw / Swap (`PortfolioCashModal.tsx`, rewritten; `PortfolioPage.tsx`)
- These replace the old cash modal on both phone and desktop.
- **Deposit** still uses the testnet faucet, which sends USDW. The QR code is gone; tapping the trading account address copies it.
- **Withdraw** sends USDW to your connected wallet, or to an address you type. Tapping "Available" fills in the maximum.
- **Swap** is new: it opens from the Swap button with a live BTC/ETH quote, but its button reads "Coming soon".

## Phase 5: demo account for testing

Open any page on the dev server with `?demo=1` (for example `http://localhost:5175/trade?demo=1`). It signs in a pretend account, with no Privy sign-in or testnet funds needed:

- 10,000 USDW in the wallet, 2,500 USDW shielded, and 0.05 ETH.
- Three open positions: BTC long 20x ($250, opened 30 hours ago), ETH short 15x ($150, 9 hours ago) and ETH long 25x ($100, 2 hours ago). Their entry prices come from the real hourly price history at those times, so P&L and the Portfolio chart move with the live market.

Everything acts on that pretend account only, and nothing is sent to the chain or the faucet:

- **Orders** (phone ticket and desktop Place order) fill at the live mark after about a second and take the margin from the wallet.
- **Closing** a position, one at a time or with Sell all, pays margin plus P&L into the shielded balance, as the real desk does.
- **Unshield**, **Deposit**, **Withdraw** and the header **Faucet** move the pretend balances.

The header shows the account as `0xde30…de30`. Its menu has **Reset demo account**, which builds a fresh one, and **Exit demo**. `?demo=0` also turns it off. The demo stays on across pages and reloads until you exit, and it only exists on the dev server: production builds leave it out.

**Files**
- New: `app/lib/demo-account.ts` (the pretend account and its actions), `app/hooks/useDemoDesk.ts` (swaps it into the trade desk), `app/components/auth/DemoAccountButton.tsx` (the header account menu).
- `app/hooks/useTradeDesk.ts`: returns the desk through `useDemoDesk`, which passes the real desk through untouched when the demo is off.
- `ConnectButton.tsx`, `OrderForm.tsx`, `FaucetModal.tsx`, `PortfolioCashModal.tsx` and `MarketsPage.tsx`: each has a short demo branch, so no real sign-in, faucet call or transfer happens in the demo.

**Not covered:** liquidations, funding, and the Notes downloads. The demo doesn't simulate them.

---

## Where the build differs from Figma on purpose

| Area | Figma | Built | Why |
|------|-------|-------|-----|
| Header | No Faucet | 28px drop icon on phones | You chose to keep Faucet |
| Chart | Gradient background | Black chart with the haze laid over it in CSS | TradingView can't draw see-through backgrounds |
| Chart | No volume bars | Volume bars show | `New-Frontend`'s TradingView settings were kept |
| Markets | Many markets | Only the markets `New-Frontend` lists | Data, not layout |
| Market dropdown | 66px sparkline cell | 64px | So "BTC-PERP" fits instead of being cut off by 1px |
| Review rows | "Ask price", "Est. Lighter fee" | "Mark price", "Est. open fee" | Orders fill at the live mark price, and Winx doesn't trade on Lighter |
| Currency | USDG | USDW | The app's token |
| Order amount | Order size | Margin | The trading code treats the amount as margin (size = margin × leverage) |
| Limit, Trigger, TP/SL, Reduce only | Working | Layout only; Review reads "Coming soon" | Only market orders are supported, same as desktop |
| Max slippage | Editable | Fixed at 1% | There's no slippage setting yet |
| Deposit | Address and QR | Testnet faucet; tap the address to copy it | The app funds accounts from the faucet |
| Withdraw | No address field | Address field when no wallet is linked | Lets you withdraw anywhere |
| Fee rows | Sample values | "Free", "Gas only (ETH)", "$0.00" | Match what the app actually charges. $0.00 for open and close fees isn't confirmed against the protocol |
| Swap | Working | "Coming soon" | There's nothing to swap through yet |
| Max leverage | — | Slider knob touches the "40 x" label | That's Figma's spacing |

## Not built, or not verified

- **Order book and Trades panes on phones** are unchanged. Figma's phone market card only exists in its Chart state, so there's no design to build from.
- **Not tested with a connected wallet:** a real order, deposit, withdraw or Sell all. Review, loading, filled and Sell all were checked by switching the component's state from the browser console.
- **Not seen running:** the ticket's entry animation and the swipe hint. The browser pane was hidden, which pauses animations.
- **Connect wallet looks grey here** because Privy never finishes loading on the dev port. Enabled, it's Figma's white button.

## Leftovers

- `app/lib/qr.ts` and the `.portfolio-cash*` CSS are no longer used. They were left in place.
- The old `.mobile-order-sheet` / `.sheet-*` CSS stays, because `TradeSuccessModal.tsx` still uses it.

## Files changed in the main checkout (`New-Frontend`)

| File | Change |
|------|--------|
| `app/app.css` | +2606 lines, all appended at the end: phone layout, order ticket, market dropdown and popup styles. No existing rules removed |
| `app/components/Popup.tsx` | **New.** `Popup`, `PopupRow`, `SellAllPopup` |
| `app/components/trade/MobileOrderSheet.tsx` | **Rewritten.** The Figma "Order flow" ticket |
| `app/components/portfolio/PortfolioCashModal.tsx` | **Rewritten.** Deposit / Withdraw / Swap popups |
| `app/components/trade/MobileTradeDock.tsx` | Figma icons; `flow` / `onDismissFlow` props |
| `app/components/trade/TradePage.tsx` | Phone market card; ticket wired into the dock |
| `app/components/trade/PositionsPanel.tsx` | Figma tabs and cards, Sell / Buy labels, `portfolio` variant, Sell all popup |
| `app/components/portfolio/PortfolioPage.tsx` | Phone Positions pane, Swap popup, Sell all popup, desktop Sell all fix |
| `app/components/portfolio/PortfolioChart.tsx` | "Now" marker colours moved to CSS variables |
| `app/components/trade/MarketPicker.tsx` | Leverage under the pair; phone market dropdown |
| `app/components/trade/MarketTicker.tsx` | Passes leverage into the picker |
| `app/components/trade/TradeHeader.tsx` | Faucet icon for phones |
| `app/components/trade/OrderBook.tsx` | Exports `TICKS` |
| `app/components/markets/MarketsTable.tsx` | Figma phone rows; `onPick`, `listOnly` |
| `app/components/markets/Sparkline.tsx` | `strokeWidth` prop |
| `public/logo/markets/search.svg`, `star.svg` | Replaced with Figma's 16px icons |
| `public/icons/*.svg` | **New.** 8 order-ticket icons |
| `app/components/markets/MarketsPage.tsx` | Reads the demo account's positions when the demo is on (it also had a line-ending-only change before that) |
| `app/lib/demo-account.ts`, `app/hooks/useDemoDesk.ts`, `app/components/auth/DemoAccountButton.tsx` | **New.** Demo account (Phase 5) |
| `app/hooks/useTradeDesk.ts`, `app/components/ConnectButton.tsx`, `app/components/trade/OrderForm.tsx`, `app/components/trade/FaucetModal.tsx` | Demo account hooks (Phase 5) |

## How it was checked

- **Layout at 412px**, measured in the browser against Figma's layer positions:
  - Header, cards, tabs, rows, chart and bottom bar: within about 1px.
  - Order ticket: 464px tall vs Figma's 467. Keypad: 692 vs 695. Review: 520 vs 522.
  - Popups: Deposit 295 vs 296; Swap 375 vs 376.
- **Other widths:** desktop (1440px) looks the same as before, and 375px and tablet widths hold up.
- **Typecheck:** no errors in the changed files. The 28 errors it reports are older, in `useTradeDesk.ts`, `syncMarks.ts`, `server/` and `vite.config.ts`.
- **Production build:** passed in the worktree during Phase 1. It hasn't been re-run on `New-Frontend` since.

## Outside the repo

- Claude's memory notes for this project now record the Figma file key, the phone frame and popup node IDs, and the decision to keep the Faucet button.
