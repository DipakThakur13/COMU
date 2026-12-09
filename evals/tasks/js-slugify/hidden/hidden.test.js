import test from "node:test";
import assert from "node:assert/strict";
import { excerpt, slugify } from "../src/text.js";

test("basic", () => {
  assert.equal(slugify("Hello World"), "hello-world");
});
test("accents and symbols", () => {
  assert.equal(slugify("  Crème Brûlée!! Recipe  "), "creme-brulee-recipe");
  assert.equal(slugify("C++ & Rust: 2024 edition"), "c-rust-2024-edition");
  assert.equal(slugify("Ünïcödé — tëst"), "unicode-test");
  assert.equal(slugify("--already--slugged--"), "already-slugged");
});
test("maxLength cuts at a word boundary", () => {
  assert.equal(slugify("a very long title indeed", { maxLength: 12 }), "a-very-long");
  assert.equal(slugify("a very long title indeed", { maxLength: 100 }), "a-very-long-title-indeed");
  assert.equal(slugify("supercalifragilistic", { maxLength: 5 }), "super");
  assert.ok(slugify("one two three four five six", { maxLength: 9 }).length <= 9);
});
test("untitled", () => {
  assert.equal(slugify("!!!"), "untitled");
  assert.equal(slugify(""), "untitled");
});
test("excerpt unchanged", () => {
  assert.equal(excerpt("one two", 5), "one two");
  assert.equal(excerpt("a b c d", 2), "a b…");
  assert.equal(excerpt("  spaced   out  ", 5), "spaced out");
});
