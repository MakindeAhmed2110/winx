# Event log

Backend and integration changes, newest first.

## 2026-12-22 — Trigger orders open positions, in Public and Private

The Trigger tab places orders now: a position opens at market once the mark
reaches the chosen price, above or below today's. Rules in `lib/trigger-order.ts`.

- Public: a resting Hyperliquid trigger order (Stop Market or Take Market), so it
  fires with the tab closed. If Hyperliquid takes the order but refuses its
  TP/SL, the order is cancelled again.
- Private: rests in the browser like a limit order, with its margin shielded. It
  only fires while Winx is open there. The server doesn't watch these.
- Neither fills more than 3% worse than the trigger price. A Private order found
  further past it is dropped, and its margin stays shielded.
- In the saved record, a Private trigger order's `limitPrice` can never be hit,
  so a tab on older code leaves it alone instead of filling it at once.
- "Trigger by" is fixed to Mark price, the only price either side checks.
- No contract, server or database changed.

## 2026-12-22 — Faster orders

Measured first: 17 real Private orders took a median 12 s from the deposit to
the open landing on chain.
- **Server waits.** The server's chain settings had no block time, so viem looked
  for a receipt every 4 s. A relayed Private order waits four times (price, fee
  permit, fee, open). Now every 250 ms (`server/chain-timing.ts`).
- **Fee swap-back** (USDG to ETH for the relayer) runs after the answer is sent,
  through Vercel's `waitUntil`; where that isn't available it is awaited as
  before. Relayer sends in winks-fee and winks-refill now take turns, so two
  can't share a nonce within one server.
- **Private order steps overlap.** The price is published while the deposit
  confirms, the fee and relayer are read while the proof is made, the vault tree
  is read once, and the change note and liquidation handoff no longer hold up
  the result. The price check right before sending is unchanged.
- **Proof files** (shield and open, 5.4 MB) download in the background in Private
  mode, plus close with a position open. Not with the browser's data saver on.
  Their address carries a fingerprint, so browsers can keep them for good.
- **One hasher per visit** instead of one per proof (0.8 s each).
- **Public:** the leverage call is skipped when Hyperliquid's live feed said less
  than 8 s ago that the same isolated leverage is already set
  (`lib/hyperliquid/saved-leverage.ts`). Otherwise it is set as before.
- **Money moves:** arrival is checked after 1 s, not 3 s.
- Tested on a local copy of the chain with real contracts and proofs: a full
  relayed order went from 39.7 s to 10.7-10.9 s, and the position was on chain
  each time. The copy makes blocks 4x slower than the real chain, so the live
  saving will differ. Not yet run with real money.


## 2026-12-22 — Landing "One Desk, Every Screen" cards updated from Figma

The two device cards now follow Figma frame 1259:211487. "Clear Desktop
Version" is renamed to "Browser Version" and shows the laptop browser with a
phone in front. "Mobile Version" has a white "Coming soon" badge next to its
title and shows a phone home screen with the Winx app icon, in place of the
old grey "Coming soon" box. Both visuals are cut from the Figma render
(`public/landing/device-browser.webp`, `device-mobile.webp`), with the text
area cleared so the copy sits on top as real text. The Lorem ipsum is
replaced with Winx copy. Checked at 1440px (cards 731x466 and 469x466,
matching the frame) and 375px (copy above, picture below).

## 2026-12-22 — The market on screen connects first

On a first visit the order book and trades on screen connected last, behind the
live prices of the 9 other coins, so the page took almost 8 seconds to show.
Now about 3.5 seconds (built site, 4 first visits each, before and after).

- `hooks/use-live-mark.ts`: `holdOtherMarks()` keeps the other coins waiting while
  a page loads. `useLiveMark(market, true)` marks a price that can wait.
- `TradePage.tsx` holds them until the page shows (20 seconds at most).
- `useSettlementMarks.ts` and `MarketPicker.tsx`: their prices can wait. Until the
  live price is in, they use the market stats price, as they already did.

## 2026-12-22 — The dashboard loads once, not twice

The dashboard was built without login, thrown away, and built again once the login
code (Privy) was in. On a busy computer the first copy held login up, and the
grey blocks could stay for 20 seconds or more.

- `app/providers.tsx`: Trade, Markets and Portfolio wait for the login code, then
  build once. The screen stays dark until then. Other pages still show right away.
- `MarketTicker.tsx`: the price bar measures itself after the browser's own
  layout, and only redraws when its fit changes.
- `lib/chart/engine.ts`: the chart measures itself the same way.

## 2026-12-22 — Our own price chart, and the new trade page design

The TradingView embed is gone. The trade page draws its own chart, on phones too,
and the desktop page follows Figma frame "Perps" (1684:160789).

- `lib/chart/candles.ts` and `hooks/useCandles.ts`: candles from Hyperliquid
  mainnet, straight from the browser. History over HTTP, the running candle over
  WebSocket, plus a refetch every 30 seconds. Free, no key, no server of ours.
  Stocks use the `xyz:` markets there; a market with none says so.
- `lib/chart/engine.ts` draws it on a canvas, without a chart library: zoom,
  drag, pinch, crosshair, older candles on scroll-back.
- Short and Long on the chart set the order's side and preview its take profit,
  stop loss and liquidation. They never place anything.
- Full screen fills the window by itself, and takes the whole display where the
  browser allows it. Esc or the button closes it.
- Order panel: new order, amount box and slider look. In Private, Unshield sits
  beside the shielded balance and does what Portfolio's button does.
- Taken off the page, as in the design: the ticker's Hyperliquid price, and the
  Current position row.
- No contract, server or database changed.

## 2026-12-19 — Shielded money is used everywhere, by itself

With everything shielded, a Public order said "Moving money into Public takes at
least about $6.00, and Private has $0.05". Now the site unshields what the order
needs, moves it, and places the order. Send does the same, and so does a Private
order too big for one shielded note.

- `planAll` in `lib/one-balance.ts` decides. Unshielding is the last resort, and
  picks the smallest note that will do, or else as few as possible.
- The form warns first: "Unshields $21.47 of your shielded money for this order.
  The blockchain will show it."
- Covered Winx fees are paid out of what is unshielded, before the order.
- The contract only unshields whole notes, so what the order doesn't use stays
  unshielded.
- Balance is shielded plus unshielded in both modes and in Send.
- Messages no longer tell people to switch, unshield, receive or try again.

## 2026-12-19 — Winx covers the fee, and takes it back at unshield

A Private order pays its Winx fee from unshielded money, so someone with only
shielded money couldn't trade. Now, when unshielded money can't pay the fee,
Winx's wallet does, and the total is taken when the wallet unshields. If
unshielded money can pay it, it still does. No contract or proof changed.

- `server/fee-tab.ts`, table `winx_fee_tab` in Supabase: one row per covered
  fee and per payment. `POST /api/timed-tx` gained `covered-open`, `fees-owed`
  and `pay-fees`; `GET` says whether Winx covers fees right now (`covers`).
- The wallet signs a message for each covered order, and to see its total.
- Limits: $1 owed per wallet, and $1 of fees a day over everyone. Past either,
  or without the database, the fee is paid from unshielded money as before.
- The order is tried out first, so one that would fail is never paid for.
- Unshield asks the wallet to approve the total before anything moves. If the
  server doesn't answer, the unshield still goes through.
- Nothing on chain enforces paying back. What can be lost is the limits above.

## 2026-12-19 — Private orders can use part of your shielded money

A payout comes back as one shielded note, and an order could only use a note of
exactly its margin. Now an order spends the smallest note that covers it, and
the opening proof returns the rest as a new shielded note. The proof and the
contract already did this; only the website changed. Checked on a local copy of
Robinhood Chain: $5 opened from a $21.47 note, a second trade from the change,
and the rest unshielded to the cent.

- The change note is saved in the browser before the order is sent.
- A note counts only if the vault has it and neither the engine nor the vault
  has seen it spent.
- A limit order holds its whole note until it fills or is cancelled.
- One order uses one note, or unshielded money. They can't be combined.
- The Winx fee still comes from unshielded money.

In Private, Balance now includes shielded money, with Shielded and Unshielded
rows under it. The tap-to-pick amounts are gone, as orders choose by themselves.

## 2026-12-19 — No more "arrived in Private" lines

Orders and Portfolio no longer say that money arrived in, or was moved to,
Private or Public. A transfer still under way says "Your money is still on its
way." Failed transfers still say so, and the cost still shows before the order.

## 2026-12-19 — Private orders move money from Public again

A Private order could say "Need 20 USDW (available 0 USDW)" with $22 in Public.
Before moving money, Winx looks for a shielded note that can pay the margin.
It counted any saved note of that size, including other wallets' notes and ones
whose shield never went through, so it skipped the move and then had nothing to
trade with. Now a note only counts if it is this wallet's and the vault says it
is live, checked again when the order is placed.

The move also brings the Winx fee. The fee is taken after the margin is
shielded, so an order funded to the cent would have stopped halfway.

The last total is kept in this browser (`winx.lastBalance.v1`) and shown dimmed
until both sides load. Orders never use it.

## 2026-12-19 — Private balance no longer goes blank

The balance adds Private and Public money. When Hyperliquid refused the Public
read (429), the whole balance showed "…". Winx caused most refusals itself:
the account poll used about 1,480 of the 1,200 weight a minute Hyperliquid
allows, mostly open orders every 3 s on three exchanges.

- Open orders are read every 12 s, and at once when a position changes or an
  order is placed or cancelled: about 580 a minute. Hidden tabs poll every 15 s.
- Refused reads wait longer each time (up to 30 s) instead of asking again at once.
- The last balance stays while a read fails. If only one side is known, it shows
  as "$12.00 USDW + …".

## 2026-12-19 — Unshield is always on the Portfolio

The Shielded row on Portfolio always has an Unshield button, off while
nothing is shielded. Before, it was missing in Public mode even when the row
showed shielded money. It runs the same unshield as before, for all shielded
notes not held by an open limit order. In Public mode its progress and result
come from the Private side (`privateSide` in `useTradeDesk`).

## 2026-12-18 — Trade with shielded money, empty amount, no Reduce only

Private orders could already spend a shielded note, but only if the amount
typed matched it exactly, and nothing said so. Both order forms now list the
wallet's shielded amounts; picking one fills in the exact margin, so the order
skips the public deposit. Amounts over $20 set leverage to 1x (the cap).
The opening proof can return change from a larger note, but orders don't look
for one yet. No proof, contract or server changed.

Public orders start empty instead of at $400. Reduce only is hidden until it
can be placed (`SHOW_REDUCE_ONLY` in `app/lib/coming-soon.ts`).

## 2026-12-18 — Open the dev site on a phone

`node scripts/phone.mjs` serves the running dev server to phones on the same
Wi-Fi at `https://<this computer>:5175`. It is HTTPS because Privy refuses
plain HTTP anywhere but localhost. Dev only; nothing on the live site changes.

## 2026-12-18 — The "Where's $USDW?" card is gone

The card at the bottom right of the trade page is removed, with its styles
and coin videos.

## 2026-12-18 — New phone visitors get an onboarding first

Opening Perps, Markets, or Portfolio on a phone-size screen for the first
time now shows six screens: email, code, three about Winx, and Add money.
Email and code use the same Privy calls as the Log in window, and the new
wallet is created by the same code as before. No server or contract changed.

It shows once per browser: `winx.onboarding.v1` is set the moment it opens,
finished or not. Reloading the same tab partway carries on where it was.
People already signed in, or who used a wallet in this browser before, skip
it. `?onboarding` shows it again; `?onboarding=3` opens
one screen. The design said to add USDG/USDC on Ethereum. The screen says
USDG on Robinhood Chain, because that is the only balance Winx reads.

## 2026-12-18 — Trade page drops Order history

The account tabs under the chart no longer include Order history. If that
tab was open, the panel returns to Positions. Trade history stays.

## 2026-12-18 — Trade page drops the Balances tab

The account tabs under the chart no longer include Balances. Positions is
selected instead. Phones still have the Info button for the wallet rows.

## 2026-12-18 — Portfolio drops the Balances tab

The account bar on Portfolio no longer has Balances. Positions, Notes,
Open orders, and Trade history stay. After an unshield, Done returns to
Positions.

## 2026-12-18 — Portfolio total stays a dollar figure

The big Total portfolio number and the icon chips under it no longer say
USDW. The word was wrapping into the large type and covering the chips.
The stat rows underneath still end in USDW.

## 2026-12-18 — Portfolio stats and the rest say USDW

The portfolio rows still said USDG and USDC. Shielded, unshielded, PNL,
equity, and perps equity now end in USDW, and unshielded is one number.
The same name is on the portfolio total, the chart tip, receive amounts,
the desk, and the pool. ETH stays separate. Send still shows USDG, and
the receive hint still says you can send USDG or USDC on Robinhood Chain.

## 2026-12-18 — One currency reads USDW

Amounts that were one currency with no name now end in USDW. That covers
the trade balance, order size, order value, margin, portfolio chip, and
total equity. ETH stays its own chip. Prices and profit lines are unchanged.

## 2026-12-18 — No “needs ETH for gas”, cap line ends “on 2x”

The order form no longer says the wallet needs ETH on Robinhood Chain for
gas. The same claim is gone from send errors, receive errors, the docs, and
the stop-loss note. A failed send now says it was not placed or not sent.
The private size note reads “Capped at $20 margin on 2x.”

## 2026-12-18 — Receive hint names USDG and USDC

The Receive amount box no longer says to log in to see a wallet. Before
login it says to send USDG or USDC on Robinhood Chain. The same line is on
the private Receive window. It does not mention a swap.

## 2026-12-18 — External wallets only for people who already use one

The login window no longer lists Coinbase, OKX, MetaMask, Binance, Rabby,
or Rainbow for a new browser. Those rows show only when this browser already
has an external wallet connected, or has logged in with one before. Everyone
else signs in by email and gets the wallet in the browser. Privy has no user
export on this machine, so the chain addresses cannot be labeled as extension
versus in-browser wallet from here.

## 2026-12-18 — Receive address, USDG on send, Winx fee, Log in

Receive no longer shows External ETH. The amount chip shows the wallet
address once someone is logged in, and the hint says to log in otherwise.
Send shows USDG again. Every "gas only" line is a Winx fee. The header
button says Log in. Checked the public Receive and Send windows locally.
No wallet was connected, so the address chip still reads USDW until login.

## 2026-12-18 — Winks fee, USDW copy, no ETH in Send or Receive

Send and Receive only move USDG, and the screens call it USDW. ETH is no
longer a choice there. A private market open asks the wallet to sign a Winks
fee (a USDG permit, no gas from the user). The relayer pays the ETH, takes
that fee, submits the open, and swaps the fee back to ETH when the quote
still covers it. If the open does not land, the fee is sent back. Relayed
trades pause when the relayer wallet is under 0.0005 ETH. A shield, a send,
and a Private-to-Public move still need the user to pay ETH until those can
be permitted too. Not run with a wallet.

## 2026-12-18 — Header funds, balance row, empty size, 1x uncapped

- The header funds window no longer has a Swap tab. The header button says
  "Send & receive".
- The order form balance is a single total. The caret and the Private / Public
  breakdown are gone.
- A Private order starts with an empty amount instead of $20.
- At 1x there is no margin cap. Above 1x, margin stays capped at $20 and
  leverage still stops at 2x. Checked on the local trade page: Private, empty
  amount, the cap line hidden at 1x and shown at 2x.

## 2026-12-18 — Send can also send ETH

`SendMoney` offers ETH next to USDG. ETH is a Robinhood Chain transfer of what
the wallet already holds, and a little is left behind for gas. USDG still
moves the shortfall from Public first. USDC is still not a choice. The coin
menu was opened on the local trade page. No wallet was connected, so nothing
was sent.

## 2026-12-18 — Portfolio chips are one currency, ETH stays separate

The row under the portfolio total no longer splits USDG and USDC. That money
is one amount with the USDW icon. ETH stays its own chip on All and
Unshielded, and is left out of the USDW figure. Shielded has no ETH chip.

## 2026-12-18 — Receive no longer offers USDC

Receive crypto (`DepositBody`, used by the header and by Portfolio when the
connected wallet is the trading account) now lists only USDG and ETH on
Robinhood Chain. The Ethereum, Arbitrum and BNB Chain USDC sources are gone
from `FUNDING_SOURCES`, and the window starts on USDG. Opened Receive on
the local trade page: the coin menu lists USDG and ETH (Robinhood) only.
No wallet was connected, so no transfer was sent.

## 2026-12-18 — Send only offers USDG

Send no longer asks "How would you like to receive the funds?" and no longer
offers USDC on Arbitrum. `SendMoney` always transfers USDG on Robinhood Chain,
from both the header funds window and Portfolio. If Private is short, the
missing part is still moved over from Public first. The Hyperliquid withdraw
path is gone from this screen. Not signed, and not clicked through in a
connected wallet.

## 2026-12-18 — Gas messages for a one-balance trade no longer mention the move

Before the real-money test of one balance. In `app/hooks/useOneBalance.ts`, the two errors that fire when a trade is short of ETH on Robinhood Chain now call it gas for the trade. They no longer say the ETH is for moving money out of Private, and they no longer say to use Swap.

Checked with live reads, not a signature. The operator wallet `0x7224…a812` has about $10.06 USDG, 0.00197 ETH, and $2.24 USDC on Hyperliquid, with no open position. A $6.10 quote from Private to Public (Layerswap) costs about 9¢, under the stop. A $2.10 quote the other way (Relay) costs about 3¢. Not signed, and no order was placed.

## 2026-12-18 — New handoff for other AI agents

`HANDOFF.md` rewritten for another agent (Grok, Codex): what Winx is, how to
run it, the house rules (event log, no push, rebuild `api/`, mainnet only, gas
wording, never move shielded money, $1 a day), where the code is, the state of
`main` and the open tasks in order. Replaces the outdated 2026-12-10 version.

## 2026-12-18 — Portfolio without Swap; Send asks how to receive; Receive offers three coins

- Portfolio: the Swap button is gone in both modes (Receive and Send stay).
  The navbar's funds window still has its Swap tab.
- Send (`SendMoney`): "How would you like to receive the funds?" with USDG
  and USDC as two buttons above the amount; the amount box no longer has its
  own coin menu. Gas messages now say sending needs ETH on Robinhood Chain,
  not that moving money between sides does.
- Receive (`DepositBody`): three choices, USDG, USDC and ETH (Robinhood).
  Robinhood Chain has no USDC (checked against LI.FI's token list), so USDC
  comes from the network where the wallet holds most of it (Ethereum,
  Arbitrum or BNB Chain; Arbitrum when there is none), shown beside it.
  The Private Receive for email accounts is unchanged (USDG and ETH).

## 2026-12-18 — Trade page shows amounts without a currency name (test)

To test "one balance", Private (USDG) and Public (USDC) should read as one
money. One switch, `SHOW_CURRENCY` in `app/lib/currency-display.ts` (now
false), hides the names; `withCoin(amount, coin)` adds them back when true.
- Order form: Available / Shielded / Total, Order value, Margin required, and
  the Token chip in the amount box (hidden, with its "Token" label).
- Phone order sheet: margin, balance and the limit-order summary.
- Positions panel: balance rows, the Balances asset cell ("Balance") and
  note amounts. Success popup after unshielding.
- Venue toggle: the small USDG / USDC tags and the coin names in its tooltips.
- Status messages that named USDG or USDC.
Unchanged: Portfolio, and the Receive / Send / Swap windows, where the coin
matters.

## 2026-12-16 — Public orders renew a dropped trading approval

A funded wallet got "No Hyperliquid account for this wallet yet". Hyperliquid
had no approved trading key for it, while the browser still held an old one.
Hyperliquid drops a key when the account has no funds, when it expires, or
when another browser approves one with the same name ("Winx").
- `renewingExchange` (lib/hyperliquid/client): on "User or API Wallet … does
  not exist", forget the key, ask the wallet to approve a new one, and send the
  refused action again, once. Used by open, close, cancel and TP/SL.
- The error text no longer calls this a missing account.
- One balance leaves $0.10 in Public when it moves money out, so the account
  keeps funds and the approval.

## 2026-12-16 — One balance across Private and Public

Private money (USDG on Robinhood Chain) and Public money (USDC on Hyperliquid)
now count as one. An order short on its own side moves the missing part over
through LI.FI, waits for it, then places itself. No new token.
- `lib/one-balance.ts`: the rules, as plain functions (what to move, largest
  order, cost estimate, order of steps). Only the shortfall moves, at least
  $6.10 into Public or $1 into Private. Shielded USDG never moves. Public money
  stays put while a cross-margin position leans on it. The order is checked
  before any money moves, and isn't placed if it was edited meanwhile.
- `hooks/useOneBalance.ts` wraps both desks (`money`, `onOpen`). The estimate is
  fitted to quotes from 2026-12-16; a live quote well above it stops the move.
- `lib/moves.ts`, `hooks/useCoinMover.ts`: the Swap window's runner, now shared.
  A sent transfer is saved (localStorage `winx.pendingMove.v1`) and picked up
  after a reload. It then reports arrival; it never places the order by itself.
- The Robinhood Chain guard holds off while a transfer is being signed: it used
  to pull the wallet back between LI.FI's two signatures in Private mode.
- Order form and phone sheet show one Balance that opens to show both sides.
  Portfolio shows the same total in both modes, private positions included.
- Send is one window for both modes (`SendMoney`): USDC on Arbitrum or USDG on
  Robinhood Chain, from the whole balance. Receive in Private offers the same
  sources as Public when the connected wallet is the trading account.
- Public orders no longer ask to switch to Robinhood Chain; they don't need it.
- Off in the demo and on test networks, where each side keeps its own balance.
- Tested with a fake wallet and blocked sends in both directions: order placed,
  refused, cancelled, reverted, refunded, edited midway, page closed midway.
  Not yet run with real money.

## 2026-12-15 — Fix: "Merkle root mismatch" when opening a Private trade

The app keeps a local copy of the vault's note list. Saving or restoring a note
could add it to that list out of order, and the list was then trusted because
its length matched the vault's. Every later open or withdrawal failed.
- `lib/privacy/vaultSync.ts`: a list is used only if it adds up to the vault's
  own root. Otherwise it is rebuilt from the chain, so broken lists repair
  themselves. Retries when a node is a block behind.
- `lib/privacy/notes.ts`: saving or restoring a note no longer touches the list.
- `useTradeDesk.ts`: opens, limit fills and withdrawals prove against the root
  that belongs to their list, so someone else's deposit in between is harmless.
- Vault history is read in 3 requests instead of about 36.
- Checked against the mainnet vault (14 notes): wrong order, an unknown note
  and a list that is too long were all repaired, to the root in the bug report.
  No trade was placed.

## 2026-12-15 — Faster first load, mainly on phones

The trade page waits for all its code and images before it shows, and 1.4 MB
of that was the Private proof code (circomlibjs, snarkjs).
- Proof code is loaded on demand (`loadProver` in `lib/privacy/prove.ts`):
  about 3 s after the desk starts in Private mode, or when private positions or limit
  orders exist. Public-only visitors never download it. Opens, closes and
  limit fills await it before anything timed. The trade page's own JavaScript
  went from 1,832 KB to 354 KB compressed, Portfolio from 1,814 KB to 336 KB.
- `assets/usdg.png` resized from 1000 px to 128 px: 286 KB to 11 KB.
- `vercel.json`: hashed JS/CSS files are cached for a year. A missing file
  under /assets now returns 404 instead of the page's HTML, so a browser can
  never keep HTML in place of a script.
- The USDW notice, with its 310 KB coin video, opens 1.2 s after the page has
  finished loading instead of 1.2 s after it starts.
- Checked on a production build: the same shield proof comes out in the
  browser and in Node.

## 2026-12-15 — Undid the Hyperliquid copy dry run on main

Josiah asked to undo the last push. `main` is back to the code at 1bac480: no
`/api/copy`, no dry run panel on `/ops`, and the Docs and FAQ wording as
before. The undone work (the dry run, the copy plan and the private-total
prototype) is kept on `claude/gracious-banach-8d2268`. To bring it back, revert
this commit; merging that branch again won't do it. The `copy_dry_run` table
stays in the database, unused.

## 2026-12-15 — Private trading ready for every market

On mainnet the Private engine lists only BTC and ETH. The app and price relayer
now handle every market; opening them on chain is one script, run by the
engine's owner (`0xcF47…5F09`). Not run yet.
- `scripts/list-private-markets.mjs`: for each unlisted market, deploys its
  price feed, publishes the live price, checks the oracle reads it back, then
  calls `listMarket`. Shows a plan only, unless given `--send`. New markets
  are listed at **2x**, so the contract enforces the app's leverage cap. The
  $20 margin cap is still only in the app.
- `lib/engine-markets.ts`: the app reads the engine's markets, feeds and max
  leverage once a minute, so a listed market opens in Private by itself. Open
  proofs use the engine's max leverage, not a hard-coded one (the engine
  rejects a mismatch). Unlisted markets say "Not open in Private yet" and
  point to Public, before any wallet prompt.
- `server/mark-sources.ts`: one list of all 19 price sources, shared by the
  relayer and the script. Prices with a bid/ask gap over 2% are refused. TTEQ
  (48% gap today) is therefore skipped.
- Fix: without `VITE_CHAIN_ID` / `VITE_RPC_URL`, the price relayer, the stop
  watcher and the app's RPC fell back to the wrong network. They now default
  to mainnet.
- Rebuilt the committed `api/` bundles. `sync-mark.js` and `timed-tx.js` still
  held code from before the mainnet switch (old network and feed defaults).
  Run `node scripts/bundle-api.mjs` and commit `api/` after any server change.
- Checked on a local fork of mainnet: 16 markets listed, then a SOL long and a
  TSLA short shielded, opened and closed with real proofs; 10x refused.
- Open risk: profits are paid from the vault's USDG (40.66 today, which
  includes users' own deposits). The pool holds almost nothing.

## 2026-12-15 — Faucet and testnet marked as retired

Winx runs on mainnet only. Nothing was removed and no behaviour changed; the
old code now carries descriptions.
- Marked RETIRED: the faucet popup, server route and styles, the testnet price
  feeds, the testnet ETH → USDW pool, and the testnet block in `.env.example`.
- Marked "legacy name, still in use on mainnet": `server/faucet-key.ts` (the
  relayer key for price updates, closes and limit orders), `robinhoodTestnet`
  in `lib/config.ts` (the mainnet chain Private trades on) and `faucetPlugin`
  in `vite.config.ts` (serves every /api route in dev).

## 2026-12-15 — Live /ops could not read the desk

The page called `/api/desk`, and production answered with the site HTML.
Vercel only serves the JavaScript bundles that are committed in `api/`, and
`api/desk.js` had not been committed. The bundle is now included, the same way
as the other API routes. A failed read no longer also says "Reading the desk…".

## 2026-12-15 — /ops opens only for one connected wallet

The sign-in screen is gone. `/ops` renders the desk when the connected wallet
is `0x7224710300f8c18b2ed4928f43d6664ba613a812`, and the same 404 as any
unknown URL otherwise. `GET /api/desk` answers only when that address is
named on the request. `DESK_ADMINS` is no longer used.

## 2026-12-14 — Operator page for trades, live users, and the pool

A private page at `/ops`, not linked from the site. It stays locked until a
wallet in `DESK_ADMINS` (server-only, comma-separated) signs a 12-hour message.
- Trades: private opens and closes are read from the engine on Robinhood Chain.
  Public fills are counted when a Winx session reports a Hyperliquid fill whose
  client order id starts with WIN. The server checks the fill with Hyperliquid
  and stores the fill id, kind, market and time. The wallet is not stored.
- People on the site: each browser sends a random id every 20 seconds. The page
  shows how many were seen in the last 45 seconds, and how many of those have a
  wallet connected. No wallet address is stored.
- Pool: house balance, fees, seized margin, vault reserve, traders' collateral,
  and open interest. "Left to pay winners" is the pool's token balance plus the
  vault reserve. The page says to increase the pool when that is below the
  one-sided book or under 1 USDG, and that it is thin when what's left is
  under twice the book or under 1,000 USDG. Private orders stay capped at $20
  and 2x until that cap is changed in the app.
- Counts live in memory on a single server. With `SUPABASE_CONNECTION_STRING`
  they are stored in `desk_presence` and `desk_trades` so they survive restarts.
- `GET /api/desk` requires the signed session. `POST /api/desk` takes a
  presence beat, a fill report, or a sign-in.

## 2026-12-14 — Portfolio ETH chip shows its dollar value

The ETH chip under Total Portfolio now reads "0.002472 / $3.65": the amount
followed by its value at the ETH mark (dimmed). Nothing is added while the
amount or the ETH price isn't known yet.

## 2026-12-14 — External wallets: no signature prompt on every visit

Every page load asked the connected wallet (OKX, Rabby, …) to sign again: the
private-notes backup derives its AES key from a wallet signature and kept it
only in memory.
- `lib/privacy/backup.ts`: the derived key is saved in this browser
  (localStorage `winx.backupKey.v1:<address>:<scope>`) and reused on later
  visits; the wallet signs once per wallet and scope. The notes it protects
  already live in this browser's localStorage, so this adds no new exposure.
- Unchanged: the Privy sign-in session (kept by Privy between visits), the
  Hyperliquid trading key (already stored after the first approval), and the
  signature on each backup upload after notes change.
## 2026-12-14 — Public (Hyperliquid) trades are never shown as shielded

The Hyperliquid desk reported the account value as `shieldedBal`, so Public
money showed up as "Shielded" across the app.
- `useHyperliquidDesk`: `shieldedBal` 0, `shieldedDisplay` "0.00".
- Portfolio, Public mode: Shielded = 0; Unshielded and All = Hyperliquid
  account value (positions included) + Robinhood wallet USDG + ETH; the
  Unshielded row reads "X USDC · Y USDG". Hyperliquid USDC is read the same
  way in both modes (`hlBalances`).
- Order form, Public: "Private: Off · Public", no Proof row, no
  Shielded/Total balance menu (falls back to Available).
- Positions panel, Public: no Notes tab, "No positions yet", Balances shows
  USDC available on Hyperliquid with "—" for Shielded and no Unshield.
- Footer, Public: "Public · Hyperliquid" instead of "Private settlement".
- Portfolio, Public: no Notes tab; empty positions read "No positions yet."

## 2026-12-14 — Portfolio chips follow the All / Shielded / Unshielded tab

Under Total Portfolio, the currency chips now match the selected tab:
- All: USDG, USDC and ETH (unchanged).
- Shielded: USDG only.
- Unshielded: USDC only.
Separators are drawn only between the chips shown. Values are unchanged.

## 2026-12-14 — Highest-leverage Hyperliquid exchange per market

Each market now trades on the live, USDC-margined Hyperliquid exchange that
offers the most leverage (surveyed every HIP-3 exchange on 2026-12-14).
- Crypto: no third-party exchange lists BTC, ETH, SOL, etc. live, so they
  stay on Hyperliquid main (BTC 40x, ETH 25x, SOL/XRP 20x, …).
- Stocks: added the "io" exchange. NVDA, AAPL, GOOGL, META now trade there at
  25x (trade.xyz: NVDA 10x, others 20x). AAPL/GOOGL/META are isolated-only
  there and have thinner books (~$0.1–0.5M/day vs ~$13–16M on xyz).
- ANT stays on xyz (10x): io:ANTH offers 15x but quotes a different unit
  (~2,059 vs ~117), which would not match Winx's ANT price.
- `hlCoinsFor(market)` lists every coin that counts as a market (best first);
  older xyz positions still show, close and take TP/SL by their own coin.
## 2026-12-14 — Venue toggle reads Private / Public

The toggle's second option said "Hyperliquid"; it now says **Public** (still
USDC, still Hyperliquid underneath). Its tooltip names Hyperliquid.

## 2026-12-14 — Hyperliquid mode trades stocks and Anthropic via trade.xyz

Hyperliquid's main exchange has no stocks, so in Hyperliquid mode ANT, NVDA,
GOOGL, SPCX, AAPL, META, TSLA and COIN were price-only. They now trade on
trade.xyz ("xyz"), a third-party (HIP-3) exchange on Hyperliquid with USDC
margin and the deepest liquidity for these (e.g. xyz:ANT ~$100M/day).
- `client.ts`: `HL_EXTRA_DEXES = ["xyz"]`; `loadHlAssets` loads its markets
  with asset id 100000 + dexIndex x 10000 + index; `hlCoinFor` maps stocks
  to "xyz:SYMBOL"; `hlDexOf`; `onlyIsolated` kept (Winx trades isolated).
- `account.ts`: the poll also reads xyz positions, open orders and mids and
  merges them; balances stay the main account's (unified accounts share USDC).
- `useHyperliquidMid`: price feed includes xyz mids, so positions mark at the
  price they trade at.
- Max leverage (from Hyperliquid): ANT 10x, NVDA 10x, COIN 10x (isolated
  only), GOOGL/SPCX/AAPL/META/TSLA 20x. TTEQ has no Hyperliquid market.
- Accounts not in Unified Account mode may need it on to margin xyz markets.

## 2026-12-14 — Markets leverage follows Hyperliquid in Hyperliquid mode

In Hyperliquid mode the Markets page and the market picker showed Winx's own
listed leverage (BTC 50x) while Hyperliquid allows BTC 40x.
- `useListedLeverage()` now takes the market: in Hyperliquid mode it shows
  Hyperliquid's max for that coin (from `loadHlAssets`, cached), and no badge
  for markets Hyperliquid doesn't list (stocks). Private mode is unchanged
  (Winx listing, capped at 2x while USDG is capped).

## 2026-12-13 — Private orders: reserve less ETH for gas on Robinhood Chain

A wallet with 0.000143 ETH on Robinhood Chain got "needs ETH for gas": before
signing, wallets check gas cap x maxFeePerGas, and the app asked for a 0.05
gwei tip on top of 2x base (about 0.09 gwei), so an order reserved ~0.00018 ETH.
- `mainnetCallFees`: tip 0.001 gwei (Robinhood Chain is Arbitrum Nitro, which
  charges the base fee only), cap still 2x base. ~0.041 gwei at today's base.
- `APPROVE_GAS` 400k → 100k (a USDG approve uses ~50k).
- An order now reserves ~0.00007 ETH instead of ~0.00018. Actual spend is
  gas used x base fee, far less.
- Message now says the ETH must be on Robinhood Chain, about how much, and
  that ETH on Ethereum or Arbitrum doesn't count. Order form hint likewise.

## 2026-12-13 — Swap out of Hyperliquid: sign on the confirmed network

Message 1 (Relay's NonceMapping, signed on Ethereum) still failed with
"Invalid parameters": the wallet was not actually on Ethereum when asked.
- CoinSwap now signs through the wallet's own provider: `eth_chainId`, then
  `wallet_switchEthereumChain` to the message's network, checks it really
  moved, then `eth_signTypedData_v4` with LI.FI's own EIP712Domain types.
- If the wallet stays on another network, the error says which one.

## 2026-12-13 — Fix: "Invalid parameters" when swapping out of Hyperliquid

Signing LI.FI's messages failed in the wallet with "Invalid parameters were
provided to the RPC method".
- `messagesToSign` now hands the wallet only the fields each EIP-712 type
  declares. LI.FI's Hyperliquid SendAsset message also carries `type` and
  `signatureChainId`, which wallets such as OKX reject. The hash, and so the
  signature, is unchanged; LI.FI still gets its step back untouched.
- `EIP712Domain` is left for viem to derive from the domain.
- The wallet is switched to each message's network (Ethereum, then Arbitrum)
  with a visible step, and a failure names which message it was.

## 2026-12-13 — Three currencies: Robinhood ETH, USDG, Hyperliquid USDC

Every Deposit, Withdraw and Swap screen now deals only in ETH (Robinhood
Chain), USDG (Robinhood Chain, Private trading) and USDC (Hyperliquid).
- New `lib/coin-swap.ts` + `components/trade/CoinSwap.tsx`: one Swap screen,
  used by both the Hyperliquid and the Private funds windows, for any pair of
  the three, routed by LI.FI:
  - From Robinhood ETH/USDG: one Robinhood Chain transaction (USDG approval
    first, exact amount). Status by tx hash.
  - From Hyperliquid USDC: `executionType=message`. The wallet signs each of
    LI.FI's EIP-712 entries on its own network (Relay nonce on Ethereum,
    Hyperliquid SendAsset on Arbitrum), then the unchanged step plus
    signatures is POSTed to `/v1/advanced/relay`; status by `taskId`. No gas.
  - Checked live quotes for all six pairs (Relay, SushiSwap, Nordstern).
  - Into Hyperliquid needs about $6 or more; Robinhood ETH is needed for gas.
- Replaced the Hyperliquid spot swap (USDC ↔ HYPE/BTC/ETH/SOL) and the
  Private Winx-pool swap (ETH → USDG) with CoinSwap.
- Hyperliquid Deposit sources trimmed to USDG and ETH on Robinhood Chain, and
  USDC on Ethereum, Arbitrum and BNB Chain (no USDT, BNB or other-chain ETH).
- Note: CoinSwap uses real USDG on Robinhood Chain mainnet (4663). A build
  whose private engine runs on testnet (VITE_CHAIN_ID=46630, testnet USDW)
  trades a different token than the one the swap delivers.
## 2026-12-13 — Portfolio chips: USDG, USDC and ETH in both venues

The chips under Total Portfolio showed USDG and ETH on Private, and USDG,
USDC and ETH on Hyperliquid. Now both venues show all three:
- USDG: Private shows the venue's USDG (by the All / Shielded / Unshielded
  tab); Hyperliquid shows the wallet's USDG on Robinhood Chain (0.00 when no
  wallet is connected, instead of a stuck "…").
- USDC: the Hyperliquid account value. On Private it is read straight from
  Hyperliquid (`useHlAccount` + `hlBalances`) for the connected wallet.
- ETH: unchanged.
The Total Portfolio figure itself is unchanged (it does not add the
Hyperliquid USDC on Private).

## 2026-12-13 — Funds windows: USDC on Hyperliquid, USDG on Private

Deposit, Withdraw and Swap now each centre on one currency per venue.
- Hyperliquid (`HlFundsModal`): Deposit lands USDC in the Hyperliquid account
  (from USDG/ETH on Robinhood, USDC/USDT/ETH on Ethereum, USDC/ETH on
  Arbitrum, USDC/USDT/BNB on BNB Chain); Withdraw sends USDC to Arbitrum; Swap
  is USDC ↔ HYPE / BTC / ETH / SOL on Hyperliquid spot. Removed the unreachable
  Winx-pool (ETH → USDW) leg from this Swap.
- Private (`PortfolioCashModal`): Deposit USDG (or ETH for gas), Withdraw
  USDG, Swap ETH → USDG through the Winx pool. Fix: the swap listed "USDG"
  but checked for "USDW", so the pool swap could never be enabled. Labels now
  name the configured Robinhood chain instead of "Robinhood testnet".

## 2026-12-13 — Venue switch without a reload

The Private / Hyperliquid toggle used to reload the page. It now applies at once.
- `lib/venue.ts` is a live store: `useVenue()` in components (re-renders on a
  switch), `getVenue()` / `isHlVenue()` in plain code, `setVenue()` saves the
  choice (localStorage `winx.venue`) and notifies. `VENUE` / `HL_VENUE`
  constants are gone. `VITE_VENUE` still sets the default.
- Wallet setup serves both venues from the start: wagmi and Privy already list
  every chain both use; Privy's default chain is fixed at startup from the
  build default. The Robinhood chain guard, the wrong-network pill and the
  sign-in chain follow the live venue.
- Header, Portfolio, order form, phone sheet, market leverage badges
  (`useListedLeverage`), settlement marks and both desks re-read it.
- No stale state: a switch closes the other venue's money windows, resets the
  order form to that venue's starting leverage and size, clears typed
  limit/TP/SL prices, status and fill cards, and the pay token follows the
  collateral.
- Private upkeep (server stops, heartbeats, fired-stop payouts) now runs while
  any private position is open, even with Hyperliquid on screen, so switching
  never leaves private TP/SL unwatched.

## 2026-12-13 — Private / Hyperliquid toggle

The venue was fixed at build time (`VITE_VENUE`). Now the user picks it.
- New `VenueToggle` at the top of the order form (desktop) and the phone
  order sheet: **Private · USDG** (Winx pool, ZK, $20 margin / 2x cap) or
  **Hyperliquid · USDC** (Hyperliquid's liquidity, no size cap beyond the
  account, up to each market's max leverage from Hyperliquid's API; public).
- `lib/venue.ts`: the choice is saved in localStorage (`winx.venue`) and
  `setVenue()` reloads the page, because wallet setup, chains and the desks
  read `VENUE` once at load. `VITE_VENUE` is now only the default.
- Leverage above Hyperliquid's per-market max (e.g. 240x) is not possible;
  Hyperliquid margin is USDC (USDG converts to USDC through Deposit).

## 2026-12-11 — Trade header on phones: one row, no Docs or Deposit icon

On phones (640px and narrower) the trade header wrapped onto two rows: an
older wrap rule further up `app/app.css` won over the Figma phone header.
The phone header now forces one row (`flex-wrap: nowrap`, actions sized to
their content and pushed right). The phone-only Docs link is removed from
`TradeHeader.tsx`, and the Deposit button is hidden on phones; Portfolio
and the order form still open the deposit window. Checked at 412px: one
56px row with the logo, Connect wallet and the settings gear.

## 2026-12-11 — Landing coin is a real 3D object

The USDW coin on the landing page was a flat picture. It is now built like
the Figma "Winx coin" (1259:218627): a front face (Winx mark) and a back face
("$USDW") 28px apart, with 19 gear-shaped slices between them for the toothed
edge. All layers come from Figma (`public/landing/coin/`), and the face
gradients are CSS.
- Motion matches Figma: a full turn on Y every 2s (linear), X tilts
  8 → 13 → 4 → 8°, Z holds at -7°.
- With reduced motion it holds still at the Figma resting angle.
- Sized at 395px, shrinking to 70% of the screen width on phones.
- The old flat `winx-coin.webp` is deleted.

Checked in the browser at 1440: front, back and edge all render, and no images
are missing. Not checked: Safari, reduced motion.

## 2026-12-11 — New landing page from Figma (stock tokens)

`/` now renders `StockLanding` (`app/components/landing/StockLanding.tsx` +
`stock-landing.css`), built from Figma section 1259:211373. The old
`LandingPage` is kept in the repo but no longer routed.
- Sections: hero, How it works (4 cards), desk + markets, 5-step
  "what the chain sees" tabs, USDW coin, desktop/mobile, CTA, footer.
- Every Lorem ipsum and repeated placeholder heading replaced with Winx copy.
  The copy follows the docs page: size, side and margin stay hidden; marks are public.
- Images in `public/landing/`: hero desk + glow, desk preview, violet
  spotlight, CTA glow.
- How it works: cards 1 and 2 are live markup with the real Figma SVGs
  (`public/landing/icons/`). The wallet → Winx connector line sits vertically
  centred. Cards 3 and 4 are cut straight from the Figma render
  (`card-markets.webp`, `card-order.webp`), so the masks and fades match
  exactly. The BTC-PERP chip is part of the card 4 image.
  The art is sized in em off the card width, so it scales on phones.
- Markets marquee reads the market list from `app/lib/config.ts`.
- Footer links go only to pages that exist. Figma's Telegram, Contact, Terms,
  Privacy, Stats and other links were left out because they have no destination yet.

Checked in the browser at 1440 and 375 wide: no console errors from the page,
cards measure 471×439, step tabs switch. Not checked: Safari.

## 2026-12-11 — Private TP/SL fires with the tab closed

Take profit and stop loss on the private engine used to live only in the browser. Closing the tab meant nothing fired.
- `POST /api/stops` stores a position's stop prices and close secret after the wallet signs for it. The file is `.data/stops.json` (gitignored). The server can see those prices and that secret; the book still cannot.
- While the tab is open it heartbeats every 8s, and the server leaves the close to the tab for 45s after the last heartbeat.
- After that, `server/stops-watch.ts` polls the live mark, pushes the settlement price if the stop is through, proves the close, and sends it on the existing relayer.
- A payout note is held until the wallet signs once to pick it up. With no payout, reopening the tab just drops the closed position.
- The order form says this for the private venue. On Hyperliquid the same control is a trigger order, which already fires with the tab closed.

Not checked against a live position: a real stop crossing, the proof, and the timed close. Checked: the hit rule, a signed register and a rejected signature, and the order form on the trade page (Hyperliquid copy, with TP/SL turned on).

## 2026-12-10 — Swap ETH to USDW; USDW icon on Portfolio

Portfolio on Hyperliquid showed USDC, ETH and BTC, with no way to receive USDW.
- Portfolio chips: a USDW chip with `/assets/usdw.svg` (16px, same as ETH and BTC)
  shows the wallet's USDW on Robinhood testnet. Shielded hides it, same as ETH,
  because that balance sits in the wallet. The USDC chip is unchanged.
- Swap (Hyperliquid funds window and the private cash window): picking USDW
  swaps ETH → USDW through the Winx pool (`addresses.swap` on Robinhood
  testnet). `quote(uint256)` sets the receive amount; `swap()` is payable.
  The wallet switches to Robinhood testnet. A little ETH is left for gas.
  The pool does not swap USDW back to ETH. Other Hyperliquid spot pairs are unchanged.

## 2026-12-10 — Portfolio Deposit / Withdraw / Swap work; dev port 5174

Portfolio's buttons still opened the old testnet USDW cash window.
- On Hyperliquid, Deposit, Withdraw and Swap now open the real funds window
  (`HlFundsModal`) on the matching tab. `openHlFunds(tab)` takes the tab;
  the order form's deposit prompt passes none (Deposit).
- New **Swap** tab: swaps USDC ↔ HYPE, BTC (UBTC), ETH (UETH) or SOL (USOL)
  on Hyperliquid's own spot markets, inside the user's account. Market order
  (IOC, 1% price limit), signed with the existing trading key (one wallet
  approval the first time if none). Buying never spends more than the USDC
  entered. Live price every 5 s; $10 minimum; fee estimate 0.07%.
- Fix: pages stay mounted (hidden) after a visit, so every visited page's
  header opened its own copy of the window, stacked, and the token menus
  didn't work. Only the header on screen answers now.
- Portfolio's gear opens the same Settings menu as the header
  (`SettingsMenu` takes a `className`).
- `vite.config.ts`: dev server port 5174 with `strictPort` (fails instead of
  moving to another port). `.claude/launch.json` "winx-dev" uses 5174.

Checked in the browser (signed out): each button opens its tab, one window
only, Swap shows a live quote (20 USDC ≈ 0.3187 HYPE), token menu opens,
gear menu opens. Not checked: a real swap with funds.

## 2026-12-10 — Deposit networks trimmed to four

At the user's request Deposit offers only Robinhood Chain, Ethereum,
Arbitrum and BNB Chain. Base, Optimism and Polygon are removed from
`FUNDING_SOURCES` and `FUNDING_CHAINS` (`app/lib/venue.ts`). Sign-in and
Privy's default network are pinned to Arbitrum (`SIGN_IN_CHAIN`) instead of
the first funding network, since not every wallet knows Robinhood Chain
yet. Window and order-form wording name the four networks.

Checked: the token list shows only those four networks' tokens; typecheck
clean.

## 2026-12-10 — Deposit from Robinhood Chain

Most users hold funds on Robinhood Chain, which Deposit didn't offer.
- `app/lib/venue.ts`: Robinhood Chain **mainnet** (chain 4663, RPC
  rpc.mainnet.chain.robinhood.com, explorer robin.etherscan.io) added first
  to the funding networks (wagmi and Privy know it too). Separate from the
  testnet the private engine uses.
- `app/lib/hyperliquid/funding.ts`: Robinhood Chain USDG
  (`0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`, 6 decimals) and ETH, listed
  first. Routed by LI.FI through Relay straight into Hyperliquid perp USDC.
  The other token there named "Paxos USDG" (`0x0A3B…954F`) has no route, so
  it's left out. Robinhood Chain has no USDC.
- Order form: when a signed-in Hyperliquid account has nothing deposited, a
  "Deposit to start trading — from Robinhood Chain or any network" button
  appears under Available and opens the Deposit window (`openHlFunds`
  event; the header owns the window). Desk flag `needsDeposit`.
- Deposit window: lists the networks (Robinhood first) even before a wallet
  is connected, instead of "Loading…".

Checked: Robinhood Chain balances read over its RPC; live quotes 10 USDG ->
9.95 USDC and 0.005 ETH -> 7.47 USDC, ~1 s each; the window lists Robinhood
first; typecheck clean. Not checked: a real deposit from Robinhood Chain,
and the prompt with a signed-in empty account.

## 2026-12-10 — Side and leverage on every position row

Positions tables (trade page `PositionsPanel.tsx`, `PortfolioPage.tsx`) now
show "Long 20x" / "Short 15x" beside the pair, green or red, so separate
trades on one coin can be told apart. Checked with the demo account.

## 2026-12-10 — Separate trades on Hyperliquid

Hyperliquid keeps one position per coin per account and merges new trades
into it. Winx now tracks each trade on its own.
- New `app/lib/hyperliquid/lots.ts`. Every Winx order carries a client
  order id (cloid): "WIN" | kind (open, close, tp, sl) | 10-byte trade id |
  2-byte nonce. Trades are rebuilt from the account's fill history since the
  position last started from flat, then matched to the live size (missing
  history becomes one "untracked" trade at the entry that keeps the
  average right). Orders placed outside Winx each become their own trade.
  Open orders' oid -> trade is remembered so triggered TP/SLs still match.
- `account.ts` also fetches `userFills` (newest 2000) when a position changes
  or every 30 s.
- `useHyperliquidDesk.ts`: one row per trade (own entry, size, margin share,
  TP/SL). Close sends a reduce-only order for that trade's size only (the
  coin's last trade closes everything) and cancels that trade's TP/SL. TP/SL
  edits replace only that trade's triggers, sized to it. TP/SL at open are
  tagged to the new trade.
- Guards: opening the opposite side of a coin you hold is refused (it would
  close the existing trade), and so is a different leverage (Hyperliquid has
  one leverage per coin).

Checked: rebuild logic with sample fills (two longs; close first; TP on the
second; partly missing history); the cloid round-trips; the trade page loads
cleanly. Not checked: real orders. Closing an "untracked" or outside-Winx
trade reduces the oldest tracked trade in the rebuilt list.

## 2026-12-10 — Read unified-account balances; USDC on Portfolio

- Found the user's first deposit (9 USDC from Arbitrum via Winx Deposit)
  as 7.7775 USDC in the account's **spot** balance. The account is a
  Hyperliquid "unified account", which keeps USDC in spot and uses it as
  margin, so the perps balance (all Winx read) showed 0. Hyperliquid took
  $1 for the first transfer into a new account; the bridge ~$0.22.
- `app/lib/hyperliquid/account.ts`: also polls `spotClearinghouseState`;
  new `hlBalances()` = perps withdrawable + spot USDC available (available)
  and perps account value + spot USDC total (value). Used by the desk and
  the Withdraw tab.
- Deposit window: on a never-funded account it notes the $1 opening fee and
  takes it out of "You receive" and the minimum check.
- Portfolio: on the Hyperliquid venue the first chip under the total shows
  the Hyperliquid USDC with a USDC icon (`public/assets/usdc.svg`) instead
  of USDW.

Checked: with this account's live numbers `hlBalances` gives 7.7775
available; Portfolio renders with the USDC chip. Not checked: whether a
unified account's perps value double-counts spot once a position is open,
and a withdrawal from a unified account.

## 2026-12-10 — Deposit from any network, withdraw, and the user's own wallet

**Deposit (any network, standard).** New `app/lib/hyperliquid/funding.ts` and
`app/components/trade/HlFundsModal.tsx`. The header's Faucet slot becomes
**Deposit** on the Hyperliquid venue.
- Sources: USDC, USDT and the native coin on Arbitrum, Base, Ethereum,
  Optimism, Polygon and BNB Chain (addresses checked against LI.FI's list).
  Balances are read straight from each network.
- Routing: LI.FI (`li.quest`, no API key), destination HyperCore perp USDC
  (LI.FI chain 1337), recipient = the user's own address. Fastest route;
  usually Relay, about 1 second and roughly 0.25-0.5% in fees.
- Flow: switch network, fresh quote, ERC-20 approval for the exact amount
  (Ethereum USDT reset to 0 first), send, wait for the receipt, then poll
  LI.FI's status until it lands, then refresh the balance.
- Guards: minimum ~$6 received (Hyperliquid loses deposits under 5 USDC);
  blocks when there isn't enough native coin for gas.
- Relay's own API was rejected: its current quote endpoint needs an API key.

**Withdraw.** `withdraw3` signed by the user's wallet; USDC to the same
address on Arbitrum, Hyperliquid's flat $1 fee.

**Wallet.** On the Hyperliquid venue Winx now trades with the wallet the
user connects (OKX, MetaMask…), not a Privy embedded wallet
(`isDirectWallet` returns true there; `app/lib/venue.ts`). Email logins
still use the embedded wallet. The Robinhood-chain guard, the "Switch to RH
testnet" button and the forced network switch at sign-in are off on this
venue. wagmi and Privy now know the six funding networks.

Checked: balances for all 15 sources load in ~0.7 s, LI.FI quotes for Base
and Arbitrum USDC, the Deposit window opens. Not checked: a real deposit or
withdrawal (needs a signed-in wallet with funds).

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
