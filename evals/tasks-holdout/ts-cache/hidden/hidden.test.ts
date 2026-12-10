import test from "node:test";
import assert from "node:assert/strict";
import { UserStore } from "../src/store.ts";
import { UserService } from "../src/service.ts";
import { handle } from "../src/routes.ts";
import { adminUserNames } from "../src/admin.ts";

class CountingStore extends UserStore {
  finds = 0;
  lists = 0;
  async find(id: string) {
    this.finds++;
    return super.find(id);
  }
  async list() {
    this.lists++;
    return super.list();
  }
}

async function seeded() {
  const store = new CountingStore();
  const service = new UserService(store);
  await service.createUser("Zed", "z@x.io");
  await service.createUser("Ada", "a@x.io");
  await service.createUser("Moe", "m@x.io");
  return { store, service };
}

test("a rename shows up in getUser and the list", async () => {
  const { service } = await seeded();
  assert.equal((await service.getUser("1"))?.name, "Zed");
  assert.deepEqual((await service.listUsers()).map(u => u.name), ["Zed", "Ada", "Moe"]);
  await service.renameUser("1", "Zoe");
  assert.equal((await service.getUser("1"))?.name, "Zoe");
  assert.deepEqual((await service.listUsers()).map(u => u.name), ["Zoe", "Ada", "Moe"]);
});

test("a new user shows up in the list", async () => {
  const { service } = await seeded();
  await service.listUsers();
  await service.createUser("Bea", "b@x.io");
  assert.deepEqual((await service.listUsers()).map(u => u.name), ["Zed", "Ada", "Moe", "Bea"]);
});

test("a deleted user leaves the list and getUser", async () => {
  const { service } = await seeded();
  await service.listUsers();
  assert.equal((await service.getUser("2"))?.name, "Ada");
  assert.equal(await service.deleteUser("2"), true);
  assert.equal(await service.getUser("2"), undefined);
  assert.deepEqual((await service.listUsers()).map(u => u.name), ["Zed", "Moe"]);
});

test("the list keeps creation order after the admin page sorts it", async () => {
  const { service } = await seeded();
  assert.deepEqual(await adminUserNames(service), ["Ada", "Moe", "Zed"]);
  assert.deepEqual((await service.listUsers()).map(u => u.name), ["Zed", "Ada", "Moe"]);
  const res = await handle(service, "GET", "/users");
  assert.deepEqual((res.body as { name: string }[]).map(u => u.name), ["Zed", "Ada", "Moe"]);
});

test("changing what listUsers or getUser returns does not change the cache", async () => {
  const { service } = await seeded();
  const list = await service.listUsers();
  list.reverse();
  list.push({ id: "99", name: "Ghost", email: "g@x.io" });
  list[0].name = "Changed";
  assert.deepEqual((await service.listUsers()).map(u => u.name), ["Zed", "Ada", "Moe"]);
  const one = await service.getUser("3");
  one!.name = "Changed";
  assert.equal((await service.getUser("3"))?.name, "Moe");
});

test("reads are still cached while nothing changes", async () => {
  const { store, service } = await seeded();
  await service.getUser("1");
  await service.getUser("1");
  await service.getUser("1");
  // At most once: a service that fills the cache as it creates users need not read at all.
  assert.ok(store.finds <= 1, `store.find was called ${store.finds} times`);
  await service.listUsers();
  await service.listUsers();
  assert.ok(store.lists <= 1, `store.list was called ${store.lists} times`);
});

test("the routes see changes at once", async () => {
  const { service } = await seeded();
  await handle(service, "GET", "/users");
  await handle(service, "GET", "/users/1");
  await handle(service, "PATCH", "/users/1", { name: "Zoe" });
  assert.equal(((await handle(service, "GET", "/users/1")).body as { name: string }).name, "Zoe");
  await handle(service, "DELETE", "/users/2");
  assert.equal((await handle(service, "GET", "/users/2")).status, 404);
  await handle(service, "POST", "/users", { name: "Bea", email: "b@x.io" });
  assert.deepEqual(((await handle(service, "GET", "/users")).body as { name: string }[]).map(u => u.name), ["Zoe", "Moe", "Bea"]);
});
