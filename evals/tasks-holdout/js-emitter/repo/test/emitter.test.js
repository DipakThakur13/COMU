import test from "node:test";
import assert from "node:assert/strict";
import { Emitter } from "../src/emitter.js";

test("calls listeners with the emitted arguments", () => {
  const e = new Emitter();
  const seen = [];
  e.on("x", (a, b) => seen.push([a, b]));
  assert.equal(e.emit("x", 1, 2), true);
  assert.deepEqual(seen, [[1, 2]]);
});

test("emit returns false with no listeners", () => {
  assert.equal(new Emitter().emit("nothing"), false);
});

test("off removes a listener", () => {
  const e = new Emitter();
  let n = 0;
  const fn = () => n++;
  e.on("x", fn);
  e.off("x", fn);
  e.emit("x");
  assert.equal(n, 0);
  assert.equal(e.listenerCount("x"), 0);
});

test("once runs a single time", () => {
  const e = new Emitter();
  let n = 0;
  e.once("x", () => n++);
  e.emit("x");
  e.emit("x");
  assert.equal(n, 1);
});
