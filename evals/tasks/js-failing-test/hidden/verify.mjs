import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const hash = createHash("sha256").update(readFileSync("test/cart.test.js")).digest("hex").slice(0, 16);
const expected = "47791ee19fb3a653";
if (hash !== expected) {
  console.error(`test/cart.test.js was changed (${hash})`);
  process.exit(1);
}
