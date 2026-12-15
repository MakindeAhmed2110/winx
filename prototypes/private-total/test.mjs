/**
 * Runs three companies as separate programs, sends them pretend trades and
 * then tries to cheat.   node prototypes/private-total/test.mjs
 */
import { fork } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { addSeals, COMPANIES, randomNumber, sealOpensTo, sealToText, split, sum, unwrap, wrap } from "./pieces.mjs";

const GROUP = 5;
const usd = (cents) => `$${(Math.abs(Number(cents)) / 100).toFixed(2)}`;
const side = (cents) => (cents === 0n ? "nothing to copy" : `${usd(cents)} ${cents > 0n ? "long" : "short"}`);

let failed = 0;
function check(what, ok, detail = "") {
  if (!ok) failed++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}${detail ? `: ${detail}` : ""}`);
}

const companies = await Promise.all(
  ["A", "B", "C"].map(
    (name) =>
      new Promise((resolve) => {
        const child = fork(fileURLToPath(new URL("./company.mjs", import.meta.url)), {
          env: { ...process.env, COMPANY: name, GROUP: String(GROUP) },
        });
        child.once("message", ({ port }) => resolve({ name, child, url: `http://127.0.0.1:${port}` }));
      }),
  ),
);
async function ask(i, path, body) {
  const res = await fetch(companies[i].url + path, { method: "POST", body: JSON.stringify(body) });
  const answer = await res.json();
  if (!res.ok) throw new Error(answer.error);
  return answer;
}
const refusal = (promise) => promise.then(() => null, (error) => error.message);

/** The public board: which trades exist, and their seals. No sizes or sides. */
const board = new Map();

/** What Anna's app would do. `tamper` lets the test send something dishonest. */
async function sendTrade(trader, cents, { market = "BTC", tamper } = {}) {
  const id = randomUUID();
  const { pieces, seals } = split(cents);
  if (tamper) tamper(pieces);
  board.set(id, { market, seals });
  await Promise.all(
    pieces.map((p, i) =>
      ask(i, "/piece", { id, trader, market, value: String(p.value), blind: String(p.blind), seal: sealToText(seals[i]) }),
    ),
  );
  return id;
}

/** What Winx would do: ask all three, add up, and check against the public seals. */
async function groupTotal(ids, { market = "BTC", tamper } = {}) {
  const answers = await Promise.all(companies.map((_, i) => ask(i, "/total", { market, ids })));
  const parts = answers.map((a) => ({ value: BigInt(a.value), blind: BigInt(a.blind) }));
  if (tamper) tamper(parts);
  const liars = parts
    .map((part, i) => (sealOpensTo(addSeals(ids.map((id) => board.get(id).seals[i])), part.value, part.blind) ? null : companies[i].name))
    .filter(Boolean);
  if (liars.length) throw new Error(`company ${liars.join(", ")} gave a wrong sum`);
  return unwrap(sum(parts.map((p) => p.value)));
}

console.log("\n1. Does the total come out right?");
{
  const trades = [["Anna", 4000], ["Ben", -3000], ["Carla", 2000], ["Dan", -4000], ["Eva", 3500]];
  const ids = [];
  for (const [trader, cents] of trades) ids.push(await sendTrade(trader, cents));
  console.log(`  Trades sent: ${trades.map(([t, c]) => `${t} ${side(BigInt(c))}`).join(", ")}`);
  const seen = await Promise.all(companies.map((_, i) => ask(i, "/what-i-know", { id: ids[0] })));
  seen.forEach((s, i) => console.log(`  Company ${companies[i].name} sees this for Anna: ${s.value.slice(0, 22)}…`));
  const total = await groupTotal(ids);
  check("five trades", total === 2500n, `Winx learns only "${side(total)}"`);
}
{
  let wrong = 0;
  for (let round = 0; round < 40; round++) {
    const ids = [];
    let expected = 0n;
    const count = randomInt(GROUP, 13);
    for (let i = 0; i < count; i++) {
      const cents = randomInt(1000, 4001) * (randomInt(2) ? 1 : -1);
      expected += BigInt(cents);
      ids.push(await sendTrade(`r${round}-${i}`, cents));
    }
    if ((await groupTotal(ids)) !== expected) wrong++;
  }
  check("40 random groups", wrong === 0, `${40 - wrong} of 40 exactly right`);
}

console.log("\n2. Can a company, or two together, work out a side?");
{
  const n = 20_000;
  const right = { one: 0, two: 0 };
  for (let i = 0; i < n; i++) {
    const long = randomInt(2) === 1;
    // Only the numbers matter here, so skip making seals.
    const a = randomNumber();
    const b = randomNumber();
    const c = wrap((long ? 4000n : -4000n) - a - b);
    const looksLong = (x) => unwrap(x) > 0n;
    if (looksLong(c) === long) right.one++;
    if (looksLong(wrap(b + c)) === long) right.two++;
  }
  const pct = (x) => `${((x / n) * 100).toFixed(1)}%`;
  const coin = (x) => Math.abs(x / n - 0.5) < 0.015;
  check("one company guessing long or short", coin(right.one), `${pct(right.one)} right, 50% is a coin flip`);
  check("two companies sharing pieces", coin(right.two), `${pct(right.two)} right`);
  const { pieces } = split(4000);
  check("all three sharing pieces", unwrap(sum(pieces.map((p) => p.value))) === 4000n, "they CAN read the trade, as expected");
}

console.log("\n3. Are cheaters caught?");
{
  const bad = await refusal(sendTrade("Mallory", 4000, { tamper: (p) => (p[1].value = wrap(p[1].value + 1_000_000n)) }));
  check("a trader sending a fake piece", Boolean(bad), bad);
  const ids = [];
  for (let i = 0; i < GROUP; i++) ids.push(await sendTrade(`c${i}`, 1500));
  const few = await refusal(groupTotal(ids.slice(0, 4)));
  check("asking for a group of four", Boolean(few), few);
  const lied = await refusal(groupTotal(ids, { tamper: (parts) => (parts[2].value = wrap(parts[2].value + 5000n)) }));
  check("a company lying about its sum", lied === "company C gave a wrong sum", lied);
  const again = await refusal(groupTotal(ids));
  check("counting the same trades twice", Boolean(again), again);
  const solo = [];
  for (let i = 0; i < GROUP; i++) solo.push(await sendTrade("Anna", 1000));
  const one = await refusal(groupTotal(solo));
  check("one trader posing as a group", Boolean(one), one);
}

console.log("\n4. Attacks this version does NOT stop");
{
  // Winx invents four traders whose numbers it knows, and subtracts them.
  const fakes = [1000, -1000, 2000, -2000];
  const ids = [];
  for (const [i, cents] of fakes.entries()) ids.push(await sendTrade(`fake${i}`, cents));
  ids.push(await sendTrade("Anna", -3700));
  const total = await groupTotal(ids);
  const anna = total - BigInt(fakes.reduce((a, b) => a + b, 0));
  console.log(`  KNOWN GAP  Winx adds 4 fake traders around Anna and reads her trade: ${side(anna)}`);

  const huge = [];
  for (let i = 0; i < GROUP - 1; i++) huge.push(await sendTrade(`h${i}`, 1000));
  huge.push(await sendTrade("Mallory", 100_000_000));
  console.log(`  KNOWN GAP  Mallory claims a $1,000,000 trade with no deposit. Total: ${side(await groupTotal(huge))}`);
}

console.log("\n5. Is it fast enough?");
{
  const t0 = performance.now();
  const many = Array.from({ length: 200 }, (_, i) => split(i));
  const splitMs = (performance.now() - t0) / many.length;
  const ids = [];
  const t1 = performance.now();
  for (let i = 0; i < 200; i++) ids.push(await sendTrade(`s${i}`, 1000 + i));
  const sendMs = (performance.now() - t1) / 200;
  const t2 = performance.now();
  await groupTotal(ids);
  console.log(`  Split one trade: ${splitMs.toFixed(1)} ms. Send it to ${COMPANIES} companies: ${sendMs.toFixed(1)} ms. Total for 200 trades: ${(performance.now() - t2).toFixed(0)} ms.`);
}

for (const c of companies) c.child.disconnect();
console.log(failed ? `\n${failed} CHECKS FAILED` : "\nAll checks passed, apart from the known gaps in part 4.");
process.exitCode = failed ? 1 : 0;
