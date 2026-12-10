import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "../src/client.js";

test("getInvoice returns the body", async () => {
  const client = createClient(async req => ({ status: 200, headers: {}, body: { id: req.path.split("/").pop() } }));
  assert.deepEqual(await client.getInvoice("7"), { id: "7" });
});

test("createInvoice sends the idempotency key", async () => {
  let sent;
  const client = createClient(async req => { sent = req; return { status: 201, headers: {}, body: { ok: true } }; });
  await client.createInvoice({ amount: 5 }, { idempotencyKey: "k1" });
  assert.equal(sent.headers["idempotency-key"], "k1");
});
