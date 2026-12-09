import test from "node:test";
import assert from "node:assert/strict";
import { LRUCache } from "../src/lru.js";

function clock() {
  let t = 1000;
  const now = () => t;
  now.advance = ms => { t += ms; };
  return now;
}

test("constructor validates max", () => {
  for (const max of [0, -1, 1.5, undefined, "3"]) assert.throws(() => new LRUCache({ max }), RangeError);
  assert.ok(new LRUCache({ max: 1 }));
});

test("evicts the least recently used", () => {
  const c = new LRUCache({ max: 2 });
  assert.equal(c.set("a", 1), c);
  c.set("b", 2);
  assert.equal(c.get("a"), 1);
  c.set("c", 3);
  assert.equal(c.get("b"), undefined);
  assert.deepEqual(c.keys(), ["c", "a"]);
});

test("has does not change recency; overwrite refreshes it", () => {
  const c = new LRUCache({ max: 2 });
  c.set("a", 1).set("b", 2);
  assert.equal(c.has("a"), true);
  c.set("c", 3);
  assert.equal(c.has("a"), false);
  c.set("b", 20);
  c.set("d", 4);
  assert.deepEqual(c.keys(), ["d", "b"]);
  assert.equal(c.get("b"), 20);
});

test("default and per-entry ttl", () => {
  const now = clock();
  const c = new LRUCache({ max: 5, ttlMs: 100, now });
  c.set("a", 1);
  c.set("b", 2, { ttlMs: 500 });
  now.advance(99);
  assert.equal(c.get("a"), 1);
  now.advance(1);
  assert.equal(c.get("a"), undefined);
  assert.equal(c.has("b"), true);
  assert.equal(c.size, 1);
  assert.deepEqual(c.keys(), ["b"]);
  now.advance(400);
  assert.equal(c.has("b"), false);
  assert.equal(c.size, 0);
});

test("no ttl means no expiry", () => {
  const now = clock();
  const c = new LRUCache({ max: 2, now });
  c.set("a", 1);
  now.advance(1e9);
  assert.equal(c.get("a"), 1);
});

test("delete and clear", () => {
  const c = new LRUCache({ max: 3 });
  c.set("a", 1).set("b", 2);
  assert.equal(c.delete("a"), true);
  assert.equal(c.delete("a"), false);
  assert.equal(c.size, 1);
  c.clear();
  assert.equal(c.size, 0);
  assert.deepEqual(c.keys(), []);
});

test("stores falsy values", () => {
  const c = new LRUCache({ max: 3 });
  c.set("z", 0).set("n", null).set("f", false);
  assert.equal(c.get("z"), 0);
  assert.equal(c.get("f"), false);
  assert.equal(c.has("n"), true);
});
