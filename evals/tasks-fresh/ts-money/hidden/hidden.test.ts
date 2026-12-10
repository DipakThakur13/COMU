import { test } from "node:test";
import assert from "node:assert/strict";
import { renderInvoice } from "../src/invoice.ts";

const render = (lines: Array<[number, string, string]>, rate: string) =>
  renderInvoice(lines.map(([qty, name, price]) => ({ qty, name, price })), rate).split("\n");

test("the customer's invoice", () => {
  assert.deepEqual(render([[3, "Sticker", "0.06"], [2, "Chair", "1049.99"], [1, "Lamp", "10.10"]], "8.25"), [
    "3 x Sticker @ 0.06 = 0.18",
    "2 x Chair @ 1,049.99 = 2,099.98",
    "1 x Lamp @ 10.10 = 10.10",
    "Subtotal: 2,110.26",
    "Tax (8.25%): 174.10",
    "Total: 2,284.36"
  ]);
});

test("tax once on the subtotal, not line by line", () => {
  assert.deepEqual(render([[1, "A", "0.06"], [1, "B", "0.06"], [1, "C", "0.06"]], "8.25").slice(4), ["Tax (8.25%): 0.01", "Total: 0.19"]);
});

test("a half cent rounds away from zero", () => {
  assert.deepEqual(render([[1, "Lamp", "10.10"]], "5").slice(1), ["Subtotal: 10.10", "Tax (5%): 0.51", "Total: 10.61"]);
  assert.deepEqual(render([[1, "Pen", "1.00"]], "0.5").slice(2), ["Tax (0.5%): 0.01", "Total: 1.01"]);
  assert.deepEqual(render([[1, "Refund", "-10.10"]], "5").slice(1), ["Subtotal: -10.10", "Tax (5%): -0.51", "Total: -10.61"]);
});

test("line totals exact to the cent", () => {
  assert.deepEqual(render([[3, "Widget", "19.99"], [7, "Cable", "0.10"]], "0"), [
    "3 x Widget @ 19.99 = 59.97",
    "7 x Cable @ 0.10 = 0.70",
    "Subtotal: 60.67",
    "Tax (0%): 0.00",
    "Total: 60.67"
  ]);
  assert.equal(render([[100, "Bolt", "1.10"]], "0")[0], "100 x Bolt @ 1.10 = 110.00");
});

test("thousands, millions and credits", () => {
  assert.deepEqual(render([[1000, "Server", "1234.56"], [1, "Credit", "-234.56"]], "0"), [
    "1000 x Server @ 1,234.56 = 1,234,560.00",
    "1 x Credit @ -234.56 = -234.56",
    "Subtotal: 1,234,325.44",
    "Tax (0%): 0.00",
    "Total: 1,234,325.44"
  ]);
});

test("never -0.00", () => {
  assert.deepEqual(render([[1, "A", "-0.10"], [1, "B", "-0.20"], [1, "C", "0.30"]], "8.25").slice(3), ["Subtotal: 0.00", "Tax (8.25%): 0.00", "Total: 0.00"]);
  assert.equal(render([[1, "Tiny credit", "-0.04"]], "10")[2], "Tax (10%): 0.00");
});

test("rates with three decimals", () => {
  assert.deepEqual(render([[1, "Meal", "100.00"]], "8.875").slice(2), ["Tax (8.875%): 8.88", "Total: 108.88"]);
  assert.deepEqual(render([[2, "Meal", "0.04"]], "6.25").slice(2), ["Tax (6.25%): 0.01", "Total: 0.09"]);
});

test("the old layout is kept", () => {
  assert.deepEqual(render([[2, "Book", "10.00"]], "10"), ["2 x Book @ 10.00 = 20.00", "Subtotal: 20.00", "Tax (10%): 2.00", "Total: 22.00"]);
});
