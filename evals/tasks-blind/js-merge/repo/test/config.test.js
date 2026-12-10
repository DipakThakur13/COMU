import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, DEFAULTS } from "../src/config.js";

test("no layers give the defaults", () => {
  assert.deepEqual(loadConfig({}, {}), DEFAULTS);
});
