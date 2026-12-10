import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { load, save, update } from "../lib/store.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const file = () => join(mkdtempSync(join(tmpdir(), "store-h-")), "data.json");
const cbCall = (fn, ...args) => new Promise(resolve => {
  let calls = 0;
  const ret = fn(...args, (...cbArgs) => {
    calls++;
    setTimeout(() => resolve({ cbArgs, calls, ret }), 20);
  });
  if (ret !== undefined) resolve({ ret, calls: -1 });
});

test("promise forms", async () => {
  const f = file();
  const p = save(f, { a: 1 });
  assert.ok(p instanceof Promise);
  assert.equal(await p, undefined);
  assert.deepEqual(await load(f), { a: 1 });
  assert.deepEqual(await update(f, d => ({ ...d, b: 2 })), { a: 1, b: 2 });
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")), { a: 1, b: 2 });
});

test("callback forms still work and return undefined", async () => {
  const f = file();
  const s = await cbCall(save, f, [1]);
  assert.equal(s.ret, undefined);
  assert.equal(s.calls, 1);
  assert.equal(s.cbArgs[0], null);
  const l = await cbCall(load, f);
  assert.equal(l.ret, undefined);
  assert.deepEqual(l.cbArgs, [null, [1]]);
  const u = await cbCall(update, f, xs => [...xs, 2]);
  assert.equal(u.ret, undefined);
  assert.deepEqual(u.cbArgs, [null, [1, 2]]);
  assert.equal(u.calls, 1);
});

test("update accepts an async fn, both ways", async () => {
  const f = file();
  await save(f, { n: 1 });
  assert.deepEqual(await update(f, async d => ({ n: d.n + 1 })), { n: 2 });
  const u = await cbCall(update, f, async d => ({ n: d.n * 10 }));
  assert.deepEqual(u.cbArgs, [null, { n: 20 }]);
  assert.deepEqual(await load(f), { n: 20 });
});

test("a missing file gives ENOENT both ways", async () => {
  const f = join(tmpdir(), "no-such-dir-" + Date.now(), "x.json");
  await assert.rejects(load(f), err => err.code === "ENOENT");
  await assert.rejects(update(f, d => d), err => err.code === "ENOENT");
  const l = await cbCall(load, f);
  assert.equal(l.cbArgs[0].code, "ENOENT");
  assert.equal(l.calls, 1);
});

test("bad JSON rejects, both ways", async () => {
  const f = file();
  writeFileSync(f, "{ nope");
  await assert.rejects(load(f), SyntaxError);
  const l = await cbCall(load, f);
  assert.ok(l.cbArgs[0] instanceof SyntaxError);
});

test("an fn that throws or rejects leaves the file as it was", async () => {
  const f = file();
  await save(f, { keep: true });
  await assert.rejects(update(f, () => { throw new Error("sync boom"); }), /sync boom/);
  await assert.rejects(update(f, async () => { throw new Error("async boom"); }), /async boom/);
  const u = await cbCall(update, f, () => { throw new Error("cb boom"); });
  assert.match(u.cbArgs[0].message, /cb boom/);
  assert.equal(u.calls, 1);
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")), { keep: true });
});

test("the CLI still works", () => {
  const f = file();
  const run = (...args) => spawnSync(process.execPath, [join(ROOT, "bin/todo.js"), f, ...args], { encoding: "utf8" });
  let r = run("add", "milk");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "1. [ ] milk\n");
  r = run("add", "eggs");
  assert.equal(r.stdout, "1. [ ] milk\n2. [ ] eggs\n");
  r = run("done", "2");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "1. [ ] milk\n2. [x] eggs\n");
  r = run("done", "7");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no todo 7/);
  r = run("list");
  assert.equal(r.stdout, "1. [ ] milk\n2. [x] eggs\n");
});

test("the CLI uses the promise form", () => {
  const src = readFileSync(join(ROOT, "bin/todo.js"), "utf8");
  assert.match(src, /\bawait\b/);
  assert.doesNotMatch(src, /\b(load|save|update)\([^)]*\b(err|error)\b\s*=>/);
  assert.doesNotMatch(src, /\b(load|save|update)\([^;]*,\s*(\(\s*)?err\b/);
});
