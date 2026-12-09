const test = require("node:test");
const assert = require("node:assert/strict");
const legacy = require("../src/legacy.js");

test("formats a line", () => {
  assert.equal(legacy.formatInvoiceLine({ name: "pen", qty: 2, price: 1.5 }), "2 x pen @ 1.50 = 3.00");
});
