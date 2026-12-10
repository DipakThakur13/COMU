import { test } from "node:test";
import assert from "node:assert/strict";
import { createQueue } from "../src/queue.js";

test("runs tasks and resolves each with its result", async () => {
  const q = createQueue(2);
  const results = await Promise.all([1, 2, 3].map(n => q.add(async () => n * 10)));
  assert.deepEqual(results, [10, 20, 30]);
});
