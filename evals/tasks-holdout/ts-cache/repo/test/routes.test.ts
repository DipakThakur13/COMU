import test from "node:test";
import assert from "node:assert/strict";
import { UserStore } from "../src/store.ts";
import { UserService } from "../src/service.ts";
import { handle } from "../src/routes.ts";

test("creates and reads a user", async () => {
  const service = new UserService(new UserStore());
  const created = await handle(service, "POST", "/users", { name: "Ada", email: "ada@x.io" });
  assert.equal(created.status, 201);
  const read = await handle(service, "GET", "/users/1");
  assert.deepEqual(read, { status: 200, body: { id: "1", name: "Ada", email: "ada@x.io" } });
});

test("unknown user is 404", async () => {
  const service = new UserService(new UserStore());
  assert.equal((await handle(service, "GET", "/users/9")).status, 404);
});
