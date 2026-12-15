/**
 * How long would trades wait for a group of five, and what does Winx win or
 * lose meanwhile? Pretend traders on real Hyperliquid prices.
 *   node prototypes/private-total/wait.mjs
 *
 * Assumes: every trade is a different person, $20 to $40 in size, held about
 * 12 hours, 60% BTC and 40% ETH. A group needs five people in the same
 * market. Copies pay Hyperliquid's 0.045% fee and need $10 or more.
 * Leaves out: funding payments, slippage, and the cost of the three companies.
 */
const GROUP = 5;
const HOLD_H = 12;
const FEE = 0.00045;
const MIN_COPY = 10;
const RUNS = 300;

async function candles(coin) {
  const res = await fetch("https://api.hyperliquid.xyz/info", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "candleSnapshot",
      req: { coin, interval: "15m", startTime: Date.now() - 50 * 86_400_000, endTime: Date.now() },
    }),
  });
  return (await res.json()).map((c) => ({ t: c.t, p: Number(c.o) }));
}

/** Repeatable random numbers, so a run can be checked again. */
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const data = { BTC: await candles("BTC"), ETH: await candles("ETH") };
const start = Math.max(data.BTC[0].t, data.ETH[0].t);
const end = Math.min(data.BTC.at(-1).t, data.ETH.at(-1).t);
const days = (end - start) / 86_400_000;
function priceAt(market, t) {
  const list = data[market];
  const x = Math.min(Math.max((t - list[0].t) / 900_000, 0), list.length - 1.001);
  const i = Math.floor(x);
  return list[i].p + (list[i + 1].p - list[i].p) * (x - i);
}

/** One 50-day run. `skill` is how often traders pick the right side. */
function run(perDay, skill, seed) {
  const rnd = random(seed);
  const waits = [];
  let noCopy = 0;
  let withCopy = 0;
  let traded = 0;
  for (const [market, share] of [["BTC", 0.6], ["ETH", 0.4]]) {
    const events = [];
    const rate = (perDay * share) / 86_400_000;
    for (let t = start; ; ) {
      t += -Math.log(1 - rnd()) / rate;
      if (t >= end) break;
      const close = Math.min(t - Math.log(1 - rnd()) * HOLD_H * 3_600_000, end);
      const entry = priceAt(market, t);
      const rose = priceAt(market, close) > entry;
      const long = rnd() < skill ? rose : !rose;
      const size = (20 + rnd() * 20) * (long ? 1 : -1);
      traded += Math.abs(size);
      noCopy -= size * (priceAt(market, close) / entry - 1);
      events.push({ t, coins: size / entry });
      if (close < end) events.push({ t: close, coins: -size / entry });
    }
    events.sort((a, b) => a.t - b.t);
    let waiting = [];
    let owed = 0;
    let held = 0;
    let cash = 0;
    for (const e of events) {
      waiting.push(e);
      if (waiting.length < GROUP) continue;
      for (const w of waiting) waits.push((e.t - w.t) / 3_600_000);
      owed += waiting.reduce((a, w) => a + w.coins, 0);
      waiting = [];
      const p = priceAt(market, e.t);
      if (Math.abs(owed * p) < MIN_COPY) continue;
      cash -= owed * p + Math.abs(owed * p) * FEE;
      held += owed;
      owed = 0;
    }
    withCopy += cash + held * priceAt(market, end);
  }
  waits.sort((a, b) => a - b);
  return { noCopy, withCopy: noCopy + withCopy, traded, wait: waits[Math.floor(waits.length / 2)] ?? NaN, slow: waits[Math.floor(waits.length * 0.95)] ?? NaN };
}

const at = (list, q) => [...list].sort((a, b) => a - b)[Math.floor((list.length - 1) * q)];
const money = (n) => `${n < 0 ? "-" : "+"}$${Math.abs(n).toFixed(0)}`.padStart(8);
const time = (h) => (h < 1 ? `${Math.round(h * 60)} min` : `${h.toFixed(1)} h`).padStart(8);

console.log(`${days.toFixed(0)} days of real prices. BTC ${data.BTC[0].p} to ${data.BTC.at(-1).p}. ${RUNS} runs per line.`);
for (const [label, skill] of [["Traders pick sides at random", 0.5], ["Traders are good: right 60% of the time", 0.6]]) {
  console.log(`\n${label}`);
  console.log("trades/day | typical wait | slowest 5% | Winx WITHOUT copying: typical, bad luck | WITH copying: typical, bad luck | traded");
  for (const perDay of [5, 20, 100, 500]) {
    const runs = Array.from({ length: perDay === 500 ? 100 : RUNS }, (_, i) => run(perDay, skill, 1000 + i));
    const pick = (key, q) => at(runs.map((r) => r[key]).filter(Number.isFinite), q);
    console.log(
      `${String(perDay).padStart(10)} | ${time(pick("wait", 0.5))}     | ${time(pick("slow", 0.5))}   | ${money(pick("noCopy", 0.5))} ${money(pick("noCopy", 0.05))}                      | ${money(pick("withCopy", 0.5))} ${money(pick("withCopy", 0.05))}               | $${Math.round(pick("traded", 0.5)).toLocaleString("en-US")}`,
    );
  }
}
