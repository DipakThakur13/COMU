import { test } from "node:test";
import assert from "node:assert/strict";
import { createQueue } from "../src/queue.js";

const within = (promise, ms = 1000) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(`still waiting after ${ms} ms`)), ms))]);
const gate = () => {
  let open;
  const opened = new Promise(resolve => (open = resolve));
  return { opened, open };
};

test("failed tasks give their slots back", async () => {
  const q = createQueue(2);
  const failures = [1, 2, 3, 4].map(n => q.add(async () => { throw new Error(`no ${n}`); }));
  for (const f of failures) await assert.rejects(within(f), /no \d/);
  assert.equal(await within(q.add(async () => "after")), "after");
  assert.equal(q.pending, 0);
});

test("a task that throws straight away rejects its add, and the queue goes on", async () => {
  const q = createQueue(1);
  const err = new Error("sync");
  await assert.rejects(within(q.add(() => { throw err; })), x => x === err);
  assert.equal(await within(q.add(async () => 5)), 5);
  assert.equal(q.pending, 0);
});

test("a task that returns a plain value resolves to it", async () => {
  const q = createQueue(1);
  assert.equal(await within(q.add(() => 7)), 7);
  assert.equal(await within(q.add(async () => 8)), 8);
});

test("onIdle resolves at once when nothing is queued or running", async () => {
  const q = createQueue(2);
  await within(q.onIdle(), 200);
  await q.add(async () => 1);
  await within(q.onIdle(), 200);
});

test("onIdle waits for every task, failed ones included", async () => {
  const q = createQueue(1);
  const g = gate();
  const slow = q.add(() => g.opened.then(() => "slow"));
  const bad = q.add(async () => { throw new Error("bad"); });
  bad.catch(() => {});
  let idle = false;
  const waiting = q.onIdle().then(() => (idle = true));
  await new Promise(r => setTimeout(r, 20));
  assert.equal(idle, false);
  g.open();
  await within(waiting);
  assert.equal(await slow, "slow");
  assert.equal(q.size, 0);
  assert.equal(q.pending, 0);
});

test("never more than concurrency at once, started in order", async () => {
  const q = createQueue(3);
  let now = 0, most = 0;
  const started = [];
  const results = await within(
    Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        q.add(async () => {
          started.push(i);
          now++;
          most = Math.max(most, now);
          await new Promise(r => setTimeout(r, 5 + ((i * 7) % 4)));
          now--;
          if (i % 4 === 1) throw new Error(`fail ${i}`);
          return i;
        }).catch(e => e.message)
      )
    ),
    3000
  );
  assert.equal(most, 3);
  assert.deepEqual(started, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(results, [0, "fail 1", 2, 3, 4, "fail 5", 6, 7, 8, "fail 9"]);
});

test("size and pending count waiting and running tasks", async () => {
  const q = createQueue(1);
  const g = gate();
  const all = [q.add(() => g.opened), q.add(async () => 1), q.add(async () => 2)];
  assert.equal(q.pending, 1);
  assert.equal(q.size, 2);
  g.open();
  await within(Promise.all(all));
  assert.equal(q.pending, 0);
  assert.equal(q.size, 0);
});
