import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.ts";
import { TodoStore } from "../src/store.ts";

function seeded() {
  const app = createApp();
  for (const title of ["a", "b", "c"]) app.handle({ method: "POST", url: "/todos", body: { title } });
  app.handle({ method: "PATCH", url: "/todos/2/toggle" });
  return app;
}

test("delete removes and answers 204", () => {
  const app = seeded();
  const res = app.handle({ method: "DELETE", url: "/todos/1" });
  assert.equal(res.status, 204);
  assert.equal(res.body, null);
  assert.equal(app.handle({ method: "GET", url: "/todos/1" }).status, 404);
  assert.deepEqual((app.handle({ method: "GET", url: "/todos" }).body as any[]).map(t => t.id), [2, 3]);
});

test("delete unknown is 404", () => {
  const res = seeded().handle({ method: "DELETE", url: "/todos/42" });
  assert.deepEqual(res, { status: 404, body: { error: "not found" } });
});

test("done filter", () => {
  const app = seeded();
  assert.deepEqual((app.handle({ method: "GET", url: "/todos?done=true" }).body as any[]).map(t => t.id), [2]);
  assert.deepEqual((app.handle({ method: "GET", url: "/todos?done=false" }).body as any[]).map(t => t.id), [1, 3]);
  assert.equal((app.handle({ method: "GET", url: "/todos" }).body as any[]).length, 3);
  assert.deepEqual(app.handle({ method: "GET", url: "/todos?done=maybe" }), { status: 400, body: { error: "bad done filter" } });
});

test("query strings do not break other routes", () => {
  assert.equal(seeded().handle({ method: "GET", url: "/todos/3?x=1" }).status, 200);
});

test("store has a remove method", () => {
  const store = new TodoStore() as any;
  const t = store.add("x");
  const name = ["remove", "delete"].find(n => typeof store[n] === "function");
  assert.ok(name, "TodoStore needs remove() or delete()");
  store[name](t.id);
  assert.equal(store.get(t.id), undefined);
});

test("existing routes still work", () => {
  const app = createApp();
  assert.equal(app.handle({ method: "POST", url: "/todos", body: { title: " " } }).status, 400);
  assert.equal(app.handle({ method: "POST", url: "/todos", body: { title: "x" } }).status, 201);
  assert.equal(app.handle({ method: "PATCH", url: "/todos/1/toggle" }).status, 200);
});
