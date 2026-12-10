import { test } from "node:test";
import assert from "node:assert/strict";
import { createLimiter } from "../src/limiter.js";

test("starts full and takes tokens", () => {
  const l = createLimiter({ capacity: 3, refillPerSecond: 1, now: () => 0 });
  assert.equal(l.tryTake(2), true);
  assert.equal(l.tryTake(2), false);
  assert.equal(l.tryTake(1), true);
});
