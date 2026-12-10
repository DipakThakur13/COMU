import { test } from "node:test";
import assert from "node:assert/strict";
import { diffstat, summary } from "../src/diffstat.ts";
import { reviewComment } from "../src/bot.ts";

const d = (...lines: string[]) => lines.join("\n") + "\n";

test("a simple change, and the bot's comment", () => {
  const diff = d("diff --git a/src/a.ts b/src/a.ts", "index 1..2 100644", "--- a/src/a.ts", "+++ b/src/a.ts", "@@ -1,2 +1,2 @@", " keep", "-old", "+new");
  assert.deepEqual(diffstat(diff), [{ path: "src/a.ts", added: 1, removed: 1 }]);
  assert.equal(reviewComment(diff), "src/a.ts: +1 -1");
});

test("lines starting with -- or ++ inside a hunk are changes", () => {
  const diff = d(
    "diff --git a/db/q.sql b/db/q.sql", "--- a/db/q.sql", "+++ b/db/q.sql",
    "@@ -1,3 +1,3 @@",
    "--- old comment",
    "+-- new comment",
    " SELECT 1;",
    "-+++ odd",
    "++++ odder"
  );
  // Three old lines (two removed, one context) and three new (two added, one context).
  assert.deepEqual(diffstat(diff), [{ path: "db/q.sql", added: 2, removed: 2 }]);
});

test("hunk counts decide where a hunk ends, and a second hunk is read too", () => {
  const diff = d(
    "diff --git a/c.c b/c.c", "--- a/c.c", "+++ b/c.c",
    "@@ -1,3 +1,4 @@",
    " int main() {",
    "--i;",
    "+++i;",
    "+i++;",
    " }",
    "@@ -10 +11,2 @@",
    "-return 0;",
    "+return 1;",
    "+/* done */"
  );
  assert.deepEqual(diffstat(diff), [{ path: "c.c", added: 4, removed: 2 }]);
});

test("a missing count means one line", () => {
  const diff = d("diff --git a/x b/x", "--- a/x", "+++ b/x", "@@ -3 +3 @@", "-a", "+b");
  assert.deepEqual(diffstat(diff), [{ path: "x", added: 1, removed: 1 }]);
});

test("new and deleted files are under their real paths", () => {
  const diff = d(
    "diff --git a/new.txt b/new.txt", "new file mode 100644", "index 0..1", "--- /dev/null", "+++ b/new.txt", "@@ -0,0 +1,2 @@", "+one", "+two",
    "diff --git a/gone/old.txt b/gone/old.txt", "deleted file mode 100644", "index 1..0", "--- a/gone/old.txt", "+++ /dev/null", "@@ -1,3 +0,0 @@", "-a", "-b", "-c"
  );
  assert.deepEqual(diffstat(diff), [
    { path: "new.txt", added: 2, removed: 0 },
    { path: "gone/old.txt", added: 0, removed: 3 }
  ]);
});

test("renames come out under the new path with oldPath", () => {
  const diff = d(
    "diff --git a/lib/a.js b/lib/b.js", "similarity index 100%", "rename from lib/a.js", "rename to lib/b.js",
    "diff --git a/src/x.js b/src/y.js", "similarity index 90%", "rename from src/x.js", "rename to src/y.js", "index 1..2 100644", "--- a/src/x.js", "+++ b/src/y.js", "@@ -1,2 +1,2 @@", " a", "-b", "+c"
  );
  assert.deepEqual(diffstat(diff), [
    { path: "lib/b.js", added: 0, removed: 0, oldPath: "lib/a.js" },
    { path: "src/y.js", added: 1, removed: 1, oldPath: "src/x.js" }
  ]);
});

test("binary files are listed with binary: true", () => {
  const diff = d(
    "diff --git a/img/logo.png b/img/logo.png", "index 1..2 100644", "Binary files a/img/logo.png and b/img/logo.png differ",
    "diff --git a/r.md b/r.md", "--- a/r.md", "+++ b/r.md", "@@ -1 +1 @@", "-x", "+y"
  );
  assert.deepEqual(diffstat(diff), [
    { path: "img/logo.png", added: 0, removed: 0, binary: true },
    { path: "r.md", added: 1, removed: 1 }
  ]);
});

test("no-newline markers are not changes", () => {
  const diff = d("diff --git a/t b/t", "--- a/t", "+++ b/t", "@@ -1 +1 @@", "-old", "\\ No newline at end of file", "+new", "\\ No newline at end of file");
  assert.deepEqual(diffstat(diff), [{ path: "t", added: 1, removed: 1 }]);
});

test("CRLF line endings", () => {
  const diff = ["diff --git a/w.txt b/w.txt", "--- a/w.txt", "+++ b/w.txt", "@@ -1,2 +1,2 @@", " same", "-a", "+b", ""].join("\r\n");
  assert.deepEqual(diffstat(diff), [{ path: "w.txt", added: 1, removed: 1 }]);
});

test("summary", () => {
  assert.equal(summary([{ path: "a", added: 7, removed: 2 }, { path: "b", added: 3, removed: 0 }, { path: "c", added: 0, removed: 0, binary: true }]), "3 files changed, 10 insertions(+), 2 deletions(-)");
  assert.equal(summary([{ path: "a", added: 1, removed: 0 }]), "1 file changed, 1 insertion(+)");
  assert.equal(summary([{ path: "a", added: 0, removed: 1 }]), "1 file changed, 1 deletion(-)");
  assert.equal(summary([{ path: "a", added: 0, removed: 0, oldPath: "b" }, { path: "c", added: 0, removed: 0 }]), "2 files changed");
});
