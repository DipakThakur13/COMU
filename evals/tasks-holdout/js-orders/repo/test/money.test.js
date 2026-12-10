import test from "node:test";
import assert from "node:assert/strict";
import { formatCents, percentOf } from "../src/money.js";

test("formatCents", () => {
  assert.equal(formatCents(4367), "$43.67");
  assert.equal(formatCents(5), "$0.05");
  assert.equal(formatCents(-120), "-$1.20");
});

test("percentOf rounds to the cent", () => {
  assert.equal(percentOf(1200, 10), 120);
  assert.equal(percentOf(1250, 10), 125);
  assert.equal(percentOf(333, 10), 33);
});
