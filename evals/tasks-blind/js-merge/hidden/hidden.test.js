import { test } from "node:test";
import assert from "node:assert/strict";
import { merge } from "../src/merge.js";
import { loadConfig, DEFAULTS } from "../src/config.js";

test("nested plain objects merge at every depth, later layers winning", () => {
  const out = merge({ a: { b: { c: 1, d: 2 }, e: 1 } }, { a: { b: { d: 3 } } }, { a: { f: 4 } });
  assert.deepEqual(out, { a: { b: { c: 1, d: 3 }, e: 1, f: 4 } });
});

test("a plain object replaces a non-object and the other way round", () => {
  assert.deepEqual(merge({ a: 1 }, { a: { b: 2 } }), { a: { b: 2 } });
  assert.deepEqual(merge({ a: { b: 2 } }, { a: 1 }), { a: 1 });
  assert.deepEqual(merge({ a: { b: 2 } }, { a: "x" }), { a: "x" });
});

test("arrays replace, they do not merge", () => {
  assert.deepEqual(merge({ a: [1, 2, 3] }, { a: [9] }), { a: [9] });
  assert.deepEqual(merge({ a: { b: 1 } }, { a: [1] }), { a: [1] });
  assert.deepEqual(merge({ a: [1] }, { a: { b: 1 } }), { a: { b: 1 } });
});

test("undefined leaves the earlier value, null replaces it", () => {
  assert.deepEqual(merge({ a: 1, b: { c: 1 } }, { a: undefined, b: undefined }), { a: 1, b: { c: 1 } });
  assert.deepEqual(merge({ a: 1, b: { c: 1 } }, { a: null, b: null }), { a: null, b: null });
  assert.equal(Object.prototype.hasOwnProperty.call(merge({}, { a: undefined }), "a"), false);
});

test("other objects are used as they are, not copied", () => {
  class Point { constructor() { this.x = 1; } }
  const when = new Date(0);
  const map = new Map([["k", 1]]);
  const point = new Point();
  const out = merge({ when: { y: 1 }, map: { z: 1 } }, { when, map, point });
  assert.equal(out.when, when);
  assert.equal(out.map, map);
  assert.equal(out.point, point);
});

test("dangerous keys are skipped at every depth", () => {
  const out = merge({}, JSON.parse('{"__proto__": {"polluted": 1}, "a": {"__proto__": {"polluted": 2}, "constructor": {"prototype": {"polluted": 3}}}}'));
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
  assert.equal(Object.getPrototypeOf(out), Object.prototype);
  assert.equal(Object.getPrototypeOf(out.a), Object.prototype);
  assert.equal(out.polluted, undefined);
  assert.equal(out.a.polluted, undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(out.a, "constructor"), false);
  assert.deepEqual(Object.keys(merge({ prototype: 1, constructor: 2, ok: 3 })), ["ok"]);
});

test("layers made by Object.create(null) are plain", () => {
  const bare = Object.create(null);
  bare.a = { b: 1 };
  assert.deepEqual(merge({ a: { c: 2 } }, bare), { a: { b: 1, c: 2 } });
});

test("missing layers are skipped, and other layers throw a TypeError", () => {
  assert.deepEqual(merge(undefined, { a: 1 }, null), { a: 1 });
  assert.deepEqual(merge(), {});
  for (const bad of [1, "x", [1], new Date(0), new Map(), true]) assert.throws(() => merge({}, bad), TypeError);
});

test("the layers are never modified", () => {
  const a = { x: { y: [1, { z: 1 }] }, k: 1 };
  const b = { x: { y: [2], w: { v: 1 } }, k: undefined };
  const before = JSON.stringify([a, b]);
  merge(a, b);
  assert.equal(JSON.stringify([a, b]), before);
});

test("the result shares no plain object or array with the layers", () => {
  const a = { x: { y: 1 }, list: [{ n: 1 }], only: { deep: { er: [1] } } };
  const out = merge(a);
  out.x.y = 2;
  out.list[0].n = 2;
  out.list.push(3);
  out.only.deep.er.push(2);
  assert.deepEqual(a, { x: { y: 1 }, list: [{ n: 1 }], only: { deep: { er: [1] } } });
  const b = { arr: [1] };
  const out2 = merge({}, b);
  out2.arr.push(2);
  assert.deepEqual(b.arr, [1]);
});

test("loadConfig keeps nested defaults and lets the environment win", () => {
  const cfg = loadConfig({ server: { port: 9090, tls: { cert: "c.pem" } }, log: { targets: ["file"] } }, { server: { port: 7000 }, log: { level: "debug" } });
  assert.deepEqual(cfg, {
    server: { host: "localhost", port: 7000, tls: { enabled: false, cert: "c.pem" } },
    log: { level: "debug", targets: ["file"] },
    features: {}
  });
});

test("changing loadConfig's result never changes DEFAULTS", () => {
  const snapshot = JSON.stringify(DEFAULTS);
  const cfg = loadConfig({}, {});
  cfg.server.port = 1;
  cfg.server.tls.enabled = true;
  cfg.log.targets.push("file");
  cfg.features.x = true;
  assert.equal(JSON.stringify(DEFAULTS), snapshot);
});
