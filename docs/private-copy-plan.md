# Plan: Private trades copied to Hyperliquid

Decided by Josiah on 2026-12-15. Step 1, the dry run, is built. The rest is not.

**In one line:** users trade on Robinhood Chain in USDG. Winx's server opens
the same trade on Winx's own Hyperliquid account, so Hyperliquid's traders are
the other side and Winx isn't betting against its users.

**What Private then means:** Winx's server sees every trade. The contract still
hides side and size from the public, but Winx's Hyperliquid account is public,
so with few users people can guess. The site has to say so plainly.

**Hard limit:** Winx spends at most $1 a day.

## How a trade goes

1. Anna's app makes the proof as today, and sends it to Winx's server with the
   trade's details.
2. The server checks the details against the sealed position in the proof. A
   false side or size doesn't match and is refused.
3. It checks the limits below, then copies the trade to Hyperliquid.
4. Only once the copy has filled does it send Anna's trade to the engine. If
   that fails, it undoes the copy.
5. When her position closes, by her, a stop or a wipe-out, the server sees it
   on chain and removes the copy.

One Hyperliquid position per market holds the net of everyone's trades. Changes
under Hyperliquid's $10 minimum wait until they add up.

## Blockers found in today's contracts

| # | Problem | Fix |
|---|---|---|
| 1 | Anyone can open a position straight on the engine, skipping the server. Winx would owe winnings with no copy. | New engine where only Winx's server may submit an open |
| 2 | Losing traders' money stays in the vault. `withdrawPool` only returns what Winx deposited, so Winx couldn't move those losses to Hyperliquid to cover the copy's matching loss. | New engine function that moves surplus to the PnL pool |
| 3 | A price stays valid for 300 seconds. Someone can wait for the market to move, then trade at the old price. | Shorter limit, and take the price from Hyperliquid, where the copy trades |

Replacing the engine keeps the vault, deposits and proofs. The engine's owner
(`0xcF47…5F09`) has to do it. Positions opened on the old engine must be closed
first: 2 were open on 2026-12-15 (6 opened, 4 closed).

Fix 2 gives the owner a way to move vault money, and the owner can already
replace the engine. Users trust the owner either way; say so on the site.

## Cost per $40 trade

| | Estimate |
|---|---|
| Hyperliquid fee, in and out (0.045% each) | $0.036 |
| Robinhood Chain gas for opening, closing and prices | about $0.045 |
| **Total** | **about $0.08** |

So $1 covers about **12 trades a day**. Beyond that, traders have to pay, for
example $0.10 a trade collected with the deposit. The server counts what it
spends and stops new Private trades when the day reaches $1.

Gas was measured on a local copy of mainnet with ETH at $1,383, and may be
higher on the real chain. Moving money between chains and Hyperliquid's funding
payments come on top. Both are small but vary.

## Money Winx has to park

This isn't spent, but it is at risk if something breaks. For at most 10 open
trades of $40:

- **$100 on Hyperliquid** as margin. If all 10 are on the same side, it survives
  about a 24% move against the copy before a top-up.
- **$50 in the vault**, so winners are paid right away. It covers about a 12%
  move if everyone wins at once.

## Limits built in from the start

- At most 10 open trades, $20 margin and 2x each, BTC and ETH only.
- No copy, no trade. If Hyperliquid is down, new Private trades stop.
- Refuse if the price moved more than 0.2% between the proof and the copy.
- Every minute, compare the copies with the open positions and fix differences.
- If the two still don't match, stop new trades and alert the operator on /ops.

The $1 is a limit on planned spending. A crash, a hack or a large price gap
could still cost more than that, up to the money parked.

## Steps

1. **Dry run (no money, no owner needed).** Build the server side with copying
   switched off. It records what it would have copied, at real prices, on /ops.
2. **New engine.** Blockers 1 to 3, tested on a local copy of mainnet. The owner
   closes out the old engine and deploys it.
3. **Small launch.** $150 parked, the limits above, a wallet key that can trade
   on Hyperliquid but not withdraw.
4. **Grow.** More trades, then more markets, once a month runs clean.

Before step 3: an outside review of the contract change, and legal advice on
running this.

Needs: the database already used for backups, and something that runs every
minute. Vercel only runs code when somebody calls it, so a free scheduled job
has to do that.
