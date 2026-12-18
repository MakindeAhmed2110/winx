/**
 * Opens the dev server to a phone on the same Wi-Fi:  node scripts/phone.mjs
 *
 * Privy only runs over HTTPS (or on localhost), so this serves
 * https://<this computer>:5175 with its own certificate and passes everything
 * on to the dev server at localhost:5174, which must be running. The phone
 * warns about the certificate once; that is expected.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const PORT = 5175;
const TARGET = { host: "localhost", port: 5174 };
const dir = path.join(process.cwd(), ".data", "phone");
const keyFile = path.join(dir, "key.pem");
const certFile = path.join(dir, "cert.pem");

const addresses = Object.entries(os.networkInterfaces())
  .flatMap(([name, list]) => (list ?? []).map((item) => ({ name, ...item })))
  // Home-network ranges only; leaves out VPN adapters on 10.x.
  .filter((item) => item.family === "IPv4" && !item.internal && /^(192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(item.address))
  .map((item) => item.address);

if (!existsSync(certFile)) {
  mkdirSync(dir, { recursive: true });
  const bundled = "C:/Program Files/Git/usr/bin/openssl.exe";
  const names = ["DNS:localhost", ...addresses.map((address) => `IP:${address}`)].join(",");
  execFileSync(
    existsSync(bundled) ? bundled : "openssl",
    ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "365", "-subj", "/CN=winx-dev",
      "-addext", `subjectAltName=${names}`, "-keyout", keyFile, "-out", certFile],
    { stdio: "ignore" },
  );
}

const headersFor = (req) => ({ ...req.headers, host: `${TARGET.host}:${TARGET.port}` });

const server = https.createServer(
  { key: readFileSync(keyFile), cert: readFileSync(certFile) },
  (req, res) => {
    const upstream = http.request({ ...TARGET, method: req.method, path: req.url, headers: headersFor(req) }, (reply) => {
      res.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(res);
    });
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end("The dev server on localhost:5174 is not running.");
    });
    res.on("close", () => upstream.destroy());
    req.pipe(upstream);
  },
);

// Live reload runs over a WebSocket.
server.on("upgrade", (req, socket, head) => {
  const upstream = net.connect(TARGET, () => {
    const lines = Object.entries(headersFor(req)).flatMap(([name, value]) =>
      [value].flat().map((item) => `${name}: ${item}`),
    );
    upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n`);
    upstream.write(head);
    upstream.pipe(socket).pipe(upstream);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});

server.listen(PORT, "0.0.0.0", () => {
  if (addresses.length === 0) console.log("No Wi-Fi address found. Is this computer on your home network?");
  for (const address of addresses) console.log(`On your phone, open https://${address}:${PORT}/trade`);
});
