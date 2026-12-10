#!/usr/bin/env node
// node src/cli.js order.json  -> prints the receipt
import { readFileSync } from "node:fs";
import { parseOrder } from "./parse.js";
import { validateOrder } from "./validate.js";
import { computeTotals } from "./totals.js";
import { renderReceipt } from "./receipt.js";

const file = process.argv[2];
if (!file) {
  console.error("usage: node src/cli.js <order.json>");
  process.exit(2);
}
const order = parseOrder(readFileSync(file, "utf8"));
const errors = validateOrder(order);
if (errors.length) {
  for (const e of errors) console.error(e);
  process.exit(1);
}
console.log(renderReceipt(computeTotals(order)));
