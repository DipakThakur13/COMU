import test from "node:test";
import assert from "node:assert/strict";
import { computeTotals } from "../src/totals.js";

test("an order without a coupon", () => {
  const t = computeTotals({ items: [{ sku: "tee", qty: 2 }], region: "NY" });
  assert.equal(t.subtotal, 4000);
  assert.equal(t.discount, 0);
  assert.equal(t.tax, 320);
  assert.equal(t.shipping, 599);
  assert.equal(t.total, 4919);
});

test("free shipping from $50", () => {
  const t = computeTotals({ items: [{ sku: "tee", qty: 3 }], region: "CA" });
  assert.equal(t.shipping, 0);
});
