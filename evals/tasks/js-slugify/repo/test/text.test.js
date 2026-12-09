import test from "node:test";
import assert from "node:assert/strict";
import { excerpt, slugify } from "../src/text.js";

test("slugify joins words with hyphens", () => {
  assert.equal(slugify("Hello World"), "hello-world");
});

test("excerpt keeps short text and shortens long text", () => {
  assert.equal(excerpt("one two", 5), "one two");
  assert.equal(excerpt("a b c d", 2), "a b…");
});
