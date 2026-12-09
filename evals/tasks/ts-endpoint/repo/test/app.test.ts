import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.ts";

test("create and fetch", () => {
  const app = createApp();
  const created = app.handle({ method: "POST", url: "/todos", body: { title: "milk" } });
  assert.equal(created.status, 201);
  assert.deepEqual(app.handle({ method: "GET", url: "/todos/1" }).body, { id: 1, title: "milk", done: false });
});

test("unknown todo is 404", () => {
  assert.equal(createApp().handle({ method: "GET", url: "/todos/9" }).status, 404);
});
