import test from "node:test";
import assert from "node:assert/strict";
import { fetchAll } from "../src/fetcher.js";

test("returns data for each url", async () => {
  const results = await fetchAll(["a"], async url => url.toUpperCase());
  assert.deepEqual(results, [{ url: "a", ok: true, data: "A" }]);
});
