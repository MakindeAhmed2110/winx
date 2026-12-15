import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
} from "react-router";

import type { Route } from "./+types/root";
import "./app.css";
import { DeskPulse } from "./components/desk/DeskPulse";
import { Providers } from "./providers";

export const links: Route.LinksFunction = () => [
  { rel: "icon", href: "/favicon.ico", sizes: "any" },
  { rel: "icon", href: "/favicon-32x32.png", type: "image/png", sizes: "32x32" },
  { rel: "icon", href: "/favicon-16x16.png", type: "image/png", sizes: "16x16" },
  { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
  { rel: "preconnect", href: "https://fonts.googleapis.com" },
  {
    rel: "preconnect",
    href: "https://fonts.gstatic.com",
    crossOrigin: "anonymous",
  },
  { rel: "preconnect", href: "https://api.fontshare.com" },
  {
    rel: "stylesheet",
    href: "https://api.fontshare.com/v2/css?f[]=satoshi@400,500,700&display=swap",
  },
  {
    rel: "stylesheet",
    href: "https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Orbitron:wght@400;500;600;700;800&display=swap",
  },
];

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content="Winx" />
        <meta property="og:url" content="https://winx.trading/" />
        <meta
          property="og:title"
          content="Winx - Private Perpetual Dex"
        />
        <meta
          property="og:description"
          content="Hide your positions from the public. Private orderbook, private market, private settlement on Robinhood Chain."
        />
        <meta property="og:image" content="https://winx.trading/og_preview_image.png" />
        <meta property="og:image:type" content="image/png" />
        <meta property="og:image:width" content="3008" />
        <meta property="og:image:height" content="1560" />
        <meta
          property="og:image:alt"
          content="Winx landing page: hide your positions from the public."
        />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:site" content="@winxperp" />
        <meta
          name="twitter:title"
          content="Winx - Private Perpetual Dex"
        />
        <meta
          name="twitter:description"
          content="Hide your positions from the public. Private orderbook, private market, private settlement on Robinhood Chain."
        />
        <meta name="twitter:image" content="https://winx.trading/og_preview_image.png" />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return (
    <Providers>
      <DeskPulse />
      <Outlet />
    </Providers>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let message = "Something broke";
  let details = "An unexpected error occurred.";
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    message = error.status === 404 ? "404" : "Error";
    details =
      error.status === 404 ? "That page is not on this chain." : error.statusText || details;
  } else if (import.meta.env.DEV && error && error instanceof Error) {
    details = error.message;
    stack = error.stack;
  }

  return (
    <main className="mx-auto max-w-xl px-6 py-20">
      <h1 className="brand text-4xl">{message}</h1>
      <p className="mt-3 text-fog">{details}</p>
      {stack && (
        <pre className="mt-6 overflow-x-auto rounded-lg border border-line bg-panel p-4 text-xs">
          <code>{stack}</code>
        </pre>
      )}
    </main>
  );
}
