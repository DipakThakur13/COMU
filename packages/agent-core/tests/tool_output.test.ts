import { describe, it, expect } from "vitest";
import { MAX_COMMAND_OUTPUT, changedRegion, formatToolResult } from "../src/tool_output.js";

/**
 * What the model reads back from a tool. It used to be the tool's structure as JSON: a file was one
 * escaped string with `\n` for every line break and no line numbers. Agents that code well answer in
 * plain text a person would read, and copying text into an edit is only reliable from that.
 */
describe("what the model reads back from each tool", () => {
  it("numbers a file's lines and says where it ends", () => {
    const out = formatToolResult("read_file", { path: "src/a.ts" }, { content: "const a = 1;\nexport default a;", hash: "h", lineCount: 2, truncated: false });
    expect(out).toBe("1: const a = 1;\n2: export default a;\n(end of src/a.ts, 2 lines)");
    expect(out).not.toContain("\\n");
    expect(out).not.toContain("hash");
  });

  it("numbers a range from its first line and says how to read on", () => {
    const out = formatToolResult("read_file", { path: "big.ts" }, { content: "ten\neleven", startLine: 10, endLine: 11, lineCount: 400 });
    expect(out).toBe("10: ten\n11: eleven\n(lines 10-11 of 400 in big.ts; read from startLine 12 for more)");
  });

  it("cuts a minified line rather than flooding the context", () => {
    const out = formatToolResult("read_file", { path: "min.js" }, { content: "x".repeat(5000), lineCount: 1 });
    expect(out.length).toBeLessThan(2200);
    expect(out).toContain("(line cut)");
  });

  it("lists matches as path:line: text, with a count", () => {
    const out = formatToolResult("search_text", { query: "add" }, { matches: [{ path: "src/a.ts", line: 3, preview: "export const add = 1;\n" }], truncated: false });
    expect(out).toBe("1 match:\nsrc/a.ts:3: export const add = 1;");
    expect(formatToolResult("search_text", {}, { matches: [] })).toBe("No matches.");
  });

  it("lists files and folders one per line, folders marked", () => {
    expect(formatToolResult("find_files", {}, { files: ["b.ts", "a.ts"], truncated: false })).toBe("b.ts\na.ts");
    expect(formatToolResult("list_directory", {}, [{ name: "src", isDirectory: true }, { name: "README.md", isDirectory: false }])).toBe("README.md\nsrc/");
    expect(formatToolResult("list_directory", {}, [])).toBe("(empty folder)");
  });

  it("answers an edit with the lines it changed, numbered as read_file numbers them", () => {
    const before = "a\nb\nc\nd\ne\nf\ng";
    const after = "a\nb\nc\nD!\ne\nf\ng";
    const out = formatToolResult("edit_file", { path: "x.txt" }, { success: true, matchedBy: ["exact"], replacements: 1 }, { before, after });
    expect(out).toBe("Edited x.txt: 1 replacement. The changed lines now read:\n1: a\n2: b\n3: c\n4: D!\n5: e\n6: f\n7: g");
  });

  it("says when an edit's text was matched loosely, so the model checks it", () => {
    const out = formatToolResult("edit_file", { path: "x.ts" }, { success: true, matchedBy: ["indentation"], replacements: 1 });
    expect(out).toMatch(/matched after allowing for whitespace or indentation differences/);
  });

  it("says whether a write created a file or replaced one", () => {
    expect(formatToolResult("write_file", { path: "n.py", content: "a\nb\n" }, { success: true }, { after: "a\nb\n" })).toBe("Created n.py (2 lines).");
    expect(formatToolResult("write_file", { path: "n.py", content: "a" }, { success: true }, { before: "old", after: "a" })).toBe("Wrote n.py (1 line).");
  });

  it("gives a command's exit code and output, keeping the end of a long one", () => {
    expect(formatToolResult("execute_command", {}, { exitCode: 0, stdout: "ok\n", stderr: "" })).toBe("Exit code 0\nok");
    const long = formatToolResult("execute_command", {}, { exitCode: 1, stdout: "x".repeat(MAX_COMMAND_OUTPUT + 500), stderr: "Error: the end" });
    expect(long.startsWith("Exit code 1\n…(")).toBe(true);
    expect(long.endsWith("Error: the end")).toBe(true);
    expect(formatToolResult("execute_command", {}, { exitCode: 0, stdout: "", stderr: "" })).toBe("Exit code 0\n(no output)");
  });

  it("falls back to JSON for anything else, cut to a bound", () => {
    expect(formatToolResult("git_commit", {}, { success: true, commitHash: "abc" })).toBe('{"success":true,"commitHash":"abc"}');
    expect(formatToolResult("mystery", {}, "already text")).toBe("already text");
  });

  it("finds the changed region at either end of a file, and none when nothing changed", () => {
    expect(changedRegion("a\nb", "a\nb")).toBeUndefined();
    expect(changedRegion("a\nb", "a\nb\nc", 0)).toBe("3: c");
    expect(changedRegion("x\nb", "y\nb", 0)).toBe("1: y");
  });
});
