import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../src/template.js";

test("fills a placeholder", () => {
  assert.equal(render("Hi {{ name }}!", { name: "Ann" }), "Hi Ann!");
});
