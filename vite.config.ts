import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { handleBackupRequest, isBackupPath } from "./server/backup-middleware.ts";
import { handleDeskRequest, isDeskPath } from "./server/desk-middleware.ts";
import { handleFaucetRequest, isFaucetPath } from "./server/faucet-middleware.ts";
import { handleStopsRequest, isStopsPath } from "./server/stops-middleware.ts";
import { startStopWatcher } from "./server/stops-watch.ts";
import { handleSyncMarkRequest, isSyncMarkPath } from "./server/sync-mark-middleware.ts";
import { handleTimedTxRequest, isTimedTxPath } from "./server/timed-tx-middleware.ts";
import { handleWalletPegRequest, isWalletPegPath } from "./server/wallet-peg-middleware.ts";

function apiMiddleware() {
  return (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, next: () => void) => {
    const run = isDeskPath(req.url)
      ? handleDeskRequest(req, res)
      : isFaucetPath(req.url)
      ? handleFaucetRequest(req, res)
      : isBackupPath(req.url)
        ? handleBackupRequest(req, res)
        : isWalletPegPath(req.url)
          ? handleWalletPegRequest(req, res)
          : isTimedTxPath(req.url)
            ? handleTimedTxRequest(req, res)
            : isSyncMarkPath(req.url)
              ? handleSyncMarkRequest(req, res)
              : isStopsPath(req.url)
                ? handleStopsRequest(req, res)
                : null;
    if (!run) {
      next();
      return;
    }
    void run.catch((err) => {
      console.error("[api]", err instanceof Error ? err.message : err);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: "Request failed" }));
      }
    });
  };
}

/**
 * Legacy name: the faucet is retired (2026-12-15), but this plugin is still in
 * use. It serves every /api route in dev and starts the private stop watcher.
 */
function faucetPlugin(): Plugin {
  return {
    name: "winx-faucet",
    configureServer(server) {
      startStopWatcher();
      // Before Vite's file middleware, which would serve api/faucet.js as source.
      server.middlewares.use(apiMiddleware());
      // Post-hook so this also runs before React Router's SPA catch-all.
      return () => {
        server.middlewares.use(apiMiddleware());
      };
    },
    configurePreviewServer(server) {
      startStopWatcher();
      return () => {
        server.middlewares.use(apiMiddleware());
      };
    },
  };
}

/** A short fingerprint of the proof files, so a changed file gets a new address. */
function circuitsVersion() {
  const dir = path.resolve(process.cwd(), "public/circuits");
  const hash = createHash("sha256");
  for (const name of readdirSync(dir).sort()) hash.update(name).update(readFileSync(path.join(dir, name)));
  return hash.digest("hex").slice(0, 10);
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  for (const [k, v] of Object.entries(env)) {
    if (process.env[k] === undefined) process.env[k] = v;
  }

  return {
    plugins: [
      nodePolyfills({
        include: ["buffer", "process"],
        globals: {
          Buffer: true,
          global: true,
          process: true,
        },
      }),
      tailwindcss(),
      faucetPlugin(),
      reactRouter(),
    ],
    resolve: {
      tsconfigPaths: true,
    },
    optimizeDeps: {
      include: ["buffer", "process", "snarkjs", "circomlibjs"],
      exclude: ["ffjavascript"],
    },
    define: {
      global: "globalThis",
      __CIRCUITS_VERSION__: JSON.stringify(circuitsVersion()),
    },
    server: {
      // Dev server always on 5174; fails loudly instead of drifting to 5175.
      port: 5174,
      strictPort: true,
      // Allow Cloudflare quick-tunnel hostnames so the dev server can be shared.
      allowedHosts: [".trycloudflare.com"],
      fs: {
        allow: [".."],
      },
      // SPA has ssr:false — proxy Extended REST so the ticker can load live stats.
      // Also proxy RH mainnet RPC so settlement sync can read live Chainlink without CORS.
      proxy: {
        "/extended": {
          target: "https://api.starknet.extended.exchange",
          changeOrigin: true,
          secure: true,
          rewrite: (path) => path.replace(/^\/extended/, ""),
        },
        "/rh-mainnet": {
          target: "https://rpc.mainnet.chain.robinhood.com",
          changeOrigin: true,
          secure: true,
          rewrite: (path) => path.replace(/^\/rh-mainnet/, ""),
        },
        "/rhj": {
          target: "https://api.robinhood.com",
          changeOrigin: true,
          secure: true,
        },
        "^/cmc-pro": {
          target: "https://pro-api.coinmarketcap.com",
          changeOrigin: true,
          secure: true,
          rewrite: (path) => path.replace(/^\/cmc-pro/, ""),
          headers: {
            Accept: "application/json",
            "User-Agent": "Mozilla/5.0",
          },
        },
        "^/cmc/": {
          target: "https://api.coinmarketcap.com",
          changeOrigin: true,
          secure: true,
          rewrite: (path) => path.replace(/^\/cmc/, ""),
          headers: {
            Accept: "application/json",
            "User-Agent": "Mozilla/5.0",
          },
        },
      },
    },
  };
});
