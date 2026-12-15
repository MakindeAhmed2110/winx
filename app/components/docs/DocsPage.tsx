"use client";

import { useEffect, useState } from "react";
import { Link } from "react-router";
import { WINX_TOKEN } from "../landing/WinxCa";
import { SiteFooter, SiteHeader } from "../landing/StockLanding";

const EXPLORER = `https://robinhoodchain.blockscout.com/token/${WINX_TOKEN}`;

const SECTIONS = [
  { id: "overview", label: "Overview" },
  { id: "venues", label: "Private & Public" },
  { id: "wallets", label: "Wallets" },
  { id: "privacy", label: "Privacy" },
  { id: "markets", label: "Markets" },
  { id: "trading", label: "Trading" },
  { id: "settlement", label: "Settlement" },
  { id: "fees", label: "Fees & $WINX" },
  { id: "security", label: "Security" },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

export function DocsPage() {
  const [active, setActive] = useState<SectionId>("overview");

  useEffect(() => {
    const nodes = SECTIONS.map((section) => document.getElementById(section.id)).filter(
      (node): node is HTMLElement => node != null,
    );
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        const id = visible?.target.id;
        if (id && SECTIONS.some((section) => section.id === id)) {
          setActive(id as SectionId);
        }
      },
      { rootMargin: "-18% 0px -55% 0px", threshold: [0.15, 0.4, 0.7] },
    );
    for (const node of nodes) observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="sl docs-page">
      <SiteHeader current="docs" />

      <div className="docs-body">
        <aside className="docs-side">
          <p>Tech</p>
          <nav aria-label="Documentation">
            {SECTIONS.map((section) => (
              <a
                key={section.id}
                href={`#${section.id}`}
                className={active === section.id ? "is-active" : undefined}
                onClick={() => setActive(section.id)}
              >
                {section.label}
              </a>
            ))}
          </nav>
        </aside>

        <main className="docs-main">
          <section id="overview" className="docs-block">
            <p className="docs-kicker">Overview</p>
            <h1>How Winx trades</h1>
            <p className="docs-lede">
              Winx is a perpetual exchange for crypto and tokenized stocks. You connect the wallet
              you already have and choose how each trade runs: privately on Robinhood Chain, where
              a zero-knowledge proof settles it without revealing it, or publicly through
              Hyperliquid.
            </p>
            <p>
              A normal perp exchange publishes the book. Anyone can see who is leaning long, how
              large the position is, and where a liquidation would hurt. On the private side, Winx
              keeps that off the tape. The market still has a mark, a leverage cap, and a way to
              settle. Your position is a commitment, not a public row.
            </p>
            <p>
              Private trades use USDG, and Winx's own pool takes the other side. While that pool is
              small, private orders are capped at $20 margin and 2x leverage. Public trades run from
              your own Hyperliquid account in USDC, at any size and up to each market's leverage.
            </p>
            <div className="docs-cards">
              <article>
                <p>Private</p>
                <h2>Size, side, and margin stay sealed. USDG, capped at $20 and 2x for now.</h2>
              </article>
              <article>
                <p>Public</p>
                <h2>Hyperliquid's liquidity in USDC. Any size, but the trade is public.</h2>
              </article>
              <article>
                <p>Markets</p>
                <h2>Crypto and stock perps, each with its own mark and leverage.</h2>
              </article>
            </div>
          </section>

          <section id="venues" className="docs-block">
            <p className="docs-kicker">Private & Public</p>
            <h2>Two ways to place the same trade</h2>
            <p>
              The switch at the top of the order form picks where your orders go. The chart, the
              markets, and the order form stay the same. The choice is remembered on this device
              and applies straight away, without a reload.
            </p>
            <div className="docs-table" role="table" aria-label="Private and Public compared">
              <div role="row">
                <span role="columnheader"></span>
                <span role="columnheader">Private</span>
                <span role="columnheader">Public</span>
              </div>
              <div role="row">
                <span role="cell">Runs on</span>
                <span role="cell">Winx's pool on Robinhood Chain</span>
                <span role="cell">Your own Hyperliquid account</span>
              </div>
              <div role="row">
                <span role="cell">Margin</span>
                <span role="cell">USDG</span>
                <span role="cell">USDC</span>
              </div>
              <div role="row">
                <span role="cell">Who sees the trade</span>
                <span role="cell">You and Winx, not the public</span>
                <span role="cell">Everyone, like any open book</span>
              </div>
              <div role="row">
                <span role="cell">Limits</span>
                <span role="cell">$20 margin and 2x, for now</span>
                <span role="cell">Any size, up to the market's max leverage</span>
              </div>
              <div role="row">
                <span role="cell">Costs</span>
                <span role="cell">ETH gas, a fee on profit</span>
                <span role="cell">Hyperliquid's fees, $1 to withdraw</span>
              </div>
            </div>
            <p>
              Public deposits go to Hyperliquid, which loses deposits under 5 USDC, so the desk asks
              for at least 6 USDC. The private cap lifts as the pool grows.
            </p>
          </section>

          <section id="wallets" className="docs-block">
            <p className="docs-kicker">Wallets</p>
            <h2>One wallet, private notes</h2>
            <p>
              You do not create a Winx account or hand the app a seed phrase. Sign in with the
              wallet you already use. That signature opens a session. It does not transfer the
              wallet, and Winx never stores the private key.
            </p>
            <p>
              Private collateral is USDG. Shielding locks a chosen amount into the vault and mints
              a private note: a commitment that says the funds exist, without writing the amount in
              the clear. The secret that opens the note stays with you. From there you trade
              against the note, not against a public balance that anyone can read.
            </p>
            <p>
              When a trade pays you, the payout is another note. Unshielding proves you own it and
              sends USDG back to the same wallet. Gas is ETH on Robinhood Chain.
            </p>
            <p>
              $USDW, Winx's own dollar token, is coming. The architecture behind it is not
              confirmed yet, so how it is issued, backed, and used on the desk may still change.
              These docs will cover it once it is settled. Until then, private collateral is $USDG.
            </p>
            <div className="docs-table" role="table" aria-label="What your wallet holds">
              <div role="row">
                <span role="columnheader">Step</span>
                <span role="columnheader">You keep</span>
                <span role="columnheader">Winx sees</span>
              </div>
              <div role="row">
                <span role="cell">Sign in</span>
                <span role="cell">The keys</span>
                <span role="cell">A session signature</span>
              </div>
              <div role="row">
                <span role="cell">Shield</span>
                <span role="cell">The note secret</span>
                <span role="cell">A commitment</span>
              </div>
              <div role="row">
                <span role="cell">Unshield</span>
                <span role="cell">USDG back in the wallet</span>
                <span role="cell">The withdrawal, not the history of the trade</span>
              </div>
              <div role="row">
                <span role="cell">Gas</span>
                <span role="cell">ETH on Robinhood Chain</span>
                <span role="cell">The transaction, not the position</span>
              </div>
            </div>
          </section>

          <section id="privacy" className="docs-block">
            <p className="docs-kicker">Privacy</p>
            <h2>The book can clear. Your size does not paint it.</h2>
            <p>
              On an open perp book, your order is the information. A large long tells the market
              where you can be leaned on. A visible liquidation price tells them where to push. On
              the private side, Winx is built so that read is not available. Size, side, and margin
              stay sealed. So does leftover equity after a close.
            </p>
            <p>
              What the chain stores is a commitment and, later, a proof. The proof shows the open
              or the close followed the rules: enough margin for the leverage, a mark inside the
              allowed band, a note that had not already been spent. It does not show the numbers
              that went into that check. There is no public map of who is long or short.
            </p>
            <p>
              The mark itself is public: a market still has a price, a 24h change, and a funding
              rate where the venue publishes one. Privacy covers your position, not the asset you
              chose. It also covers only the Private side. A Public order on Hyperliquid is as
              visible as any other Hyperliquid trade.
            </p>
          </section>

          <section id="markets" className="docs-block">
            <p className="docs-kicker">Markets</p>
            <h2>Listed perps, each with its own mark</h2>
            <p>
              The desk lists crypto perps and tokenized stock perps. BTC and ETH lead the list,
              next to BNB, XRP, SOL, TRX, HYPE, ZEC, XMR, and DOGE. Stock perps include NVDA, TSLA,
              AAPL, GOOGL, META, and COIN. Each trades as its own market with its own price feed,
              not as a copy of the BTC feed.
            </p>
            <p>
              Crypto marks come from the live book. Stock marks come from the quote for that
              ticker, so a stock perp does not inherit a crypto print. The mark, the oracle price,
              open interest, and funding appear where the venue reports them, with the 24h move
              next to the mark.
            </p>
            <p>
              Leverage is set per market: BTC up to 40x, ETH up to 30x, and most stocks up to 10x.
              On Public the cap is Hyperliquid's own for that coin, and a market Hyperliquid does
              not list shows no badge. On Private, every market stops at 2x for now.
            </p>
          </section>

          <section id="trading" className="docs-block">
            <p className="docs-kicker">Trading</p>
            <h2>Long or short, then prove the close</h2>
            <p>
              A private trade starts with collateral that is already shielded. You choose the
              market, the side, the leverage, and the size in USDG. Winx builds a proof that this
              open is allowed against your note and the current mark, then submits it. If the mark
              moves while the proof is being built, the desk retries against the live price instead
              of failing on a stale number.
            </p>
            <p>
              The position then lives with you, not on a public positions table. You still see your
              own entry, mark, and unrealized PnL. The public does not get that row. Winx's server
              does, so it can handle liquidations and plan its hedging. Closing proves the
              payout: what the note should be worth after the move, the fees, and the side you
              took. A winning close leaves a new note you can withdraw. A losing close consumes
              margin and can leave no payout.
            </p>
            <p>
              Close one position from its row, or close every open position in order. Closing
              several keeps going through the list and stops if one of them fails, so a later
              position is not skipped. A shield and a close both need USDG in the note and ETH in
              the wallet for gas. Public trades skip all of this: they are ordinary Hyperliquid
              orders, signed by your wallet.
            </p>
          </section>

          <section id="settlement" className="docs-block">
            <p className="docs-kicker">Settlement</p>
            <h2>The chain verifies the proof, not the trade</h2>
            <p>
              Private settlement is a Groth16 proof checked by the contracts. The verifier accepts
              or rejects the proof. It does not receive the position in plaintext. The chain can be
              sure the math was honest without learning the inputs you want hidden.
            </p>
            <p>
              An open consumes the margin note and records a private position. A close consumes
              that position and, when equity remains, creates a payout note. Withdrawing that note
              is a separate step, back to your wallet as USDG. Liquidation uses the same shape. The
              proof shows the position was under water at the mark. It does not publish the size
              that was liquidated or the margin that was left.
            </p>
            <p>
              Winx's pool is the other side of every private trade: it pays winning closes and
              keeps what losing positions leave behind. Marks used for settlement are pushed by the
              feed for that market, so a listing never settles against someone else's price.
            </p>
          </section>

          <section id="fees" className="docs-block">
            <p className="docs-kicker">Fees & $WINX</p>
            <h2>$WINX on Robinhood</h2>
            <p>
              $WINX is the token that sits beside the exchange, on Robinhood Chain. The contract
              below is the one to hold, bridge, or verify. It is not the USDG you trade with. USDG
              is the collateral inside the desk. $WINX is the asset tied to the protocol.
            </p>
            <p>
              On the private side, the engine takes a fee from the profit on winning closes; the
              rate is set in the contract. Public trades pay Hyperliquid's own fees, plus its $1
              withdrawal fee. On mainnet, trading fees buy back $WINX instead of sitting as
              exchange revenue. Testnet is for trading the desk. The buyback is the mainnet rule.
            </p>
            <p className="docs-ca">
              <code>{WINX_TOKEN}</code>
              <a href={EXPLORER} target="_blank" rel="noreferrer">
                View on explorer
              </a>
            </p>
          </section>

          <section id="security" className="docs-block">
            <p className="docs-kicker">Security</p>
            <h2>Non-custodial by construction</h2>
            <p>
              Winx does not take custody of collateral. Shielded notes are owned by the secret you
              hold. The vault can release USDG only when a proof shows that note is yours and has
              not already been spent. A session signature lets the desk submit transactions you
              approve. It is not a grant of the wallet. Public funds stay in your own Hyperliquid
              account.
            </p>
            <p>
              Your own browser keeps the notes you need to prove the next trade and to recover a
              payout. Losing that local state without a backup means the secret for an unspent note
              is gone, even though the commitment is still on the contract. Download a backup of
              your notes from the Positions panel, and treat it the way you treat a key.
            </p>
            <p>
              Confirm the $WINX contract on the explorer before you buy the token.
            </p>
          </section>
        </main>
      </div>
      <SiteFooter />
    </div>
  );
}
