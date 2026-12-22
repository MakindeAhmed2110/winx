import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  lazy,
  Suspense,
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useState,
} from "react";
import { useLocation } from "react-router";
import { http } from "viem";
import { WagmiProvider, createConfig } from "wagmi";
import { injected } from "wagmi/connectors";
import {
  PrivyStatusContext,
  type PrivyStatus,
} from "./components/auth/privy-status";
import { robinhoodTestnet } from "./lib/config";
import { FUNDING_CHAINS } from "./lib/venue";
import { privyAppId } from "./lib/privy-env";

const PrivyApp = lazy(() => import("./privy-app"));

if (typeof window !== "undefined") {
  void import("./privy-app");
}

/** Robinhood mainnet is both the trading chain and a funding chain. One id, one RPC. */
const appChains = [robinhoodTestnet, ...FUNDING_CHAINS.filter((chain) => chain.id !== robinhoodTestnet.id)] as const;

/** Fallback wagmi config used before Privy chunk mounts. */
const fallbackWagmi = createConfig({
  chains: appChains,
  connectors: [injected({ shimDisconnect: true })],
  transports: Object.fromEntries(
    appChains.map((chain) => [chain.id, http(chain.rpcUrls.default.http[0])]),
  ),
  ssr: false,
});

let privyOnce = false;

/** The dashboard tabs (routes/dock-layout.tsx). */
const DASHBOARD = /^\/(trade|markets|portfolio)(\/|$)/;

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  const [wantPrivy, setWantPrivy] = useState(privyOnce);
  const [privyReady, setPrivyReady] = useState(false);

  useLayoutEffect(() => {
    if (!privyAppId) return;
    privyOnce = true;
    setWantPrivy(true);
  }, []);

  const onReady = useCallback(() => setPrivyReady(true), []);

  const status: PrivyStatus = !privyAppId
    ? "unconfigured"
    : privyReady
      ? "ready"
      : "loading";

  const shell = (
    <BootShell queryClient={queryClient}>{children}</BootShell>
  );
  // Login wraps the whole page, so its arrival rebuilds everything. The
  // dashboard waits for it: built early, its live prices kept the browser so
  // busy that login could take 20 seconds to start. Other pages show right away.
  const { pathname } = useLocation();
  const early = privyAppId && DASHBOARD.test(pathname) ? null : shell;

  return (
    <PrivyStatusContext.Provider value={status}>
      {wantPrivy ? (
        <Suspense fallback={early}>
          <PrivyApp queryClient={queryClient} onReady={onReady}>
            {children}
          </PrivyApp>
        </Suspense>
      ) : (
        early
      )}
    </PrivyStatusContext.Provider>
  );
}

function BootShell({
  children,
  queryClient,
}: {
  children: ReactNode;
  queryClient: QueryClient;
}) {
  return (
    <WagmiProvider config={fallbackWagmi}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}
