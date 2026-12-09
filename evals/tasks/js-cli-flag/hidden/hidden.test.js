import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const cli = join(process.cwd(), "bin/cleanup.js");
const run = args => execFileSync(process.execPath, [cli, ...args], { encoding: "utf8" });

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "cleanup-"));
  mkdirSync(join(dir, "sub"));
  const old = (Date.now() - 10 * 86400000) / 1000;
  for (const [name, isOld] of [["a.log", true], ["b.log", false], ["sub/c.log", true]]) {
    writeFileSync(join(dir, name), "x");
    if (isOld) utimesSync(join(dir, name), old, old);
  }
  return dir;
}

test("dry run deletes nothing and says what it would do", () => {
  const dir = fixture();
  const out = run([dir, "--days", "5", "--dry-run"]);
  assert.equal(out, ["would delete a.log", `would delete ${join("sub", "c.log")}`, "2 files would be deleted", ""].join("\n"));
  for (const f of ["a.log", "b.log", "sub/c.log"]) assert.ok(existsSync(join(dir, f)), f);
});

test("flag position does not matter", () => {
  const dir = fixture();
  const out = run(["--dry-run", dir, "--days", "5"]);
  assert.match(out, /2 files would be deleted/);
  assert.ok(existsSync(join(dir, "a.log")));
});

test("normal run unchanged", () => {
  const dir = fixture();
  const out = run([dir, "--days", "5"]);
  assert.equal(out, ["deleted a.log", `deleted ${join("sub", "c.log")}`, "2 files deleted", ""].join("\n"));
  assert.ok(!existsSync(join(dir, "a.log")));
  assert.ok(existsSync(join(dir, "b.log")));
});

test("documented", () => {
  assert.match(run(["--help"]), /--dry-run/);
  assert.match(readFileSync("README.md", "utf8"), /--dry-run/);
});
