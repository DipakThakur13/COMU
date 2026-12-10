import test from "node:test";
import assert from "node:assert/strict";
import { withRetry } from "../src/retry.js";
import { createClient } from "../src/client.js";

const GET = { method: "GET", path: "/x", headers: {} };

function scripted(...steps) {
  const calls = [];
  const transport = async req => {
    calls.push(req);
    const step = steps[Math.min(calls.length - 1, steps.length - 1)];
    if (step instanceof Error) throw step;
    return { headers: {}, body: null, ...step };
  };
  return { transport, calls };
}

function recorder() {
  const waits = [];
  return { waits, sleep: async ms => { waits.push(ms); } };
}

test("retries 5xx with doubling delays and returns the success", async () => {
  const { transport, calls } = scripted({ status: 500 }, { status: 502 }, { status: 200, body: "ok" });
  const { waits, sleep } = recorder();
  const res = await withRetry(transport, { sleep, random: () => 0 })(GET);
  assert.equal(res.status, 200);
  assert.equal(res.body, "ok");
  assert.equal(calls.length, 3);
  assert.deepEqual(waits, [100, 200]);
});

test("gives up after the retries and returns the last response", async () => {
  const { transport, calls } = scripted({ status: 503 });
  const { waits, sleep } = recorder();
  const res = await withRetry(transport, { sleep, random: () => 0 })(GET);
  assert.equal(res.status, 503);
  assert.equal(calls.length, 4);
  assert.deepEqual(waits, [100, 200, 400]);
});

test("jitter adds floor(random() * baseDelayMs)", async () => {
  const { transport } = scripted({ status: 500 });
  const { waits, sleep } = recorder();
  await withRetry(transport, { retries: 2, baseDelayMs: 50, sleep, random: () => 0.5 })(GET);
  assert.deepEqual(waits, [75, 125]);
});

test("429 is retried, other 4xx are returned at once", async () => {
  {
    const { transport, calls } = scripted({ status: 429 }, { status: 200 });
    const { waits, sleep } = recorder();
    const res = await withRetry(transport, { sleep, random: () => 0 })(GET);
    assert.equal(res.status, 200);
    assert.equal(calls.length, 2);
    assert.deepEqual(waits, [100]);
  }
  for (const status of [400, 401, 404, 409]) {
    const { transport, calls } = scripted({ status });
    const { waits, sleep } = recorder();
    const res = await withRetry(transport, { sleep, random: () => 0 })(GET);
    assert.equal(res.status, status);
    assert.equal(calls.length, 1);
    assert.deepEqual(waits, []);
  }
});

test("retry-after in seconds replaces the delay on 429 and 503", async () => {
  const { transport } = scripted({ status: 429, headers: { "retry-after": "2" } }, { status: 503, headers: { "retry-after": "0" } }, { status: 200 });
  const { waits, sleep } = recorder();
  await withRetry(transport, { sleep, random: () => 0 })(GET);
  assert.deepEqual(waits, [2000, 0]);
});

test("retry-after is ignored on 500 and when it is not whole seconds", async () => {
  const { transport } = scripted({ status: 500, headers: { "retry-after": "5" } }, { status: 503, headers: { "retry-after": "Wed, 21 Oct 2015 07:28:00 GMT" } }, { status: 503, headers: { "retry-after": "1.5" } }, { status: 200 });
  const { waits, sleep } = recorder();
  await withRetry(transport, { sleep, random: () => 0 })(GET);
  assert.deepEqual(waits, [100, 200, 400]);
});

test("a thrown error is retried, and the last one is rethrown", async () => {
  const e1 = new Error("reset");
  const { transport, calls } = scripted(e1, { status: 200 });
  const { waits, sleep } = recorder();
  const res = await withRetry(transport, { sleep, random: () => 0 })(GET);
  assert.equal(res.status, 200);
  assert.equal(calls.length, 2);
  assert.deepEqual(waits, [100]);

  const a = new Error("a"), b = new Error("b"), c = new Error("c");
  const s2 = scripted(a, b, c);
  const r2 = recorder();
  await assert.rejects(withRetry(s2.transport, { retries: 2, sleep: r2.sleep, random: () => 0 })(GET), err => err === c);
  assert.equal(s2.calls.length, 3);
  assert.deepEqual(r2.waits, [100, 200]);
});

test("retries: 0 tries once and never sleeps", async () => {
  const { transport, calls } = scripted({ status: 500 });
  const { waits, sleep } = recorder();
  const res = await withRetry(transport, { retries: 0, sleep })(GET);
  assert.equal(res.status, 500);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);
});

test("a POST without an idempotency key is tried once", async () => {
  const { transport, calls } = scripted({ status: 503 }, { status: 201 });
  const { waits, sleep } = recorder();
  const res = await withRetry(transport, { sleep, random: () => 0 })({ method: "POST", path: "/invoices", headers: {}, body: {} });
  assert.equal(res.status, 503);
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, []);

  const s2 = scripted(new Error("reset"), { status: 201 });
  await assert.rejects(withRetry(s2.transport, { sleep, random: () => 0 })({ method: "POST", path: "/invoices", headers: {}, body: {} }), /reset/);
  assert.equal(s2.calls.length, 1);
});

test("a POST with an idempotency key is retried", async () => {
  const { transport, calls } = scripted({ status: 503 }, { status: 201 });
  const { waits, sleep } = recorder();
  const res = await withRetry(transport, { sleep, random: () => 0 })({ method: "POST", path: "/invoices", headers: { "idempotency-key": "k" }, body: {} });
  assert.equal(res.status, 201);
  assert.equal(calls.length, 2);
  assert.deepEqual(waits, [100]);
});

test("the default sleep really waits", async () => {
  const { transport } = scripted({ status: 500 }, { status: 200 });
  const started = Date.now();
  const res = await withRetry(transport, { baseDelayMs: 30, random: () => 0 })(GET);
  assert.equal(res.status, 200);
  assert.ok(Date.now() - started >= 25);
});

test("createClient retries through withRetry with the options it is given", async () => {
  const { transport, calls } = scripted({ status: 502 }, { status: 200, body: { id: "9" } });
  const { waits, sleep } = recorder();
  const client = createClient(transport, { sleep, random: () => 0 });
  assert.deepEqual(await client.getInvoice("9"), { id: "9" });
  assert.equal(calls.length, 2);
  assert.deepEqual(waits, [100]);
});

test("createClient's createInvoice retries only with a key", async () => {
  {
    const { transport, calls } = scripted({ status: 503 }, { status: 201, body: { ok: 1 } });
    const { sleep } = recorder();
    const client = createClient(transport, { sleep, random: () => 0 });
    await assert.rejects(client.createInvoice({ amount: 1 }), /503/);
    assert.equal(calls.length, 1);
  }
  {
    const { transport, calls } = scripted({ status: 503 }, { status: 201, body: { ok: 1 } });
    const { sleep } = recorder();
    const client = createClient(transport, { sleep, random: () => 0 });
    assert.deepEqual(await client.createInvoice({ amount: 1 }, { idempotencyKey: "k" }), { ok: 1 });
    assert.equal(calls.length, 2);
  }
});
