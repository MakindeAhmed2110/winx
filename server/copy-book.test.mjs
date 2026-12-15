// node --test server/copy-book.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { ageWaiting, newState, prune, spentToday, takeClose, takeOpen, totals } from "./copy-book.ts";

const NOW = 1_797_300_000;
const bookAt = (px, spread = 0) => ({
  bids: [{ px: px - spread / 2, sz: 100 }],
  asks: [{ px: px + spread / 2, sz: 100 }],
});
const open = (state, id, usd, { px = 40_000, entry = px, lev = 2, market = 1, now = NOW } = {}) =>
  takeOpen(state, { id, market, qty: usd / entry, entry, margin: Math.abs(usd) / lev, at: now }, lev, bookAt(px), now);
const near = (a, b, d = 1e-6) => assert.ok(Math.abs(a - b) <= d, `${a} is not ${b}`);

test("Anna long $40 and Ben short $30 leave a $10 long", () => {
  const s = newState(NOW, 0n);
  open(s, "anna", 40);
  open(s, "ben", -30);
  near(s.held[1] * 40_000, 10);
  // Price up 10%: Anna is owed $4, Ben lost $3, the copy makes the $1 between them.
  const { traders, copy } = totals(s, { 1: bookAt(44_000) });
  near(traders, 1);
  near(copy, 1);
});

test("closing everyone flattens the copy and its result matches the traders'", () => {
  const s = newState(NOW, 0n);
  open(s, "a", 40);
  takeClose(s, "a", 44_000, bookAt(44_000), NOW + 60);
  assert.equal(s.held[1], 0);
  const { traders, copy } = totals(s, {});
  near(traders, 4);
  near(copy, 4);
  assert.equal(s.closed, 1);
});

test("changes under $10 wait, then go out together", () => {
  const s = newState(NOW, 0n);
  open(s, "a", 6);
  assert.equal(s.orders.length, 0);
  open(s, "b", 6);
  assert.equal(s.orders.length, 1);
  near(s.held[1] * 40_000, 12);
});

test("a leftover under $10 can still be closed in full", () => {
  const s = newState(NOW, 0n);
  open(s, "a", 12);
  takeClose(s, "a", 20_000, bookAt(20_000), NOW);
  assert.equal(s.held[1], 0);
});

test("limits refuse a trade and leave the copy alone", () => {
  const s = newState(NOW, 0n);
  assert.match(open(s, "sol", 40, { market: 5 }).reason, /BTC and ETH/);
  assert.match(open(s, "lev", 40, { lev: 3 }).reason, /leverage/);
  assert.match(open(s, "big", 60).reason, /margin/);
  assert.match(open(s, "late", 40, { entry: 39_900 }).reason, /moved/);
  const noPrice = takeOpen(s, { id: "np", market: 1, qty: 0.001, entry: 40_000, margin: 20, at: NOW }, 2, undefined, NOW);
  assert.match(noPrice.reason, /No Hyperliquid price/);
  assert.equal(s.copied, 0);
  assert.equal(s.orders.length, 0);
  assert.equal(s.spent, 0);
});

test("at most 10 open trades", () => {
  const s = newState(NOW, 0n);
  for (let i = 0; i < 10; i++) assert.equal(open(s, `t${i}`, i % 2 ? -12 : 12).status, "open");
  assert.match(open(s, "t10", 12).reason, /already open/);
});

test("spending never passes $1 a day while opening, and resets the next day", () => {
  const s = newState(NOW, 0n);
  let copied = 0;
  for (let i = 0; i < 60; i++) {
    if (open(s, `t${i}`, 40).status === "open") copied++;
    takeClose(s, `t${i}`, 40_000, bookAt(40_000), NOW);
  }
  assert.ok(s.spent <= 1, String(s.spent));
  assert.equal(copied, 12);
  assert.equal(spentToday(s, NOW + 86_400), 0);
  assert.equal(open(s, "tomorrow", 40, { now: NOW + 86_400 }).status, "open");
});

test("reporting a trade twice counts it once", () => {
  const s = newState(NOW, 0n);
  open(s, "a", 40);
  open(s, "a", 40);
  assert.equal(s.copied, 1);
});

test("a trader loses at most their margin, but the copy can lose more", () => {
  const s = newState(NOW, 0n);
  open(s, "a", 40);
  takeClose(s, "a", 16_000, bookAt(16_000), NOW);
  const { traders, copy } = totals(s, {});
  near(traders, -20);
  near(copy, -24);
});

test("an unreported open is flagged after two minutes, and cleared if reported", () => {
  const s = newState(NOW, 0n);
  s.waiting.push({ id: "x", at: NOW });
  ageWaiting(s, NOW + 60);
  assert.equal(s.unseen.length, 0);
  ageWaiting(s, NOW + 121);
  assert.deepEqual(s.unseen, ["x"]);
  open(s, "x", 40);
  assert.equal(s.unseen.length, 0);
});

test("old trades are dropped but the totals stay", () => {
  const s = newState(NOW, 0n);
  open(s, "a", 40);
  takeClose(s, "a", 44_000, bookAt(44_000), NOW);
  prune(s, NOW + 31 * 86_400);
  assert.equal(s.trades.length, 0);
  near(totals(s, {}).copy, 4);
  assert.equal(s.closed, 1);
});
