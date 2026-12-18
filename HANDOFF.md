# Winx Perp: handoff for another AI agent (2026-12-18)

Read all of this before changing anything. It replaces the 2026-12-10 handoff.

## What Winx is

A perpetual-futures trading site with two modes, switched by a toggle at the top of the order form:

| Mode | Where trades go | Money | Visible to others? |
|---|---|---|---|
| **Private** | Winx's own engine on Robinhood Chain **mainnet** (chain 4663), with zero-knowledge proofs | **USDG** in the user's wallet, or shielded in the vault | Amounts and positions hidden; deposits and withdrawals are public |
| **Public** | The user's own **Hyperliquid** mainnet account | **USDC** on Hyperliquid | Public |

The two balances count as **one** ("one balance"): when an order is short on its own side, the app moves only the missing part over through LI.FI, then places the order.

## Run it

| | |
|---|---|
| Repo | `C:\Users\josia\Documents\GitHub\winx`, branch **`main`** |
| Install | `pnpm install` (the global pnpm, v12). Don't use `npx pnpm@10`: it wants to wipe `node_modules` |
| Dev server | `pnpm dev`, then http://localhost:5174 (fixed port) |
| Build | `pnpm build && node scripts/bundle-api.mjs` (this is what Vercel runs) |
| Live site | https://winx.trading, deployed by Vercel on every push to `main` |
| Typecheck | `npx tsc --noEmit -p .` |

## Rules you must follow

1. **Log every change in `EVENT_LOG.md`**, newest entry at the top (required by `CLAUDE.md`). Say what changed, where, and what was or wasn't tested.
2. **Don't push to GitHub** unless the owner asks. Pushing `main` deploys the live site. Commit locally.
3. **Rebuild `api/` after any change under `server/`**: run `node scripts/bundle-api.mjs` and commit the changed `api/*.js`. Vercel serves those committed bundles.
4. **Mainnet only.** Don't suggest test networks or test tokens. The faucet is retired, and its code is kept with "RETIRED" comments; don't remove it and don't mention it to the owner.
   - **Exception:** `server/faucet-key.ts` (`loadFaucetPrivateKey`, setting `FAUCET_PRIVATE_KEY`) is still used on mainnet as the **relayer key**: price updates (`server/sync-mark.ts`), timed closes and limit fills (`server/timed-tx.ts`). Never delete it or the Vercel setting.
5. **Gas wording:** when a message says ETH is needed, call it gas **for the trade** (or for the send), never for moving or swapping money between Private and Public. The swap must stay invisible.
6. **Never move shielded USDG automatically.** Unshielding is public and undoes the privacy.
7. **Winx's own spending must stay under $1 a day**: relayer gas, paid services, any money Winx puts up. Users pay their own move and trade costs, and must see them first.
8. **Private limits for now:** $20 margin per order, 2x leverage (`app/lib/usdg-cap.ts`). Don't loosen without the owner.
9. **Secrets:** never put a private key or the Privy app secret in code, chat or a `VITE_` variable. `VITE_` values ship to the browser.
10. **Money tests need the owner.** You can't sign with their wallet. Test with quotes, fakes and a local build, and say plainly what wasn't tested with real money.
11. Write user-facing text in plain English, short sentences, no jargon.

## Where things are

| Area | Files |
|---|---|
| Mode toggle (live, no reload) | `app/lib/venue.ts` (`useVenue`, `getVenue`, `setVenue`), `app/components/trade/VenueToggle.tsx` |
| Private desk | `app/hooks/useTradeDesk.ts`, proofs in `app/lib/privacy/` (proof code loads on demand: `loadProver`) |
| Public desk | `app/hooks/useHyperliquidDesk.ts`, `app/lib/hyperliquid/` |
| One balance | `app/lib/one-balance.ts` (rules, plain functions), `app/hooks/useOneBalance.ts` (`ONE_BALANCE` flag, wraps both desks), `app/lib/moves.ts`, `app/hooks/useCoinMover.ts` |
| LI.FI routes between USDG, USDC and ETH | `app/lib/coin-swap.ts`. Leaving Hyperliquid = sign LI.FI's EIP-712 messages on each message's own network, then POST to `/v1/advanced/relay` |
| Receive / Send / Swap windows | `app/components/trade/HlFundsModal.tsx` (`DepositBody` = Receive), `app/components/trade/SendMoney.tsx`, `app/components/trade/CoinSwap.tsx`, `app/components/portfolio/PortfolioCashModal.tsx` |
| Currency names on the trade page | `app/lib/currency-display.ts`: `SHOW_CURRENCY = false` hides USDG/USDC next to amounts (a test); set `true` to show them |
| Contracts (separate repo) | `C:\Users\josia\Documents\GitHub\winx-contracts` (public on GitHub as `Winx-Perp/contracts`) |
| Ops page | `/ops`, only for the operator wallet (`app/lib/desk-operator.ts`) |

Key mainnet addresses (Robinhood Chain 4663): engine `0xd68542f7adA32875Da19699707f35E546f44A579`, vault `0xBb15002623e2986b4B8A3483E6C9ceb3f10680CF`, USDG `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`. Price-feed and engine owner: `0xcF470caDb0D93781911472F30eb2D666F5535F09`.

## Current state (main at 5a75925, not pushed)

Done and on local `main`:
- One balance: orders and Send move only the shortfall, showing the cost first. **Not yet run with real money.**
- Trade page shows amounts with no currency name in both modes.
- Portfolio has Receive and Send only (no Swap button).
- Send asks **"How would you like to receive the funds?"** with USDG (Robinhood Chain) or USDC (Arbitrum).
- Receive offers **USDG, USDC and ETH (Robinhood)**. Robinhood Chain has no USDC, so USDC comes from the network where the wallet holds the most (Ethereum, Arbitrum or BNB Chain).

## Open tasks

Do them in this order unless the owner says otherwise. Each needs an `EVENT_LOG.md` entry.

1. **Real-money test of one balance**, with the owner signing, small amounts ($6 to $20): a Public order funded from Private, a Private order funded from Public, and Send in both directions. Fix what breaks. Watch the wording rule on gas.
2. **Header Receive window still has a Swap tab** (`TABS` in `HlFundsModal.tsx`). The owner removed Swap from Portfolio; ask before removing it here too.
3. **Private Receive for email accounts** (`PortfolioCashModal.tsx`, `mode === "deposit"` path, used when the trading wallet is Privy's embedded wallet) still offers only USDG and ETH. Make it match: USDG, USDC and ETH (Robinhood).
4. **Email-only sign-in (under consideration, not decided).** The idea: new users sign in by email only, and existing external-wallet users keep working until they've closed trades and withdrawn. Needs first: a way for email users to export their wallet's private key (none exists today). About 5 Private traders so far, 4 of them on external wallets. Confirm with the owner before building.
5. **More Private markets.** Only BTC and ETH are listed on chain. `scripts/list-private-markets.mjs` lists the rest; only the engine owner can run it. Main risk: profits are paid from the vault, which holds about $30 to $40, partly users' own deposits.
6. **USDW (ideas only, not decided):** one Winx dollar token for both modes, staying USDW when unshielded, with fees shared 50/50 between holders and the pool. Open problems: the US GENIUS Act bans paying holders for holding (in force by 2027-01-18); a licensed issuer costs about $2,000 to $3,000 a month; Winx earns almost no fees today (Private: 0.1% of profit, Public: none). Don't build without the owner and a lawyer.

## Known noise

- `tsc` shows old errors in `useTradeDesk.ts`, `syncMarks.ts`, `server/*` and `vite.config.ts`. Only fix errors you introduce.
- Price APIs sometimes return 429 (rate limited) in the console. This is not a bug you caused.
- Other agents also commit to `main`. Before committing, pull or fast-forward and re-check, and keep both sides' entries when `EVENT_LOG.md` conflicts.
