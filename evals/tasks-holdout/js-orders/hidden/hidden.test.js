import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { computeTotals } from "../src/totals.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const totals = (items, coupon, region = "NY") => computeTotals({ items, coupon, region });

test("the reported order", () => {
  const t = totals([{ sku: "mug", qty: 3 }], "MUG10");
  assert.equal(t.subtotal, 3600);
  assert.equal(t.discount, 360);
  assert.equal(t.tax, 259);
  assert.equal(t.shipping, 599);
  assert.equal(t.total, 4098);
});

test("the receipt for the reported order", () => {
  const r = spawnSync(process.execPath, [join(ROOT, "src/cli.js"), join(ROOT, "examples/three-mugs.json")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "3 x Mug  $36.00\nSubtotal: $36.00\nDiscount: -$3.60\nTax: $2.59\nShipping: $5.99\nTotal: $40.98\n");
});

test("a percent coupon covers every unit, and only its category", () => {
  const t = totals([{ sku: "mug", qty: 2 }, { sku: "mug-xl", qty: 1 }, { sku: "tee", qty: 1 }], "MUG10");
  assert.equal(t.subtotal, 6000);
  assert.equal(t.discount, 400);
  assert.equal(t.tax, 448);
  assert.equal(t.shipping, 0);
  assert.equal(t.total, 6048);
});

test("a single unit was already right", () => {
  const t = totals([{ sku: "cap", qty: 1 }], "WEAR20", "CA");
  assert.equal(t.discount, 300);
  assert.equal(t.tax, 87);
  assert.equal(t.total, 1500 - 300 + 87 + 799);
});

test("a fixed coupon lowers the taxed amount", () => {
  const t = totals([{ sku: "sticker", qty: 4 }], "SAVE5", "CA");
  assert.equal(t.subtotal, 1400);
  assert.equal(t.discount, 500);
  assert.equal(t.tax, 65);
  assert.equal(t.total, 1400 - 500 + 65 + 799);
});

test("a fixed coupon never goes below zero, and no tax is due then", () => {
  const t = totals([{ sku: "sticker", qty: 1 }], "SAVE5");
  assert.equal(t.discount, 350);
  assert.equal(t.tax, 0);
  assert.equal(t.total, 599);
});

test("shipping is still free from $50 before discounts, and not taxed", () => {
  const t = totals([{ sku: "tee", qty: 3 }], "WEAR20");
  assert.equal(t.subtotal, 6000);
  assert.equal(t.discount, 1200);
  assert.equal(t.shipping, 0);
  assert.equal(t.tax, 384);
  assert.equal(t.total, 5184);
});

test("orders without a coupon are unchanged", () => {
  const t = totals([{ sku: "tee", qty: 2 }], undefined);
  assert.equal(t.tax, 320);
  assert.equal(t.total, 4919);
  const u = totals([{ sku: "mug", qty: 3 }], "NOPE", "OR");
  assert.equal(u.discount, 0);
  assert.equal(u.tax, 0);
  assert.equal(u.total, 3600 + 799);
});
