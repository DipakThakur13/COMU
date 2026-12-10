import { test } from "node:test";
import assert from "node:assert/strict";
import { matches } from "../src/glob.js";

test("matches a plain name and a star", () => {
  assert.equal(matches("README.md", "README.md"), true);
  assert.equal(matches("*.md", "README.md"), true);
  assert.equal(matches("*.md", "README.txt"), false);
});
