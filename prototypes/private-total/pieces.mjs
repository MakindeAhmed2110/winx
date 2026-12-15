/**
 * Splitting a trade into three pieces that only mean something together.
 *
 * A trade is one signed number in cents: +4000 is a $40 long, -3000 a $30
 * short. Each piece is random over the whole number field, so one or two
 * pieces say nothing about the trade. Adding is done piece by piece.
 *
 * Each piece also gets a public "seal" (a Pedersen commitment). A seal hides
 * the number but can't be reopened as a different one, and seals add up the
 * same way the numbers do. That is how a wrong piece or a wrong total is
 * caught without anybody showing a trade.
 *
 * PROTOTYPE. Not audited, not connected to the app, the contracts or money.
 */
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";

// viem already ships this audited curve library, so nothing new is installed.
const load = createRequire(createRequire(import.meta.url).resolve("viem"));
const { secp256k1, hashToCurve } = load("@noble/curves/secp256k1");

const Point = secp256k1.ProjectivePoint;
/** Pieces are added and wrapped around at this number (the curve's order). */
export const ORDER = secp256k1.CURVE.n;
export const COMPANIES = 3;

const G = Point.BASE;
/** A second base point nobody knows a shortcut to, which is what hides the number. */
const H = Point.fromAffine(hashToCurve(new TextEncoder().encode("winx/private-total/v1")).toAffine());
Point.BASE._setWindowSize?.(8);
H._setWindowSize?.(8);

export const wrap = (n) => ((n % ORDER) + ORDER) % ORDER;
/** Back to a signed number of cents. */
export const unwrap = (n) => (n > ORDER / 2n ? n - ORDER : n);
export const sum = (list) => list.reduce((a, b) => wrap(a + b), 0n);

export function randomNumber() {
  // 48 random bytes reduced to 32: no measurable bias.
  return wrap(BigInt(`0x${randomBytes(48).toString("hex")}`));
}

const times = (point, n) => (n === 0n ? Point.ZERO : point.multiply(n));
export const seal = (value, blind) => times(G, wrap(value)).add(times(H, wrap(blind)));
export const addSeals = (list) => list.reduce((a, b) => a.add(b), Point.ZERO);
export const sealToText = (point) => (point.equals(Point.ZERO) ? "0" : point.toHex(true));
export const sealFromText = (text) => (text === "0" ? Point.ZERO : Point.fromHex(text));
export const sealOpensTo = (point, value, blind) => point.equals(seal(value, blind));

/** Splits a signed number of cents. `seals[i]` is public, `pieces[i]` goes to company i only. */
export function split(cents) {
  const pieces = [];
  let valueLeft = wrap(BigInt(cents));
  for (let i = 0; i < COMPANIES; i++) {
    const last = i === COMPANIES - 1;
    const value = last ? valueLeft : randomNumber();
    valueLeft = wrap(valueLeft - value);
    pieces.push({ value, blind: randomNumber() });
  }
  return { pieces, seals: pieces.map((p) => seal(p.value, p.blind)) };
}
