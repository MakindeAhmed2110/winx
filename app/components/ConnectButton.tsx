import { lazy, Suspense } from "react";
import { DemoAccountButton } from "./auth/DemoAccountButton";
import { usePrivyStatus } from "./auth/privy-status";
import { demoActive } from "../lib/demo-account";

const ConnectedPrivyButton = lazy(() => import("./auth/ConnectedPrivyButton"));

export function ConnectLabel() {
  return (
    <>
      <span className="trade-connect-full">Connect wallet</span>
      <span className="trade-connect-short">Connect wallet</span>
    </>
  );
}

export function ConnectButton() {
  const status = usePrivyStatus();

  if (demoActive()) return <DemoAccountButton />;

  if (status !== "ready") {
    return (
      <button type="button" className="trade-connect-btn" disabled>
        {status === "loading" ? "Loading…" : <ConnectLabel />}
      </button>
    );
  }

  return (
    <Suspense
      fallback={
        <button type="button" className="trade-connect-btn" disabled>
          Loading…
        </button>
      }
    >
      <ConnectedPrivyButton />
    </Suspense>
  );
}

