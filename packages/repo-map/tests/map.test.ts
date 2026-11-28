import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildRepoMap, clearMemoryCache, formatOutline, outlineSource } from "../src/index";
import { isIgnored, parseGitignore } from "../src/gitignore";
import { discoverSourceFiles } from "../src/discover";

let root: string;
const write = (rel: string, content: string) => {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
};

beforeEach(() => {
  clearMemoryCache();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-map-")));
  write("src/config.ts", "export interface AppConfig { port: number }\nexport function parseConfig(text: string): AppConfig {\n  return JSON.parse(text);\n}\n");
  write("src/server.ts", "import { parseConfig, AppConfig } from './config';\nexport class Server {\n  constructor(private config: AppConfig) {}\n  start(): void {}\n}\nexport function boot(text: string) { return new Server(parseConfig(text)); }\n");
  write("src/cli.ts", "import { parseConfig } from './config';\nimport { boot } from './server';\nexport function main(argv: string[]) { parseConfig(argv[0]); boot(argv[0]); }\n");
  write("src/worker.ts", "import { parseConfig } from './config';\nexport function work() { return parseConfig('{}'); }\n");
  write("src/lonely.ts", "export function lonelyHelper() { return 1; }\n");
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("the map", () => {
  it("ranks what the code uses above what nothing uses, within the budget", async () => {
    const map = await buildRepoMap({ root, maxTokens: 1000 });
    expect(map.filesIndexed).toBe(5);
    expect(map.text).toContain("src/config.ts:\n  1: export interface AppConfig { port: number }\n  2: export function parseConfig(text: string): AppConfig");
    // A tight budget keeps the most used definition and drops the unused one.
    const tight = await buildRepoMap({ root, maxTokens: 30 });
    expect(tight.tokens).toBeLessThanOrEqual(30);
    expect(tight.text).toContain("parseConfig");
    expect(tight.text).not.toContain("lonelyHelper");
  });

  it("never exceeds the budget, and shows more definitions as the budget grows", async () => {
    let previous = -1;
    for (const budget of [0, 10, 20, 40, 80, 160, 400]) {
      const map = await buildRepoMap({ root, maxTokens: budget });
      expect(map.tokens).toBeLessThanOrEqual(budget);
      expect(map.symbolsShown).toBeGreaterThanOrEqual(previous);
      previous = map.symbolsShown;
    }
  });

  it("does not take a local called event for a use of some class's event method", async () => {
    write("src/queue.ts", "export class Queue {\n  push(x: number) {}\n  event() {}\n}\n");
    for (const name of ["a", "b", "c", "d"]) {
      write(`src/use_${name}.ts`, "export function go(items: number[], event: string) { items.push(1); return event; }\n");
    }
    write("src/real.ts", "import { Queue } from './queue';\nexport function enqueue(q: Queue) { q.push(1); }\n");
    const map = await buildRepoMap({ root, maxTokens: 1000 });
    const ranked = map.text;
    // Queue is used by name once; parseConfig by three files. Neither push nor event outranks them.
    expect(ranked.indexOf("parseConfig")).toBeGreaterThan(-1);
    const tight = await buildRepoMap({ root, maxTokens: 45 });
    expect(tight.text).toContain("parseConfig");
    expect(tight.text).not.toContain("event()");
  });

  it("does not count `const fs = require('fs')` as a definition of fs", async () => {
    write("scripts/build.js", "const fs = require('fs');\nconst path = require('node:path');\nfunction build() { fs.readFileSync(path.join('a')); }\n");
    const map = await buildRepoMap({ root, maxTokens: 1000 });
    expect(map.text).toContain("build()");
    expect(map.text).not.toContain("const fs = require");
  });

  it("spends little room on tests unless the task is about them", async () => {
    write("tests/config.test.ts", "import { parseConfig } from '../src/config';\nexport function makeFixtureConfig() { return parseConfig('{}'); }\nexport const fixtureHelperUsedEverywhere = 1;\n");
    write("tests/server.test.ts", "import { makeFixtureConfig, fixtureHelperUsedEverywhere } from './config.test';\nmakeFixtureConfig(); fixtureHelperUsedEverywhere;\n");
    const map = await buildRepoMap({ root, maxTokens: 60 });
    expect(map.text).toContain("parseConfig");
    expect(map.text).not.toContain("makeFixtureConfig");
    const focused = await buildRepoMap({ root, maxTokens: 60, focus: { text: "fix tests/config.test.ts" } });
    expect(focused.text).toContain("makeFixtureConfig");
  });

  it("knows a file by the words of its name", async () => {
    write("src/session_store.ts", "export function openSessionStore() {}\n");
    const map = await buildRepoMap({ root, maxTokens: 30, focus: { text: "the session store loses data" } });
    expect(map.focusFiles).toEqual(["src/session_store.ts"]);
    expect(map.text).toContain("openSessionStore");
  });

  it("puts what the request mentions first", async () => {
    const map = await buildRepoMap({ root, maxTokens: 30, focus: { text: "why does lonelyHelper return 1?" } });
    expect(map.text).toContain("lonelyHelper");
  });

  it("focuses the files the caller names and the files the request names", async () => {
    const byEditor = await buildRepoMap({ root, maxTokens: 30, focus: { files: [{ path: path.join(root, "src/lonely.ts"), weight: 3 }] } });
    expect(byEditor.focusFiles).toEqual(["src/lonely.ts"]);
    expect(byEditor.text).toContain("lonelyHelper");
    const byText = await buildRepoMap({ root, maxTokens: 30, focus: { text: "look at src/lonely.ts" } });
    expect(byText.focusFiles).toEqual(["src/lonely.ts"]);
    // A path outside the workspace is not a focus, whatever the caller says.
    const outside = await buildRepoMap({ root, maxTokens: 30, focus: { files: [{ path: "/etc/passwd", weight: 3 }, { path: "../x.ts", weight: 3 }] } });
    expect(outside.focusFiles).toEqual([]);
  });

  it("shows a method under its class, with line numbers", async () => {
    const map = await buildRepoMap({ root, maxTokens: 1000, focus: { text: "start" } });
    expect(map.text).toMatch(/src\/server\.ts:\n {2}2: export class Server\n(.*\n)* {4}4: start\(\): void/);
  });

  it("is the same map every time for the same files and focus", async () => {
    const a = await buildRepoMap({ root, maxTokens: 200, focus: { text: "boot the server" } });
    clearMemoryCache();
    const b = await buildRepoMap({ root, maxTokens: 200, focus: { text: "boot the server" } });
    expect(b.text).toBe(a.text);
  });

  it("parses each file once, until it changes, and keeps that on disk when asked", async () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-map-cache-"));
    try {
      const first = await buildRepoMap({ root, maxTokens: 200, cacheDir });
      expect(first).toMatchObject({ parsed: 5, fromCache: 0 });
      const second = await buildRepoMap({ root, maxTokens: 200, cacheDir });
      expect(second).toMatchObject({ parsed: 0, fromCache: 5 });

      // A new process: memory is empty, the disk is not.
      clearMemoryCache();
      write("src/lonely.ts", "export function lonelyHelper() { return 2; }\nexport function another() {}\n");
      fs.utimesSync(path.join(root, "src/lonely.ts"), new Date(), new Date(Date.now() + 5000));
      const third = await buildRepoMap({ root, maxTokens: 1000, cacheDir });
      expect(third).toMatchObject({ parsed: 1, fromCache: 4 });
      expect(third.text).toContain("another()");
    } finally {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("builds from what it parsed when time runs out, and says the map is partial", async () => {
    const map = await buildRepoMap({ root, maxTokens: 200, timeBudgetMs: -1 });
    expect(map).toMatchObject({ partial: true, filesIndexed: 0, text: "" });
  });

  it("stops when the task is stopped", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(buildRepoMap({ root, maxTokens: 200, signal: controller.signal })).rejects.toThrow();
  });

  it("records a minified file as having nothing to outline", async () => {
    write("src/bundle.js", `var a=1;${"x=1;".repeat(400)}\n`.repeat(10));
    const map = await buildRepoMap({ root, maxTokens: 1000 });
    expect(map.filesIndexed).toBe(6);
    expect(map.text).not.toContain("bundle.js:");
  });
});

describe("what counts as source", () => {
  it("honours .gitignore at every level, skips vendored and hidden folders, and never follows a link", async () => {
    write(".gitignore", "generated/\n*.gen.ts\n/scratch.ts\n!keep.gen.ts\n");
    write("generated/api.ts", "export function api() {}\n");
    write("src/types.gen.ts", "export type T = 1;\n");
    write("src/keep.gen.ts", "export type K = 1;\n");
    write("scratch.ts", "export const s = 1;\n");
    write("src/scratch.ts", "export const s2 = 1;\n");
    write("pkg/.gitignore", "local.ts\n");
    write("pkg/local.ts", "export const l = 1;\n");
    write("pkg/shared.ts", "export const sh = 1;\n");
    write("node_modules/dep/index.js", "module.exports = 1;\n");
    write("benchmarks/fixtures/sample/src/app.ts", "export function sample() {}\n");
    write(".github/scripts/x.js", "function x() {}\n");
    write("README.md", "# not code\n");
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "comu-map-outside-"));
    fs.writeFileSync(path.join(outside, "secret.ts"), "export const secret = 1;\n");
    fs.symlinkSync(outside, path.join(root, "linked"));
    fs.symlinkSync(path.join(outside, "secret.ts"), path.join(root, "src/linked.ts"));
    try {
      const found = (await discoverSourceFiles(root)).files.map(f => f.path).sort();
      expect(found).toEqual([
        "pkg/shared.ts",
        "src/cli.ts",
        "src/config.ts",
        "src/keep.gen.ts",
        "src/lonely.ts",
        "src/scratch.ts",
        "src/server.ts",
        "src/worker.ts"
      ]);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("reads .gitignore patterns as git does", () => {
    const rules = parseGitignore("# comment\n\nlogs/\n/top.ts\na/**/b.ts\n**/deep\n*.tmp\n!important.tmp\ndoc/*.ts\n", "");
    expect(isIgnored(rules, "logs", true)).toBe(true);
    expect(isIgnored(rules, "src/logs", true)).toBe(true);
    expect(isIgnored(rules, "logs", false)).toBe(false);
    expect(isIgnored(rules, "top.ts", false)).toBe(true);
    expect(isIgnored(rules, "src/top.ts", false)).toBe(false);
    expect(isIgnored(rules, "a/b.ts", false)).toBe(true);
    expect(isIgnored(rules, "a/x/y/b.ts", false)).toBe(true);
    expect(isIgnored(rules, "x/y/deep", true)).toBe(true);
    expect(isIgnored(rules, "q/file.tmp", false)).toBe(true);
    expect(isIgnored(rules, "q/important.tmp", false)).toBe(false);
    expect(isIgnored(rules, "doc/a.ts", false)).toBe(true);
    expect(isIgnored(rules, "doc/sub/a.ts", false)).toBe(false);
    const nested = parseGitignore("/only-here.ts\n", "pkg");
    expect(isIgnored(nested, "pkg/only-here.ts", false)).toBe(true);
    expect(isIgnored(nested, "pkg/sub/only-here.ts", false)).toBe(false);
    expect(isIgnored(nested, "only-here.ts", false)).toBe(false);
  });
});

describe("an outline of one file", () => {
  it("lists every definition with its line, nested", async () => {
    const tags = await outlineSource("x.py", "class A:\n    def b(self):\n        pass\n\ndef c():\n    pass\n");
    expect(formatOutline(tags!)).toBe("1: class A:\n  2: def b(self):\n5: def c():");
    expect(await outlineSource("notes.md", "# hi")).toBeUndefined();
  });
});

describe("on a real repository", () => {
  it("maps COMU's own agent core into a useful outline within budget", async () => {
    const map = await buildRepoMap({ root: path.resolve(__dirname, "../../agent-core"), maxTokens: 1024, focus: { text: "change how the system prompt is built" } });
    expect(map.tokens).toBeLessThanOrEqual(1024);
    expect(map.filesIndexed).toBeGreaterThan(10);
    expect(map.text).toContain("buildTaskSystemPrompt");
  }, 30000);
});
