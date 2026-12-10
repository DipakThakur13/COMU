import { test } from "node:test";
import assert from "node:assert/strict";
import { diffstat } from "../src/diffstat.ts";

test("counts a simple change", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1111111..2222222 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,2 +1,2 @@",
    " keep",
    "-old",
    "+new",
    ""
  ].join("\n");
  assert.deepEqual(diffstat(diff), [{ path: "src/a.ts", added: 1, removed: 1 }]);
});
