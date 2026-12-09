import test from "node:test";
import assert from "node:assert/strict";
import { fetchAll } from "../src/fetcher.js";

const sleep = ms => new Promise(r => setTimeout(r, ms));

test("keeps order when calls finish out of order", async () => {
  const delays = { a: 40, b: 5, c: 20 };
  const r = await fetchAll(["a", "b", "c"], async u => { await sleep(delays[u]); return u + "!"; });
  assert.deepEqual(r.map(x => x.data), ["a!", "b!", "c!"]);
});

test("records failures without rejecting", async () => {
  const r = await fetchAll(["ok", "bad"], async u => { if (u === "bad") throw new Error("boom"); return 1; });
  assert.deepEqual(r, [{ url: "ok", ok: true, data: 1 }, { url: "bad", ok: false, error: "boom" }]);
});

test("never exceeds the concurrency, and uses it", async () => {
  let inFlight = 0, peak = 0;
  const get = async () => { inFlight++; peak = Math.max(peak, inFlight); await sleep(30); inFlight--; return true; };
  const started = Date.now();
  const r = await fetchAll(Array.from({ length: 12 }, (_, i) => `u${i}`), get, { concurrency: 3 });
  assert.equal(r.length, 12);
  assert.equal(peak, 3);
  assert.ok(Date.now() - started < 30 * 12 * 0.75, "ran serially");
});

test("default concurrency is 4", async () => {
  let inFlight = 0, peak = 0;
  const get = async () => { inFlight++; peak = Math.max(peak, inFlight); await sleep(10); inFlight--; return 0; };
  await fetchAll(Array.from({ length: 10 }, (_, i) => `u${i}`), get);
  assert.equal(peak, 4);
});

test("empty list and more slots than urls", async () => {
  assert.deepEqual(await fetchAll([], async () => 1), []);
  assert.equal((await fetchAll(["x", "y"], async () => 1, { concurrency: 10 })).length, 2);
});
