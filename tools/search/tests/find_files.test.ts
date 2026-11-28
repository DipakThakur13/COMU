import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolContext } from "@comu/tool-core";
import { compileGlob } from "../src/glob.js";
import { FindFilesTool } from "../src/find_files.js";
import { SearchTextTool } from "../src/search_text.js";

describe("compileGlob", () => {
  const m = (pattern: string, p: string) => compileGlob(pattern).test(p);

  it("matches a name-only pattern at any depth", () => {
    expect(m("*.ts", "a.ts")).toBe(true);
    expect(m("*.ts", "src/deep/a.ts")).toBe(true);
    expect(m("*.ts", "src/a.tsx")).toBe(false);
    expect(m("package.json", "apps/web/package.json")).toBe(true);
  });

  it("anchors a pattern with a slash to the search root", () => {
    expect(m("src/*.ts", "src/a.ts")).toBe(true);
    expect(m("src/*.ts", "src/x/a.ts")).toBe(false);
    expect(m("src/*.ts", "lib/src/a.ts")).toBe(false);
  });

  it("lets ** span zero or more directories", () => {
    expect(m("src/**/*.test.ts", "src/a.test.ts")).toBe(true);
    expect(m("src/**/*.test.ts", "src/x/y/a.test.ts")).toBe(true);
    expect(m("**/*.py", "a.py")).toBe(true);
    expect(m("docs/**", "docs/a/b.md")).toBe(true);
  });

  it("supports alternatives, ? and character classes", () => {
    expect(m("*.{ts,tsx}", "a.tsx")).toBe(true);
    expect(m("*.{ts,tsx}", "a.js")).toBe(false);
    expect(m("file?.js", "file1.js")).toBe(true);
    expect(m("[ab].md", "b.md")).toBe(true);
    expect(m("[!ab].md", "a.md")).toBe(false);
  });

  it("treats regex metacharacters in names literally", () => {
    expect(m("a+b(1).ts", "a+b(1).ts")).toBe(true);
    expect(m("a.ts", "abts")).toBe(false);
  });

  it("rejects an empty or unclosed pattern", () => {
    expect(() => compileGlob("  ")).toThrow();
    expect(() => compileGlob("*.{ts,js")).toThrow(/Unclosed/);
  });
});

describe("find_files and scoped search_text", () => {
  let root: string;
  let ctx: ToolContext;
  const write = (rel: string, text = "") => {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), text);
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "comu-find-"));
    ctx = { taskId: "t", workspace: { rootPath: root }, limits: { maxResults: 100, maxBytes: 1024 * 1024 } };
    write("src/app.ts", "export const token = refreshToken();\n");
    write("src/app.test.ts", "refreshToken();\n");
    write("src/ui/view.tsx", "const token = 1;\n");
    write("lib/util.py", "token = None\n");
    write("node_modules/pkg/index.ts", "refreshToken();\n");
    write(".venv/lib/site.py", "token\n");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("finds by name at any depth and skips vendored directories", async () => {
    const r = await FindFilesTool.execute({ pattern: "*.ts" }, ctx);
    expect([...r.files].sort()).toEqual(["src/app.test.ts", "src/app.ts"]);
    expect(r.truncated).toBe(false);
  });

  it("lists the most recently modified first", async () => {
    utimesSync(join(root, "src/app.ts"), new Date(2020, 0, 1), new Date(2020, 0, 1));
    utimesSync(join(root, "src/app.test.ts"), new Date(2025, 0, 1), new Date(2025, 0, 1));
    expect((await FindFilesTool.execute({ pattern: "*.ts" }, ctx)).files).toEqual(["src/app.test.ts", "src/app.ts"]);
  });

  it("scopes to a directory and still returns workspace-relative paths", async () => {
    const r = await FindFilesTool.execute({ pattern: "*.{ts,tsx}", path: "src/ui" }, ctx);
    expect(r.files).toEqual(["src/ui/view.tsx"]);
  });

  it("reports truncation at the result limit", async () => {
    ctx.limits.maxResults = 1;
    const r = await FindFilesTool.execute({ pattern: "**/*" }, ctx);
    expect(r.files).toHaveLength(1);
    expect(r.truncated).toBe(true);
  });

  it("refuses a directory outside the workspace", async () => {
    await expect(FindFilesTool.execute({ pattern: "*", path: "../" }, ctx)).rejects.toThrow();
  });

  it("refuses an invalid pattern with a reason", async () => {
    await expect(FindFilesTool.execute({ pattern: "{a" }, ctx)).rejects.toThrow(/Invalid pattern/);
  });

  it("search_text narrows by include glob and by directory", async () => {
    const byGlob = await SearchTextTool.execute({ query: "token", include: "*.py" }, ctx);
    expect(byGlob.matches.map(m => m.path)).toEqual(["lib/util.py"]);

    const byDir = await SearchTextTool.execute({ query: "refreshToken", path: "src" }, ctx);
    expect(byDir.matches.map(m => m.path).sort()).toEqual(["src/app.test.ts", "src/app.ts"]);
  });
});
