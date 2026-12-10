import { test } from "node:test";
import assert from "node:assert/strict";
import { compare } from "../src/semver.js";
import { latest } from "../src/pick.js";

test("compares plain versions part by part", () => {
  assert.equal(compare("1.2.3", "1.2.4"), -1);
  assert.equal(compare("1.10.0", "1.9.9"), 1);
  assert.equal(compare("2.0.0", "2.0.0"), 0);
});

test("latest picks the highest", () => {
  assert.equal(latest(["1.2.0", "1.10.0", "1.9.0"]), "1.10.0");
});
