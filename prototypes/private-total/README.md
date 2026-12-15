# Private total: a free test

Can Winx copy only the **total** of everyone's Private trades to Hyperliquid,
without anyone, Winx included, seeing a single trade?

This is a test on one computer with pretend trades. It isn't connected to the
app, the contracts, Hyperliquid or any money, and it has not been audited.

```powershell
node prototypes/private-total/test.mjs
```

```powershell
node prototypes/private-total/wait.mjs
```

- `pieces.mjs`: splits a trade into three random pieces, each with a public seal.
- `company.mjs`: one company. The test starts three, as separate programs.
- `test.mjs`: sends pretend trades, checks the totals, then tries to cheat.
- `wait.mjs`: waiting times and Winx's result, on 50 days of real prices.

## Results, 2026-12-15

Works:
- Totals exactly right in every group. Splitting a trade takes a few milliseconds.
- One company, or two sharing their pieces, guess long or short right about
  50% of the time, the same as a coin flip.
- Caught: fake pieces, groups under five, a company lying about its sum,
  counting a trade twice, one trader posing as five.

Not solved:
1. **Fake traders.** Winx, or anyone, can add four traders it controls next to
   Anna and subtract them from the total. The test does this and reads her
   trade. Tying pieces to real deposits makes it cost money, and larger groups
   make it harder. Neither rules it out.
2. **Invented sizes.** Pieces aren't tied to a real position yet, so someone
   can claim $1,000,000 with no deposit. Needs a new proof against the
   position already sealed on chain.
3. **Two companies colluding is safe, three is not.** They must be independent.
4. **All three must be online.** If one refuses after the others answered, that
   group is stuck.
5. **Wipe-outs and stop-losses while a trader is away** aren't handled.

Time until a trade is included in the copy (the trade itself opens right away),
and Winx's result over 50 days with $20 to $40 trades. "Bad" is the worst 5%:

| Trades a day | Typical wait | Slowest 5% | No copying, good traders | With copying, good traders |
|---|---|---|---|---|
| 5 | 6.2 h | 32 h | -$25 (bad -$46) | -$15 (bad -$36) |
| 20 | 1.7 h | 7.5 h | -$96 (bad -$139) | -$29 (bad -$51) |
| 100 | 21 min | 1.5 h | -$466 (bad -$563) | -$75 (bad -$101) |
| 500 | 4 min | 18 min | -$2,312 (bad -$2,543) | -$272 (bad -$288) |

"Good traders" pick the right side 60% of the time. Most of the remaining cost
at higher volume is Hyperliquid's fee. Funding payments, slippage and the cost
of the companies are left out. Prices are live, so reruns differ slightly.
