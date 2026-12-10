import { test } from "node:test";
import assert from "node:assert/strict";
import { Router, type Match } from "../src/router.ts";

const h = (name: string) => () => name;
const who = (m: Match) => (m.status === 200 ? m.handler(m.params) : m.status);
const params = (m: Match) => (m.status === 200 ? m.params : undefined);

test("a :name segment captures one segment, decoded", () => {
  const r = new Router().add("GET", "/users/:id/posts/:post", h("post"));
  const m = r.match("GET", "/users/42/posts/caf%C3%A9%20au%20lait");
  assert.equal(who(m), "post");
  assert.deepEqual(params(m), { id: "42", post: "café au lait" });
  assert.equal(r.match("GET", "/users/42/posts").status, 404);
  assert.equal(r.match("GET", "/users//posts/1").status, 404);
});

test("a last * captures the rest, not decoded, and needs at least one segment", () => {
  const r = new Router().add("GET", "/static/*", h("static"));
  assert.deepEqual(params(r.match("GET", "/static/css/site%20a.css")), { "*": "css/site%20a.css" });
  assert.deepEqual(params(r.match("GET", "/static/a")), { "*": "a" });
  assert.equal(r.match("GET", "/static").status, 404);
  assert.equal(r.match("GET", "/static/").status, 404);
});

test("fixed segments match only themselves, case and all", () => {
  const r = new Router().add("GET", "/Users", h("u"));
  assert.equal(r.match("GET", "/users").status, 404);
  assert.equal(who(r.match("GET", "/Users")), "u");
});

test("a query string and one trailing slash are ignored", () => {
  const r = new Router().add("GET", "/users/:id", h("user")).add("GET", "/", h("root"));
  assert.deepEqual(params(r.match("GET", "/users/7/?full=1")), { id: "7" });
  assert.deepEqual(params(r.match("GET", "/users/7?x=/a/b")), { id: "7" });
  assert.equal(who(r.match("GET", "/")), "root");
  assert.equal(who(r.match("GET", "/?q=1")), "root");
  assert.equal(r.match("GET", "/users").status, 404);
});

test("the most specific route wins, whatever the order added", () => {
  const r = new Router()
    .add("GET", "/users/:id", h("param"))
    .add("GET", "/files/*", h("wild"))
    .add("GET", "/users/me", h("fixed"))
    .add("GET", "/files/:dir/index", h("index"))
    .add("GET", "/:a/b", h("a-b"))
    .add("GET", "/x/:b", h("x-b"));
  assert.equal(who(r.match("GET", "/users/me")), "fixed");
  assert.equal(who(r.match("GET", "/users/you")), "param");
  assert.equal(who(r.match("GET", "/files/docs/index")), "index");
  assert.equal(who(r.match("GET", "/files/docs/other")), "wild");
  assert.equal(who(r.match("GET", "/x/b")), "x-b");
});

test("between equally specific routes the first added wins", () => {
  const r = new Router().add("GET", "/p/:a", h("first")).add("GET", "/p/:b", h("second"));
  assert.equal(who(r.match("GET", "/p/1")), "first");
  assert.deepEqual(params(r.match("GET", "/p/1")), { a: "1" });
});

test("methods are case-insensitive", () => {
  const r = new Router().add("post", "/items", h("create"));
  assert.equal(who(r.match("POST", "/items")), "create");
  assert.equal(who(r.match("Post", "/items")), "create");
});

test("HEAD uses a GET route unless a HEAD route matches", () => {
  const r = new Router().add("GET", "/a", h("get-a")).add("GET", "/b", h("get-b")).add("HEAD", "/b", h("head-b"));
  assert.equal(who(r.match("HEAD", "/a")), "get-a");
  assert.equal(who(r.match("HEAD", "/b")), "head-b");
  assert.equal(who(r.match("head", "/a")), "get-a");
});

test("a path with routes for other methods only is a 405 with the allowed methods", () => {
  const r = new Router()
    .add("GET", "/users/:id", h("get"))
    .add("delete", "/users/:id", h("del"))
    .add("PUT", "/users/me", h("put"))
    .add("POST", "/other", h("x"));
  assert.deepEqual(r.match("PATCH", "/users/7"), { status: 405, allow: ["DELETE", "GET", "HEAD"] });
  assert.deepEqual(r.match("POST", "/users/me"), { status: 405, allow: ["DELETE", "GET", "HEAD", "PUT"] });
  const onlyPost = new Router().add("POST", "/p", h("p")).add("POST", "/p", h("p2"));
  assert.deepEqual(onlyPost.match("GET", "/p"), { status: 405, allow: ["POST"] });
  assert.deepEqual(r.match("GET", "/nowhere"), { status: 404 });
});

test("a :name that cannot be decoded is a 400", () => {
  const r = new Router().add("GET", "/q/:term", h("q")).add("GET", "/raw/*", h("raw"));
  assert.deepEqual(r.match("GET", "/q/%E0%A4%A"), { status: 400 });
  assert.deepEqual(params(r.match("GET", "/raw/%E0%A4%A")), { "*": "%E0%A4%A" });
});
