import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { load, save, update } from "../lib/store.js";

const file = () => join(mkdtempSync(join(tmpdir(), "store-")), "data.json");

test("save then load", (t, done) => {
  const f = file();
  save(f, { a: 1 }, err => {
    assert.equal(err, null);
    load(f, (err2, data) => {
      assert.equal(err2, null);
      assert.deepEqual(data, { a: 1 });
      done();
    });
  });
});

test("update", (t, done) => {
  const f = file();
  save(f, [1], () => {
    update(f, xs => [...xs, 2], (err, next) => {
      assert.equal(err, null);
      assert.deepEqual(next, [1, 2]);
      done();
    });
  });
});
