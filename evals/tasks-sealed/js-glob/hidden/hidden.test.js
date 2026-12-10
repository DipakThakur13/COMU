import { test } from "node:test";
import assert from "node:assert/strict";
import { matches } from "../src/glob.js";
import { filterFiles } from "../src/filter.js";

const yes = (p, ...paths) => paths.forEach(path => assert.equal(matches(p, path), true, `${p} should match ${path}`));
const no = (p, ...paths) => paths.forEach(path => assert.equal(matches(p, path), false, `${p} should not match ${path}`));

test("* stays in one segment, ? is one character", () => {
  yes("src/*.js", "src/a.js", "src/index.js");
  no("src/*.js", "src/lib/a.js", "src/a.ts", "lib/src/a.js");
  yes("a?c", "abc", "a-c");
  no("a?c", "ac", "abbc", "a/c");
  yes("*", "file");
  no("*", "dir/file");
});

test("** matches whole segments, none included", () => {
  yes("src/**/*.js", "src/a.js", "src/a/b.js", "src/a/b/c/d.js");
  no("src/**/*.js", "lib/a.js", "src/a.ts", "srcx/a.js");
  yes("**/*.md", "README.md", "docs/guide/intro.md");
  yes("docs/**", "docs/a", "docs/a/b/c.txt");
  no("docs/**", "documents/a");
  yes("a/**/b", "a/b", "a/x/b", "a/x/y/b");
  no("a/**/b", "a/xb", "ab");
});

test("other characters are themselves", () => {
  no("*.js", "a_js", "ajs");
  yes("file(1).txt", "file(1).txt");
  no("file(1).txt", "file1.txt");
  yes("a+b$c^d.txt", "a+b$c^d.txt");
  yes("v1.2.3/notes", "v1.2.3/notes");
  no("v1.2.3/notes", "v1x2x3/notes");
});

test("classes and alternatives", () => {
  yes("img/[abc].png", "img/a.png", "img/c.png");
  no("img/[abc].png", "img/d.png", "img/ab.png");
  yes("[a-c]x", "bx");
  no("[a-c]x", "dx");
  yes("[!abc]x", "dx", "zx");
  no("[!abc]x", "ax", "/x");
  yes("src/*.{js,ts}", "src/a.js", "src/b.ts");
  no("src/*.{js,ts}", "src/c.css", "src/d.jsx");
  yes("{lib,src}/**/*.js", "lib/a.js", "src/x/y.js");
  no("{lib,src}/**/*.js", "test/a.js");
});

test("dotfiles only for patterns that start with a dot", () => {
  yes(".*", ".env", ".gitignore");
  no("*", ".env");
  no("?env", ".env");
  no("**/*", ".git/config", "a/.hidden/b", "a/.env");
  yes("**/*", "a/b", "c");
  yes("a/.env", "a/.env");
  yes("**/.env", ".env", "a/b/.env");
  yes(".github/**/*.yml", ".github/workflows/ci.yml");
});

test("a backslash makes the next character ordinary", () => {
  yes("\\*.txt", "*.txt");
  no("\\*.txt", "a.txt");
  yes("what\\?", "what?");
  no("what\\?", "whatx");
  yes("\\[a\\]", "[a]");
});

test("the whole path, never a part", () => {
  no("a.js", "xa.js", "a.jsx", "dir/a.js");
  no("src", "src/a");
});

test("filterFiles keeps its rules", () => {
  const files = ["src/a.js", "src/b.ts", "src/.cache/x.js", "test/a.test.js", "README.md"];
  assert.deepEqual(filterFiles(files, { include: ["src/**/*.{js,ts}"] }), ["src/a.js", "src/b.ts"]);
  assert.deepEqual(filterFiles(files, { exclude: ["**/*.md", "test/**"] }), ["src/a.js", "src/b.ts", "src/.cache/x.js"]);
  assert.deepEqual(filterFiles(files), files);
});
