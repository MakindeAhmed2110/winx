import { useEffect, useRef, useState } from "react";
import { Link, NavLink } from "react-router";
import { useAccount } from "wagmi";
import { ConnectButton } from "../ConnectButton";
import { PortfolioCashModal } from "../portfolio/PortfolioCashModal";
import { DEMO_ADDRESS, demoActive } from "../../lib/demo-account";
import { isDirectWallet, useOperatingAddress } from "../../lib/operating-wallet";
import { HL_VENUE } from "../../lib/venue";
import { FaucetModal } from "./FaucetModal";
import { HlFundsModal, onOpenHlFunds, type FundsTab } from "./HlFundsModal";
import { SettingsMenu } from "./SettingsMenu";

export function TradeHeader({ onFaucetClaimed }: { onFaucetClaimed?: () => void }) {
  const [faucetOpen, setFaucetOpen] = useState(false);
  const [depositOpen, setDepositOpen] = useState(false);
  const [fundsTab, setFundsTab] = useState<FundsTab>("deposit");
  // The trading account deposits land in: the same one the desk trades from.
  const operating = useOperatingAddress();
  const { address: wagmiAddress } = useAccount();
  const address = demoActive()
    ? DEMO_ADDRESS
    : (operating ?? (isDirectWallet(wagmiAddress) ? wagmiAddress : undefined));
  // The order form's "Deposit" prompt opens the same window.
  // So do Portfolio's Deposit, Withdraw and Swap buttons, each on its own tab.
  // Pages stay mounted (hidden) after a visit, so only the header on screen answers.
  const headerRef = useRef<HTMLElement>(null);
  useEffect(
    () =>
      HL_VENUE
        ? onOpenHlFunds((tab) => {
            if (!headerRef.current?.getClientRects().length) return;
            setFundsTab(tab);
            setDepositOpen(true);
          })
        : undefined,
    [],
  );

  return (
    // Figma "Header" (Device=Desktop): 59px tall, 25px side padding, no fill
    // and no divider (the page background shows through).
    <header ref={headerRef} className="trade-header relative z-20 flex h-[59px] shrink-0 items-center justify-between gap-3 border-b border-white/[0.06] px-4 md:gap-4 md:px-6 lg:border-b-0 lg:px-[25px]">
      <div className="trade-header-start flex min-w-0 items-center">
        <Link to="/" className="trade-logo no-underline" aria-label="Winx Perp home">
          <img
            src="/logo/winx-mark.svg"
            alt=""
            className="trade-logo-mark"
            width={38.115}
            height={30}
          />
          <span className="trade-logo-type">
            <img
              src="/logo/winx-wordmark.svg"
              alt="WINX"
              className="trade-logo-wordmark"
              width={78.425}
              height={16.665}
            />
            <span className="trade-logo-perp">Perp</span>
          </span>
        </Link>

        <nav className="trade-nav hidden items-center lg:flex">
          {(
            [
              ["/trade", "Perps"],
              ["/markets", "Markets"],
              ["/portfolio", "Portfolio"],
              ["/pool", "Pool"],
              ["/docs", "Docs"],
            ] as const
          ).map(([to, label]) => (
            <NavLink
              key={label}
              to={to}
              className={({ isActive }) =>
                `trade-nav-link ${isActive ? "is-active" : ""}`
              }
            >
              {label}
            </NavLink>
          ))}
        </nav>
      </div>

      <div className="trade-header-actions flex shrink-0 items-center gap-2 md:gap-2.5">
        {/* Not in the Figma header. Kept on purpose: it's the only way to get
            test USDW on testnet. */}
        <Link to="/docs" className="trade-nav-link sm:hidden">
          Docs
        </Link>
        <button
          type="button"
          className="trade-faucet-btn"
          aria-label="Faucet"
          title="Faucet"
          onClick={() => setFaucetOpen(true)}
        >
          <span className="trade-faucet-label">Faucet</span>
          {/* Phones: the Figma header has no room for a text button, so Faucet
              becomes an icon button (Phosphor Drop, same set as the gear). */}
          <svg
            className="trade-faucet-icon"
            width="16"
            height="16"
            viewBox="0 0 256 256"
            fill="currentColor"
            aria-hidden
          >
            <path d="M174,47.75a254.19,254.19,0,0,0-41.45-38.3,8,8,0,0,0-9.18,0A254.19,254.19,0,0,0,82,47.75C54.51,79.32,40,112.6,40,144a88,88,0,0,0,176,0C216,112.6,201.49,79.32,174,47.75ZM128,216a72.08,72.08,0,0,1-72-72c0-57.23,55.47-105,72-118,16.53,13,72,60.75,72,118A72.08,72.08,0,0,1,128,216Zm55.89-62.66a57.6,57.6,0,0,1-46.56,46.55A8.75,8.75,0,0,1,136,200a8,8,0,0,1-1.32-15.89c16.57-2.79,30.63-16.85,33.44-33.45a8,8,0,0,1,15.78,2.68Z" />
          </svg>
        </button>
        <button
          type="button"
          className="trade-deposit-btn"
          aria-label="Deposit"
          title="Deposit"
          onClick={() => {
            setFundsTab("deposit");
            setDepositOpen(true);
          }}
        >
          <span className="trade-deposit-label">Deposit</span>
          {/* Phones: an icon, as Faucet does (Phosphor DownloadSimple). */}
          <svg
            className="trade-deposit-icon"
            width="16"
            height="16"
            viewBox="0 0 256 256"
            fill="currentColor"
            aria-hidden
          >
            <path d="M224,144v64a8,8,0,0,1-8,8H40a8,8,0,0,1-8-8V144a8,8,0,0,1,16,0v56H208V144a8,8,0,0,1,16,0Zm-101.66,5.66a8,8,0,0,0,11.32,0l40-40a8,8,0,0,0-11.32-11.32L136,124.69V32a8,8,0,0,0-16,0v92.69L93.66,98.34a8,8,0,0,0-11.32,11.32Z" />
          </svg>
        </button>
        <ConnectButton />
        <SettingsMenu />
      </div>
      <FaucetModal
        open={faucetOpen}
        onClose={() => setFaucetOpen(false)}
        onClaimed={onFaucetClaimed}
      />
      {/* On Hyperliquid, Deposit moves real USDC in from any network (and back out). */}
      {HL_VENUE ? (
        <HlFundsModal open={depositOpen} initialTab={fundsTab} onClose={() => setDepositOpen(false)} />
      ) : depositOpen ? (
        <PortfolioCashModal
          mode="deposit"
          address={address}
          unshielded={0}
          onClose={() => setDepositOpen(false)}
          onDone={() => onFaucetClaimed?.()}
        />
      ) : null}
    </header>
  );
}
