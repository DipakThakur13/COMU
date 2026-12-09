import test from "node:test";
import assert from "node:assert/strict";
import { Cart } from "../src/cart.js";

test("three books", () => {
  const cart = new Cart().add("book", 19.99, 3);
  assert.equal(cart.summary(), "$59.97");
});

test("discount", () => {
  const cart = new Cart().add("pen", 2.5, 4);
  assert.equal(cart.summary(10), "$9.00");
});
