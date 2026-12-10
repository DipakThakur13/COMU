import { test } from "node:test";
import assert from "node:assert/strict";
import * as semver from "../src/semver.js";
import { latest } from "../src/pick.js";

const { compare } = semver;
const ORDER = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0"];

test("prereleases in the order Semantic Versioning gives", () => {
  for (let i = 0; i < ORDER.length; i++) {
    for (let j = 0; j < ORDER.length; j++) {
      assert.equal(compare(ORDER[i], ORDER[j]), Math.sign(i - j), `${ORDER[i]} vs ${ORDER[j]}`);
    }
  }
});

test("plain versions as before", () => {
  assert.equal(compare("1.2.3", "1.2.4"), -1);
  assert.equal(compare("1.10.0", "1.9.9"), 1);
  assert.equal(compare("2.0.0", "2.0.0"), 0);
  assert.equal(compare("1.0.1-alpha", "1.0.0"), 1);
});

test("digits-only identifiers before others, and by value", () => {
  assert.equal(compare("1.0.0-1", "1.0.0-a"), -1);
  assert.equal(compare("1.0.0-alpha.9", "1.0.0-alpha.10"), -1);
  assert.equal(compare("1.0.0-alpha.Z", "1.0.0-alpha.a"), -1);
});

test("build metadata is ignored", () => {
  assert.equal(compare("1.0.0+a", "1.0.0+b"), 0);
  assert.equal(compare("1.0.0-rc.1+x.7", "1.0.0-rc.1"), 0);
  assert.equal(compare("1.0.0+20240101", "1.0.1"), -1);
});

test("invalid versions throw", () => {
  for (const bad of ["1.2", "1.2.3-", "1.2.3-alpha..1", "a.b.c", "1.2.3+", "1.2.3 -beta"]) {
    assert.throws(() => compare(bad, "1.0.0"), { message: `invalid version: ${bad}` }, bad);
  }
});

test("caret ranges", () => {
  const { satisfies } = semver;
  assert.equal(satisfies("1.9.9", "^1.2.3"), true);
  assert.equal(satisfies("2.0.0", "^1.2.3"), false);
  assert.equal(satisfies("1.2.2", "^1.2.3"), false);
  assert.equal(satisfies("0.2.9", "^0.2.3"), true);
  assert.equal(satisfies("0.3.0", "^0.2.3"), false);
  assert.equal(satisfies("0.0.3", "^0.0.3"), true);
  assert.equal(satisfies("0.0.4", "^0.0.3"), false);
});

test("tilde, comparators, sets and alternatives", () => {
  const { satisfies } = semver;
  assert.equal(satisfies("1.2.9", "~1.2.3"), true);
  assert.equal(satisfies("1.3.0", "~1.2.3"), false);
  assert.equal(satisfies("1.5.0", ">1.2.3 <=1.5.0"), true);
  assert.equal(satisfies("1.5.1", ">1.2.3 <=1.5.0"), false);
  assert.equal(satisfies("1.2.3", ">1.2.3"), false);
  assert.equal(satisfies("1.2.3", "1.2.3"), true);
  assert.equal(satisfies("1.2.3", "=1.2.3"), true);
  assert.equal(satisfies("1.2.4", "1.2.3"), false);
  assert.equal(satisfies("3.1.0", "^1.0.0 || >=3.0.0 <4.0.0"), true);
  assert.equal(satisfies("2.1.0", "^1.0.0 || >=3.0.0 <4.0.0"), false);
  assert.equal(satisfies("1.2.3+build.1", "1.2.3"), true);
});

test("prereleases satisfy only a set that names one on the same version", () => {
  const { satisfies } = semver;
  assert.equal(satisfies("1.3.0-beta.1", "^1.2.0"), false);
  assert.equal(satisfies("1.2.4-rc.1", ">=1.2.4-beta.1"), true);
  assert.equal(satisfies("1.2.4-alpha", ">=1.2.4-beta.1"), false);
  assert.equal(satisfies("1.2.5-rc.1", ">=1.2.4-beta.1"), false);
  assert.equal(satisfies("1.2.3-beta.4", "^1.2.3-beta.2"), true);
  assert.equal(satisfies("2.0.0-alpha", "^1.2.3-beta.2"), false);
  assert.equal(satisfies("1.0.0-rc.1", "<1.0.0 || 1.0.0-rc.1"), true);
});

test("latest orders prereleases", () => {
  assert.equal(latest(["1.0.0-rc.1", "0.9.0", "1.0.0-beta"]), "1.0.0-rc.1");
  assert.equal(latest(["1.0.0", "1.0.0-rc.1"]), "1.0.0");
  assert.equal(latest(["1.2.0", "1.10.0", "1.9.0"]), "1.10.0");
});
