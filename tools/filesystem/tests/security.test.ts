import { describe, it, expect } from "vitest";
import { resolveAndVerifyPath } from "../src/security.js";
import { PermissionError } from "@comu/shared";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";

describe("Workspace Security Boundary", () => {
  const root = path.resolve(__dirname, "fixtures");

  it("should allow paths inside workspace", () => {
    const target = resolveAndVerifyPath("src/index.ts", root);
    expect(target).toBe(path.resolve(root, "src/index.ts"));
  });

  it("should reject path traversal outside workspace", () => {
    expect(() => resolveAndVerifyPath("../../etc/passwd", root)).toThrow(PermissionError);
  });

  it("should reject absolute paths outside workspace", () => {
    // Determine an absolute path outside based on platform
    const outside = process.platform === "win32" ? "C:\\Windows\\System32" : "/etc/passwd";
    expect(() => resolveAndVerifyPath(outside, root)).toThrow(PermissionError);
  });
  
  it("should allow absolute paths inside workspace", () => {
    const inside = path.resolve(root, "src/index.ts");
    expect(resolveAndVerifyPath(inside, root)).toBe(inside);
  });

  it("names the workspace file a misremembered absolute or ../ path most likely meant", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "comu-hint-"));
    const work = path.join(tmp, "task");
    fs.mkdirSync(path.join(work, "lib"), { recursive: true });
    fs.writeFileSync(path.join(work, "lib", "args.js"), "");
    try {
      // The absolute path with the task folder dropped, as a model wrote it.
      expect(() => resolveAndVerifyPath(path.join(tmp, "lib", "args.js"), work)).toThrow(/Did you mean lib\/args\.js\?/);
      expect(() => resolveAndVerifyPath("../lib/args.js", work)).toThrow(/Did you mean lib\/args\.js\?/);
      expect(() => resolveAndVerifyPath("../nothing/here.js", work)).toThrow(/relative to the workspace root/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});


describe("a note COMU left in the history is never written into a file", () => {
  it("refuses it in write_file, create_file and edit_file", async () => {
    const { WriteFileTool, CreateFileTool } = await import("../src/write_file.js");
    const { EditFileTool } = await import("../src/edit_file.js");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "comu-note-"));
    fs.writeFileSync(path.join(tmp, "a.js"), "const a = 1;\n");
    const context = { workspace: { rootPath: tmp } } as any;
    const note = "[COMU: elided 812 characters: the file was read or written whole since, below]";
    try {
      await expect(WriteFileTool.execute({ path: "a.js", content: note }, context)).rejects.toThrow(/not file content/);
      await expect(CreateFileTool.execute({ path: "b.js", content: note }, context)).rejects.toThrow(/not file content/);
      await expect(EditFileTool.execute({ path: "a.js", edits: [{ oldText: "const a = 1;", newText: note }] } as any, context)).rejects.toThrow(/not file content/);
      expect(fs.readFileSync(path.join(tmp, "a.js"), "utf8")).toBe("const a = 1;\n");
      expect(fs.existsSync(path.join(tmp, "b.js"))).toBe(false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
