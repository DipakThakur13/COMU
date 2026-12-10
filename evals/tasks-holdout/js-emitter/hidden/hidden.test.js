import test from "node:test";
import assert from "node:assert/strict";
import { Emitter } from "../src/emitter.js";

test("a listener removing itself with off does not skip the next one", () => {
  const e = new Emitter();
  const seen = [];
  const a = () => { seen.push("a"); e.off("x", a); };
  e.on("x", a);
  e.on("x", () => seen.push("b"));
  e.on("x", () => seen.push("c"));
  e.emit("x");
  assert.deepEqual(seen, ["a", "b", "c"]);
  e.emit("x");
  assert.deepEqual(seen, ["a", "b", "c", "b", "c"]);
});

test("a once listener does not skip the next one", () => {
  const e = new Emitter();
  const seen = [];
  e.once("x", () => seen.push("a"));
  e.on("x", () => seen.push("b"));
  e.emit("x");
  e.emit("x");
  assert.deepEqual(seen, ["a", "b", "b"]);
});

test("emit returns true when the only listener was a once listener", () => {
  const e = new Emitter();
  e.once("x", () => {});
  assert.equal(e.emit("x"), true);
  assert.equal(e.emit("x"), false);
});

test("off with the original function removes a once listener", () => {
  const e = new Emitter();
  let n = 0;
  const fn = () => n++;
  e.once("x", fn);
  assert.equal(e.listenerCount("x"), 1);
  e.off("x", fn);
  assert.equal(e.listenerCount("x"), 0);
  assert.equal(e.emit("x"), false);
  assert.equal(n, 0);
});

test("a listener added during emit runs from the next emit", () => {
  const e = new Emitter();
  const seen = [];
  e.on("x", () => {
    seen.push("a");
    e.on("x", () => seen.push("late"));
  });
  e.emit("x");
  assert.deepEqual(seen, ["a"]);
  e.emit("x");
  assert.deepEqual(seen, ["a", "a", "late"]);
});

test("an error event with no listener throws the error", () => {
  const e = new Emitter();
  const err = new Error("boom");
  assert.throws(() => e.emit("error", err), x => x === err);
});

test("an error event with a non-Error and no listener throws Unhandled error event", () => {
  const e = new Emitter();
  assert.throws(() => e.emit("error", "nope"), x => x instanceof Error && x.message === "Unhandled error event");
  assert.throws(() => e.emit("error"), x => x instanceof Error && x.message === "Unhandled error event");
});

test("an error event with a listener does not throw", () => {
  const e = new Emitter();
  const seen = [];
  e.on("error", err => seen.push(err.message));
  assert.equal(e.emit("error", new Error("boom")), true);
  assert.deepEqual(seen, ["boom"]);
});

test("other events with no listener still return false", () => {
  const e = new Emitter();
  assert.equal(e.emit("other", new Error("x")), false);
});

test("the old behaviour still holds", () => {
  const e = new Emitter();
  const seen = [];
  const fn = v => seen.push(v);
  assert.equal(e.on("x", fn), e);
  assert.equal(e.once("y", fn), e);
  e.emit("x", 1);
  e.emit("y", 2);
  e.emit("y", 3);
  assert.equal(e.off("x", fn), e);
  e.emit("x", 4);
  assert.deepEqual(seen, [1, 2]);
});
