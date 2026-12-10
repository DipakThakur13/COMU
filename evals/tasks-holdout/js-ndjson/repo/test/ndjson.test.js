import test from "node:test";
import assert from "node:assert/strict";
import { NdjsonParser } from "../src/ndjson.js";

test("parses whole lines", () => {
  const out = [];
  const p = new NdjsonParser(r => out.push(r));
  p.write(Buffer.from('{"a":1}\n{"a":2}\n'));
  p.end();
  assert.deepEqual(out, [{ a: 1 }, { a: 2 }]);
});
