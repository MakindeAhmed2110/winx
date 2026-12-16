import { useEffect, useRef, useState } from "react";
import { Link, NavLink } from "react-router";
import { useAccount } from "wagmi";
import { ConnectButton } from "../ConnectButton";
import { EmbeddedSendModal, PortfolioCashModal } from "../portfolio/PortfolioCashModal";
import { onOpenEmbeddedSend } from "../../lib/embedded-send";
import { DEMO_ADDRESS, demoActive } from "../../lib/demo-account";
import { useOperatingAddress, useTradingAddress } from "../../lib/operating-wallet";
import { useVenue } from "../../lib/venue";
import { HlFundsModal, onOpenHlFunds, type FundsTab } from "./HlFundsModal";
import { SettingsMenu } from "./SettingsMenu";

export function TradeHeader({ onFaucetClaimed }: { onFaucetClaimed?: () => void }) {
  const [depositOpen, setDepositOpen] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  const [fundsTab, setFundsTab] = useState<FundsTab>("deposit");
  // The navbar's Deposit shows the tab row; Portfolio's buttons don't.
  const [fundsTabs, setFundsTabs] = useState(true);
  // Each open starts fresh on the tab asked for, not the one last picked.
  const [fundsOpens, setFundsOpens] = useState(0);
  // The trading account deposits land in: the same one the desk trades from.
  const operating = useOperatingAddress();
  const trading = useTradingAddress();
  const { address: wagmiAddress } = useAccount();
  const address = demoActive() ? DEMO_ADDRESS : (trading ?? operating ?? wagmiAddress);
  // The order form's "Deposit" prompt opens the same window.
  // So do Portfolio's Deposit, Withdraw and Swap buttons, each on its own.
  // Pages stay mounted (hidden) after a visit, so only the header on screen answers.
  const headerRef = useRef<HTMLElement>(null);
  const hl = useVenue() === "hyperliquid";
  useEffect(
    () =>
      hl
        ? onOpenHlFunds((tab) => {
            if (!headerRef.current?.getClientRects().length) return;
            setFundsTab(tab);
            setFundsTabs(false);
            setFundsOpens((n) => n + 1);
            setDepositOpen(true);
          })
        : onOpenEmbeddedSend(() => {
            if (!headerRef.current?.getClientRects().length) return;
            setSendOpen(true);
          }),
    [hl],
  );
  // A venue switch closes the other venue's money windows.
  useEffect(() => {
    setDepositOpen(false);
    setSendOpen(false);
  }, [hl]);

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
        <button
          type="button"
          className="trade-deposit-btn"
          aria-label="Receive crypto"
          title="Receive crypto"
          onClick={() => {
            setFundsTab("deposit");
            setFundsTabs(true);
            setFundsOpens((n) => n + 1);
            setDepositOpen(true);
          }}
        >
          <span className="trade-deposit-label">Receive</span>
          {/* Phones: the Figma header has no room for a text button, so it
              becomes an icon (Phosphor DownloadSimple, same set as the gear). */}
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
      {/* On Hyperliquid, Deposit moves real USDC in from any network (and back out). */}
      {hl ? (
        <HlFundsModal key={fundsOpens} open={depositOpen} initialTab={fundsTab} tabs={fundsTabs} onClose={() => setDepositOpen(false)} />
      ) : depositOpen ? (
        <PortfolioCashModal
          mode="deposit"
          address={address}
          unshielded={0}
          onClose={() => setDepositOpen(false)}
          onDone={() => onFaucetClaimed?.()}
        />
      ) : null}
      {!hl && sendOpen ? (
        <EmbeddedSendModal onClose={() => setSendOpen(false)} onDone={() => onFaucetClaimed?.()} />
      ) : null}
    </header>
  );
}
