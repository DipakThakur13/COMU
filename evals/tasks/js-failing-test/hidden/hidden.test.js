import test from "node:test";
import assert from "node:assert/strict";
import { formatCents, toCents } from "../src/money.js";
import { Cart } from "../src/cart.js";

test("toCents rounds to the nearest cent", () => {
  assert.equal(toCents(19.99), 1999);
  assert.equal(toCents(0.1 + 0.2), 30);
  assert.equal(toCents(1.005 * 1000), 100500);
  assert.equal(toCents(-4.35), -435);
  assert.equal(toCents(0.29), 29);
});
test("format", () => {
  assert.equal(formatCents(-5), "-$0.05");
  assert.equal(formatCents(123456, "EUR"), "EUR 1234.56");
});
test("cart", () => {
  assert.equal(new Cart().add("a", 0.29, 100).summary(), "$29.00");
  assert.equal(new Cart().add("b", 19.99, 3).summary(), "$59.97");
});
