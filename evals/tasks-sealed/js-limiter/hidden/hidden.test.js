import { test } from "node:test";
import assert from "node:assert/strict";
import { createLimiter } from "../src/limiter.js";
import { createClient } from "../src/client.js";

const clock = () => {
  let t = 1_000_000;
  return { now: () => t, advance: ms => (t += ms) };
};

test("starts full; takes and refuses", () => {
  const c = clock();
  const l = createLimiter({ capacity: 3, refillPerSecond: 1, now: c.now });
  assert.equal(l.available(), 3);
  assert.equal(l.tryTake(2), true);
  assert.equal(l.tryTake(2), false);
  assert.equal(l.available(), 1);
  assert.equal(l.tryTake(1), true);
  assert.equal(l.tryTake(), false);
});

test("tokens come back continuously, fractions included", () => {
  const c = clock();
  const l = createLimiter({ capacity: 4, refillPerSecond: 4, now: c.now });
  assert.equal(l.tryTake(4), true);
  c.advance(250);
  assert.equal(l.tryTake(1), true);
  assert.equal(l.tryTake(1), false);
  c.advance(100);
  assert.ok(Math.abs(l.available() - 0.4) < 1e-9);
  c.advance(100);
  assert.equal(l.tryTake(1), false);
  c.advance(60);
  assert.equal(l.tryTake(1), true);
});

test("fractions add up across many small steps", () => {
  const c = clock();
  const l = createLimiter({ capacity: 10, refillPerSecond: 3, now: c.now });
  assert.equal(l.tryTake(10), true);
  for (let i = 0; i < 10; i++) {
    c.advance(100);
    l.available();
  }
  assert.ok(Math.abs(l.available() - 3) < 1e-9);
  assert.equal(l.tryTake(3), true);
});

test("never holds more than capacity", () => {
  const c = clock();
  const l = createLimiter({ capacity: 5, refillPerSecond: 10, now: c.now });
  assert.equal(l.tryTake(1), true);
  c.advance(60_000);
  assert.equal(l.available(), 5);
  assert.equal(l.tryTake(5), true);
  assert.equal(l.tryTake(1), false);
});

test("an impossible take throws a RangeError", () => {
  const c = clock();
  const l = createLimiter({ capacity: 5, refillPerSecond: 1, now: c.now });
  for (const n of [6, 0, -1, 1.5, NaN, "2"]) {
    assert.throws(() => l.tryTake(n), RangeError, String(n));
  }
  assert.equal(l.available(), 5);
});

test("msUntil is 0 when the tokens are there, else whole milliseconds rounded up", () => {
  const c = clock();
  const l = createLimiter({ capacity: 4, refillPerSecond: 3, now: c.now });
  assert.equal(l.msUntil(4), 0);
  assert.equal(l.tryTake(4), true);
  assert.equal(l.msUntil(1), 334);
  assert.equal(l.msUntil(3), 1000);
  c.advance(100);
  assert.equal(l.msUntil(1), 234);
  c.advance(5000);
  assert.equal(l.msUntil(2), 0);
  assert.throws(() => l.msUntil(5), RangeError);
});

test("bad settings throw a RangeError", () => {
  assert.throws(() => createLimiter({ capacity: 0, refillPerSecond: 1 }), RangeError);
  assert.throws(() => createLimiter({ capacity: 2, refillPerSecond: -1 }), RangeError);
  assert.throws(() => createLimiter({ refillPerSecond: 1 }), RangeError);
});

test("the client still limits", async () => {
  const c = clock();
  const sent = [];
  const client = createClient(async req => (sent.push(req), { status: 200 }), { perSecond: 2, burst: 2, now: c.now });
  assert.equal((await client.request("a")).status, 200);
  assert.equal((await client.request("b")).status, 200);
  const refused = await client.request("c");
  assert.equal(refused.status, 429);
  assert.equal(refused.waitMs, 500);
  c.advance(500);
  assert.equal((await client.request("d")).status, 200);
  assert.deepEqual(sent, ["a", "b", "d"]);
});
