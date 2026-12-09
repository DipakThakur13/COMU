const test = require("node:test");
const assert = require("node:assert/strict");
const legacy = require("../src/legacy.js");
const orig = require("./legacy.orig.js");

test("discounted line", () => {
  assert.equal(legacy.formatInvoiceLine({ name: "pen", qty: 2, price: 1.5, discountPercent: 10 }), "2 x pen @ 1.50 = 2.70 (-10%)");
  assert.equal(legacy.formatInvoiceLine({ name: "cap", qty: 1, price: 20, discountPercent: 25 }), "1 x cap @ 20.00 = 15.00 (-25%)");
});
test("undiscounted line unchanged", () => {
  assert.equal(legacy.formatInvoiceLine({ name: "pen", qty: 2, price: 1.5 }), "2 x pen @ 1.50 = 3.00");
  assert.equal(legacy.formatInvoiceLine({ name: "pen", qty: 2, price: 1.5, discountPercent: 0 }), "2 x pen @ 1.50 = 3.00");
});
test("invoiceTotal", () => {
  assert.equal(legacy.invoiceTotal([{ name: "a", qty: 2, price: 1.5, discountPercent: 10 }, { name: "b", qty: 3, price: 0.1 }]), 3);
  assert.equal(legacy.invoiceTotal([]), 0);
  assert.equal(typeof legacy.invoiceTotal([{ name: "a", qty: 1, price: 1 }]), "number");
});
test("every other function is untouched", () => {
  for (const [name, fn] of Object.entries(orig)) {
    if (name === "formatInvoiceLine") continue;
    assert.equal(typeof legacy[name], "function", `${name} missing`);
    for (const x of [0, 1, 7, -3, 12.5, null]) assert.deepEqual(legacy[name](x), fn(x), `${name}(${x})`);
  }
});
