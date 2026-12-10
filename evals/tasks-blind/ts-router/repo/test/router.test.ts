import { test } from "node:test";
import assert from "node:assert/strict";
import { Router } from "../src/router.ts";

test("an exact path matches", () => {
  const r = new Router().add("GET", "/health", () => "ok");
  const m = r.match("GET", "/health");
  assert.equal(m.status, 200);
});

test("an unknown path is a 404", () => {
  assert.deepEqual(new Router().match("GET", "/nope"), { status: 404 });
});
