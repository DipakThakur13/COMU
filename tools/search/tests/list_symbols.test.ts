import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ToolContext } from "@comu/tool-core";
import { ListSymbolsTool } from "../src/list_symbols.js";

describe("list_symbols", () => {
  let root: string;
  let ctx: ToolContext;
  const write = (rel: string, text: string) => {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), text);
  };

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "comu-symbols-")));
    ctx = { taskId: "t", workspace: { rootPath: root }, limits: { maxResults: 100, maxBytes: 1024 * 1024 } };
    write("src/store.ts", "export class Store {\n  get(key: string) {}\n  set(key: string, value: unknown) {}\n}\nexport function open() { return new Store(); }\n");
    write("src/util.py", "def slug(text):\n    return text\n");
    write("src/notes.md", "# notes\n");
    write("src/deep/inner.ts", "export const hidden = 1;\n");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("outlines a file with lines, methods under their class", async () => {
    const result = await ListSymbolsTool.execute({ path: "src/store.ts" }, ctx);
    expect(result).toEqual({
      files: [{ path: "src/store.ts", outline: "1: export class Store\n  2: get(key: string)\n  3: set(key: string, value: unknown)\n5: export function open()", symbols: 4 }],
      symbolCount: 4,
      truncated: false
    });
  });

  it("outlines each source file directly inside a folder, and nothing below it", async () => {
    const result = await ListSymbolsTool.execute({ path: "src" }, ctx);
    expect(result.files.map(f => f.path)).toEqual(["src/store.ts", "src/util.py"]);
    expect(result.files[1].outline).toBe("1: def slug(text):");
    expect(result.symbolCount).toBe(5);
  });

  it("says plainly what it cannot outline", async () => {
    await expect(ListSymbolsTool.execute({ path: "src/notes.md" }, ctx)).rejects.toThrow(/cannot outline \.md files.*Read the file instead/);
    await expect(ListSymbolsTool.execute({ path: "src/missing.ts" }, ctx)).rejects.toThrow(/does not exist/);
    mkdirSync(join(root, "empty"));
    await expect(ListSymbolsTool.execute({ path: "empty" }, ctx)).rejects.toThrow(/no source files directly inside it/);
  });

  it("stays inside the workspace, links included", async () => {
    await expect(ListSymbolsTool.execute({ path: "../" }, ctx)).rejects.toThrow(/outside workspace/);
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "comu-symbols-out-")));
    try {
      writeFileSync(join(outside, "secret.ts"), "export function secret() {}\n");
      symlinkSync(join(outside, "secret.ts"), join(root, "src/link.ts"));
      await expect(ListSymbolsTool.execute({ path: "src/link.ts" }, ctx)).rejects.toThrow(/outside workspace/);
      const folder = await ListSymbolsTool.execute({ path: "src" }, ctx);
      expect(folder.files.map(f => f.path)).not.toContain("src/link.ts");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
