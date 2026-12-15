/**
 * One of the three companies, as its own program with its own memory. It takes
 * pieces, and only ever gives out the sum of a whole group.
 *
 * It refuses:
 * - a piece that doesn't match its public seal,
 * - a group with fewer than GROUP different traders,
 * - a trade that was already part of a total. Without this, asking for
 *   "everyone" and then "everyone but Anna" would reveal Anna.
 *
 * PROTOTYPE: local only. Real ones need encrypted connections and logins.
 */
import http from "node:http";
import { sealFromText, sealOpensTo, sum } from "./pieces.mjs";

const GROUP = Number(process.env.GROUP ?? 5);
const NAME = process.env.COMPANY ?? "?";
const pieces = new Map();

const routes = {
  "/piece"({ id, trader, market, value, blind, seal }) {
    if (pieces.has(id)) throw new Error("that trade was already sent");
    const piece = { trader, market, value: BigInt(value), blind: BigInt(blind), used: false };
    if (!sealOpensTo(sealFromText(seal), piece.value, piece.blind)) throw new Error("the piece doesn't match its seal");
    pieces.set(id, piece);
    return { ok: true };
  },
  "/total"({ market, ids }) {
    if (new Set(ids).size !== ids.length) throw new Error("the same trade is listed twice");
    const group = ids.map((id) => pieces.get(id));
    if (group.some((p) => !p || p.market !== market)) throw new Error("a trade in the group is unknown");
    if (group.some((p) => p.used)) throw new Error("a trade was already counted in an earlier total");
    const traders = new Set(group.map((p) => p.trader)).size;
    if (traders < GROUP) throw new Error(`only ${traders} traders in the group, ${GROUP} needed`);
    for (const p of group) p.used = true;
    return { value: String(sum(group.map((p) => p.value))), blind: String(sum(group.map((p) => p.blind))) };
  },
  // For the test only: what this company could write down about a trade.
  "/what-i-know"({ id }) {
    const p = pieces.get(id);
    return { value: String(p.value) };
  },
};

const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    let status = 200;
    let answer;
    try {
      if (!routes[req.url]) throw new Error("no such request");
      answer = routes[req.url](JSON.parse(body));
    } catch (error) {
      status = 400;
      answer = { error: error.message };
    }
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(answer));
  });
});
server.listen(0, "127.0.0.1", () => process.send?.({ name: NAME, port: server.address().port }));
process.on("disconnect", () => process.exit(0));
