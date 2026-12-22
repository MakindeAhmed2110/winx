import { useState } from "react";
import { Link } from "react-router";
import { markets } from "../../lib/config";
import "./stock-landing.css";

/**
 * Landing page built from the Figma section "WINX Perp" 1259:211373.
 * Complex visuals (trading desk, card art, glows, coin) are exported images in
 * /public/landing; everything else is live markup.
 */

const MARKETS = Object.values(markets).map((m) => ({
  label: m.label,
  icon: m.icon,
  lev: m.maxLeverage,
}));

const HOW = [
  {
    title: "Connect your wallet",
    body: "Sign in with the wallet you already use on Robinhood Chain. No new account, no seed phrase handed over, and Winx never holds your keys.",
  },
  {
    title: "Get USDW",
    body: "USDW is the collateral for every market. Swap into it, then shield it into a private balance that only your wallet can open.",
  },
  {
    title: "Pick a market",
    body: "Crypto and tokenized stock perps, each with its own live mark and leverage cap. Search the list or star the ones you watch.",
  },
  {
    title: "Place it privately",
    body: "Choose long or short, set leverage and size, and place the order. A zero-knowledge proof opens the position without publishing size, side or margin.",
  },
] as const;

type Row = { label: string; value: string; hidden?: boolean };

const STEPS: {
  tab: string;
  title: string;
  body: string;
  you: Row[];
  others: Row[];
}[] = [
  {
    tab: "Deposit",
    title: "Deposit",
    body: "Shield USDW into your private balance. The deposit is a public transaction, but what you hold after it is not.",
    you: [
      { label: "Shielded", value: "100.00 USDW" },
      { label: "Private balance", value: "100.00 USDW" },
    ],
    others: [
      { label: "Shield transaction", value: "100.00 USDW" },
      { label: "Private balance", value: "", hidden: true },
    ],
  },
  {
    tab: "Pick a market",
    title: "Pick a market",
    body: "Choose a crypto or stock perp. Prices are public for everyone. Which market you trade, and how much, stays between you and your browser until you place the order.",
    you: [
      { label: "Market", value: "BTC-PERP" },
      { label: "Mark price", value: "$44,823.50" },
    ],
    others: [
      { label: "Mark price", value: "$44,823.50" },
      { label: "Your interest", value: "", hidden: true },
    ],
  },
  {
    tab: "Check the order",
    title: "Check the order",
    body: "Set side, leverage and size. Before you sign, the desk shows the order value, the margin it needs and your liquidation price. Only you see them.",
    you: [
      { label: "Side · leverage", value: "Long · 2x" },
      { label: "Order value", value: "40.00 USDW" },
      { label: "Margin required", value: "20.00 USDW" },
    ],
    others: [
      { label: "Order", value: "Not sent yet" },
      { label: "Liquidation price", value: "", hidden: true },
    ],
  },
  {
    tab: "Place privately",
    title: "Place privately",
    body: "Your browser builds a Groth16 proof that the open is valid against your balance and the live mark. The chain checks the proof and stores a commitment, not a public row.",
    you: [
      { label: "Position", value: "BTC-PERP · Long 2x" },
      { label: "Entry price", value: "$44,823.50" },
    ],
    others: [
      { label: "Open transaction", value: "Proof verified" },
      { label: "Size, side, margin", value: "", hidden: true },
    ],
  },
  {
    tab: "Close & keep",
    title: "Close & keep",
    body: "Closing proves the payout. When equity remains it comes back as a new private note, and you can withdraw it to the same wallet as USDW whenever you like.",
    you: [
      { label: "Realized PnL", value: "+2.40 USDW" },
      { label: "Private balance", value: "102.40 USDW" },
    ],
    others: [
      { label: "Close transaction", value: "Proof verified" },
      { label: "Profit or loss", value: "", hidden: true },
    ],
  },
];

const FOOTER = [
  {
    title: "Product",
    links: [
      { label: "Markets", to: "/markets" },
      { label: "Trade", to: "/trade" },
      { label: "Portfolio", to: "/portfolio" },
    ],
  },
  {
    title: "Learn",
    links: [
      { label: "How it works", to: "/#how" },
      { label: "Docs", to: "/docs" },
      { label: "Security", to: "/docs#security" },
    ],
  },
  {
    title: "More",
    links: [
      { label: "Privacy model", to: "/docs#privacy" },
      { label: "$WINX token", to: "/docs#fees" },
      {
        label: "Explorer",
        href: "https://robinhoodchain.blockscout.com",
      },
    ],
  },
] as const;

function Eyebrow({ children }: { children: React.ReactNode }) {
  return <p className="sl-eyebrow">{children}</p>;
}

function HiddenValue() {
  return (
    <span className="sl-hidden" aria-label="Hidden">
      <span aria-hidden>••••••</span>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
        <path
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
          d="M2 2l12 12M6.6 6.7a2 2 0 0 0 2.7 2.7M4.3 4.5C2.9 5.5 2 6.9 1.5 8c1.2 2.6 3.7 4.5 6.5 4.5 1.2 0 2.3-.3 3.3-.9M7 3.6c.3 0 .7-.1 1-.1 2.8 0 5.3 1.9 6.5 4.5-.4.9-1 1.8-1.7 2.5"
        />
      </svg>
    </span>
  );
}

function StepPanel() {
  const [active, setActive] = useState(0);
  const step = STEPS[active];

  return (
    <div className="sl-steps">
      <div className="sl-steps-tabs" role="tablist" aria-label="Trade steps">
        {STEPS.map((s, i) => (
          <button
            key={s.tab}
            type="button"
            role="tab"
            id={`sl-step-tab-${i}`}
            aria-selected={i === active}
            aria-controls="sl-step-panel"
            className="sl-steps-tab"
            onClick={() => setActive(i)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight")
                setActive((active + 1) % STEPS.length);
              if (e.key === "ArrowLeft")
                setActive((active - 1 + STEPS.length) % STEPS.length);
            }}
          >
            <span className="sl-steps-num">{i + 1}</span>
            {s.tab}
          </button>
        ))}
      </div>

      <div
        className="sl-steps-panel"
        role="tabpanel"
        id="sl-step-panel"
        aria-labelledby={`sl-step-tab-${active}`}
        key={active}
      >
        <h3>{step.title}</h3>
        <p>{step.body}</p>
        <div className="sl-steps-box">
          <p className="sl-steps-label">What you see</p>
          {step.you.map((r) => (
            <div className="sl-steps-row" key={r.label}>
              <span>{r.label}</span>
              <span>{r.value}</span>
            </div>
          ))}
        </div>
        <div className="sl-steps-box sl-steps-box--others">
          <p className="sl-steps-label">What others see</p>
          {step.others.map((r) => (
            <div className="sl-steps-row" key={r.label}>
              <span>{r.label}</span>
              {r.hidden ? <HiddenValue /> : <span>{r.value}</span>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* How-it-works card art. Sizes are Figma px in em: each card sets
   font-size to 1/471 of its width, so the art scales with the card. */

function TokenChip({ icon, symbol }: { icon: string; symbol: string }) {
  return (
    <span className="sl-chip">
      <img src={icon} alt="" />
      <span>{symbol}</span>
      <img
        src="/landing/icons/caret-down.svg"
        alt=""
        className="sl-chip-caret"
      />
    </span>
  );
}

function HowArt({ index }: { index: number }) {
  if (index === 0) {
    return (
      <div
        className="sl-art sl-art--wallet"
        role="img"
        aria-label="Your wallet connecting to Winx"
      >
        <img src="/landing/icons/wallet.svg" alt="" className="sl-art-wallet" />
        <img
          src="/landing/icons/connector-line.svg"
          alt=""
          className="sl-art-line"
        />
        <img
          src="/landing/icons/usdw-badge.svg"
          alt=""
          className="sl-art-badge"
        />
      </div>
    );
  }
  if (index === 1) {
    return (
      <div className="sl-art">
        <div
          className="sl-swap"
          role="img"
          aria-label="Swap 0.0100 ETH for 31.42 USDW"
        >
          <span className="sl-swap-flip">
            <img src="/landing/icons/flip.svg" alt="" />
          </span>
          <div className="sl-swap-side">
            <div className="sl-swap-labels">
              <span>You pay</span>
              <span>Balance 0.0500 ETH</span>
            </div>
            <div className="sl-swap-row">
              <TokenChip icon="/assets/eth.svg" symbol="ETH" />
              <span className="sl-swap-amount">0.0100</span>
            </div>
          </div>
          <div className="sl-swap-divider">
            <span />
            <span />
          </div>
          <div className="sl-swap-side sl-swap-side--receive">
            <img
              src="/landing/icons/swap-glow.svg"
              alt=""
              className="sl-swap-glow"
            />
            <div className="sl-swap-labels">
              <span>You receive</span>
              <span>Balance 0.00 USDW</span>
            </div>
            <div className="sl-swap-row">
              <TokenChip icon="/landing/icons/usdw.svg" symbol="USDW" />
              <span className="sl-swap-amount">31.42</span>
            </div>
          </div>
        </div>
      </div>
    );
  }
  if (index === 2) {
    return (
      <div className="sl-art">
        <img
          src="/landing/card-markets.webp?v=2"
          alt="Market list with BTC, ETH, SOL and HYPE perps"
          loading="lazy"
          className="sl-art-mask sl-art-mask--markets"
        />
      </div>
    );
  }
  return (
    <div className="sl-art">
      <img
        src="/landing/card-order.webp?v=2"
        alt="Order form with leverage slider and place order button"
        loading="lazy"
        className="sl-art-mask sl-art-mask--order"
      />
    </div>
  );
}

/* 3D coin from Figma "Winx coin" (1259:218627). Two faces 28px apart with
   19 gear-shaped slices between them for the edge; sizes are Figma px in em. */

const COIN_SLICES = Array.from({ length: 19 }, (_, i) => (i - 9) * 1.4024);

function CoinFace({ back }: { back?: boolean }) {
  return (
    <div
      className={`sl-c-face ${back ? "sl-c-face--back" : "sl-c-face--front"}`}
    >
      <img src="/landing/coin/teeth.svg" alt="" className="sl-c-teeth" />
      <img src="/landing/coin/rim.svg" alt="" className="sl-c-rim" />
      <img src="/landing/coin/groove.svg" alt="" className="sl-c-groove" />
      <img src="/landing/coin/face.webp" alt="" className="sl-c-disc" />
      <img src="/landing/coin/bezel.svg" alt="" className="sl-c-bezel" />
      <div className="sl-c-plate">
        {back ? (
          <span className="sl-c-ticker">$USDW</span>
        ) : (
          <img src="/landing/coin/logo.svg" alt="" className="sl-c-logo" />
        )}
      </div>
    </div>
  );
}

function WinxCoin() {
  return (
    <div className="sl-c">
      <div className="sl-c-glow" />
      <div className="sl-c-x">
        <div className="sl-c-y">
          <div className="sl-c-z">
            <CoinFace back />
            {COIN_SLICES.map((z) => (
              <img
                key={z}
                src="/landing/coin/edge.svg"
                alt=""
                className="sl-c-slice"
                style={{ transform: `translateZ(${z}em)` }}
              />
            ))}
            <CoinFace />
          </div>
        </div>
      </div>
    </div>
  );
}

function MarketPill({ m }: { m: (typeof MARKETS)[number] }) {
  return (
    <span className="sl-pill">
      <img src={m.icon} alt="" width={24} height={24} loading="lazy" />
      {m.label}
      <span className="sl-pill-lev">{m.lev}x</span>
    </span>
  );
}

function MarketMarquee() {
  // Four rows, each a rotated slice of the live market list, alternating direction.
  const rows = [0, 1, 2, 3].map((r) => {
    const shift = (r * 5) % MARKETS.length;
    return [...MARKETS.slice(shift), ...MARKETS.slice(0, shift)];
  });
  return (
    <div className="sl-marquee" aria-hidden>
      {rows.map((row, i) => (
        <div
          className={`sl-marquee-row ${i % 2 ? "sl-marquee-row--rev" : ""}`}
          key={i}
        >
          <div className="sl-marquee-track">
            {[...row, ...row].map((m, j) => (
              <MarketPill m={m} key={`${m.label}-${j}`} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function XIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden>
      <path
        fill="currentColor"
        d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-4.714-6.231-5.401 6.231H2.744l7.727-8.835L1.254 2.25H8.08l4.253 5.622L18.244 2.25zm-1.161 17.52h1.833L7.084 4.126H5.117z"
      />
    </svg>
  );
}

/** The site header from the homepage; the docs page uses it too. */
export function SiteHeader({ current }: { current?: "docs" } = {}) {
  return (
  <header className="sl-nav">
    {current === "docs" ? (
      // Docs: the logomark with "Docs" in place of the WINX wordmark.
      <a href="/" className="sl-nav-logo sl-nav-logo--docs" aria-label="Winx home">
        <img src="/logo/inverse-logomark.svg" alt="" />
        <span>Docs</span>
      </a>
    ) : (
      <a href="/" className="sl-nav-logo" aria-label="Winx home">
        <img src="/logo/inverse-full-logo.svg" alt="Winx" />
      </a>
    )}
    <nav className="sl-nav-links" aria-label="Site">
      <Link to="/docs" aria-current={current === "docs" ? "page" : undefined}>
        Docs
      </Link>
    </nav>
    <Link to="/trade" className="sl-btn sl-btn--sm">
      Launch app
    </Link>
  </header>
  );
}

/** The site footer from the homepage; the docs page uses it too. */
export function SiteFooter() {
  return (
  <footer className="sl-footer">
    <div className="sl-footer-inner">
      <div className="sl-footer-main">
        <div className="sl-footer-brand">
          <img
            src="/logo/winx-wordmark.svg"
            alt="Winx"
            className="sl-footer-word"
          />
          <p>
            Buy stock tokens or trade their price with leverage. Your
            balances and positions stay out of public view.
          </p>
          <a
            href="https://x.com/winxperp"
            target="_blank"
            rel="noreferrer"
            className="sl-social"
          >
            <XIcon />
            Follow Winx on X
          </a>
        </div>
        <nav className="sl-footer-nav" aria-label="Footer">
          {FOOTER.map((col) => (
            <div key={col.title}>
              <p className="sl-footer-label">{col.title}</p>
              <ul>
                {col.links.map((l) => (
                  <li key={l.label}>
                    {"href" in l ? (
                      <a href={l.href} target="_blank" rel="noreferrer">
                        {l.label}
                      </a>
                    ) : (
                      <Link to={l.to}>{l.label}</Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>
    </div>
  </footer>
  );
}

export function StockLanding() {
  return (
    <div className="sl">
      <SiteHeader />

      {/* Hero */}
      <section className="sl-hero">
        <div className="sl-hero-copy">
          <Eyebrow>Private DeFi platform</Eyebrow>
          <h1>Private Markets For Stock Tokens</h1>
          <p>
            Buy the token or trade its price with leverage, while your balances
            and positions stay out of public view.
          </p>
          <Link to="/trade" className="sl-btn">
            Start trading
          </Link>
        </div>
        {/* Two separate layers from Figma 1429:98798. The rings fill the
            viewport edge to edge. The dashboard keeps its own size and
            shrinks only when the viewport does. Phones swap in the phone
            trade screen (Figma 456:47006). */}
        <div className="sl-hero-art">
          <img
            src="/landing/hero-rings.webp"
            alt=""
            aria-hidden
            className="sl-hero-bg"
            width={3426}
            height={1871}
          />
          <div className="sl-hero-stage">
            <picture className="sl-hero-frame">
              <source
                media="(max-width: 720px)"
                srcSet="/landing/hero-phone.webp"
                width={840}
                height={1926}
              />
              <img
                src="/landing/hero-dashboard-alpha.webp"
                alt="The Winx trading desk: BTC chart, order book, order form and open positions"
                width={2019}
                height={1082}
                fetchPriority="high"
              />
            </picture>
          </div>
        </div>
      </section>

      {/* How it works */}
      <section id="how" className="sl-section">
        <div className="sl-head">
          <Eyebrow>Private DeFi platform</Eyebrow>
          <h2>How It Works</h2>
        </div>
        <div className="sl-how">
          {HOW.map((card, i) => (
            <article className="sl-card sl-how-card" key={card.title}>
              <div className="sl-card-copy">
                <h3>
                  {i + 1}. {card.title}
                </h3>
                <p>{card.body}</p>
              </div>
              <HowArt index={i} />
            </article>
          ))}
        </div>
      </section>

      {/* Desk + markets */}
      <section className="sl-section">
        <div className="sl-head">
          <Eyebrow>Built for traders</Eyebrow>
          <h2>A Full Desk, Minus The Spotlight</h2>
        </div>
        <div className="sl-duo">
          <article className="sl-card sl-duo-wide">
            <div className="sl-card-copy sl-card-copy--wide">
              <h3>Pro Trading Tools</h3>
              <p>
                Live candles, an order book, take profit and stop loss, and
                every open position on one screen. Everything a perp trader
                expects, without a public positions table behind it.
              </p>
            </div>
            <img
              src="/landing/desk-preview.webp"
              alt="Winx chart and order book"
              loading="lazy"
              className="sl-duo-art"
            />
          </article>
          <article className="sl-card sl-duo-narrow">
            <div className="sl-card-copy sl-card-copy--wide">
              <h3>Crypto And Stock Perps</h3>
              <p>
                BTC, ETH, SOL and other majors next to tokenized stocks like
                NVDA, TSLA and AAPL. Each market settles against its own price
                feed, with its own leverage cap.
              </p>
            </div>
            <MarketMarquee />
          </article>
        </div>
      </section>

      {/* Steps */}
      <section id="steps" className="sl-section">
        <div className="sl-head">
          <Eyebrow>Public vs private</Eyebrow>
          <h2>What The Chain Sees, Step By Step</h2>
        </div>
        <StepPanel />
      </section>

      {/* Coin */}
      <section className="sl-coin">
        <img
          src="/landing/violet-spotlight.webp"
          alt=""
          aria-hidden
          className="sl-coin-bg"
        />
        <div className="sl-coin-inner">
          <div className="sl-coin-copy">
            <Eyebrow>One collateral</Eyebrow>
            <h2>USDW Backs Every Position</h2>
            <p>
              Shield USDW once and trade any market from the same private
              balance. Profits come back as new private notes, and you can
              withdraw to your wallet at any time.
            </p>
          </div>
          <div className="sl-coin-stage" aria-hidden>
            <WinxCoin />
          </div>
        </div>
      </section>

      {/* Devices */}
      <section className="sl-section">
        <div className="sl-head">
          <Eyebrow>Desktop and mobile</Eyebrow>
          <h2>One Desk, Every Screen</h2>
        </div>
        <div className="sl-duo">
          <article className="sl-card sl-duo-wide sl-device">
            <div className="sl-card-copy sl-card-copy--wide">
              <h3>Browser Version</h3>
              <p>
                The full desk in any browser, laptop or phone: chart, book,
                order form and positions. Nothing to install, just connect a
                wallet.
              </p>
            </div>
            <img
              src="/landing/device-browser.webp"
              alt="Winx trading screen on a laptop browser and on a phone"
              loading="lazy"
              className="sl-device-art sl-device-art--browser"
            />
          </article>
          <article className="sl-card sl-device">
            <div className="sl-card-copy sl-card-copy--wide">
              <h3 className="sl-device-title">
                Mobile Version <span className="sl-badge">Coming soon</span>
              </h3>
              <p>
                A Winx app for your home screen is on the way: the same private
                desk, sized for one hand, with your positions a tap away.
              </p>
            </div>
            <img
              src="/landing/device-mobile.webp"
              alt="Winx app icon on a phone home screen"
              loading="lazy"
              className="sl-device-art sl-device-art--mobile"
            />
          </article>
        </div>
      </section>

      {/* CTA */}
      <section className="sl-cta">
        <img
          src="/landing/cta-glow.webp"
          alt=""
          aria-hidden
          className="sl-cta-bg"
        />
        <div className="sl-cta-copy">
          <Eyebrow>Live on Robinhood Chain</Eyebrow>
          <h2>Trade Stock Tokens Without Showing Your Hand</h2>
          <Link to="/trade" className="sl-btn">
            Start trading
          </Link>
        </div>
      </section>

      <SiteFooter />
    </div>
  );
}
