import { test } from "node:test";
import assert from "node:assert/strict";
import { renderInvoice } from "../src/invoice.ts";

test("one line at a round rate", () => {
  assert.equal(
    renderInvoice([{ name: "Book", qty: 2, price: "10.00" }], "10"),
    "2 x Book @ 10.00 = 20.00\nSubtotal: 20.00\nTax (10%): 2.00\nTotal: 22.00"
  );
});
