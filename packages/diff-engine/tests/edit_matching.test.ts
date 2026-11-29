import { describe, it, expect } from "vitest";
import { applyEdit, EditMatchError } from "../src/edit_matching.js";

function code(err: unknown): string | undefined {
  return err instanceof EditMatchError ? err.code : undefined;
}

describe("applyEdit: strategy cascade", () => {
  it("prefers an exact match and leaves newText verbatim", () => {
    const r = applyEdit("const a = 1;\nconst b = 2;\n", { oldText: "const b = 2;", newText: "const b = 3;" });
    expect(r.strategy).toBe("exact");
    expect(r.content).toBe("const a = 1;\nconst b = 3;\n");
  });

  it("matches an LF edit against a CRLF file and writes CRLF", () => {
    const file = "line one\r\nline two\r\nline three\r\n";
    const r = applyEdit(file, { oldText: "line one\nline two", newText: "first\nsecond" });
    expect(r.strategy).toBe("line-endings");
    expect(r.content).toBe("first\r\nsecond\r\nline three\r\n");
  });

  it("reads typographic quotes and dashes in the file as the plain ones the model wrote", () => {
    const file = "const msg = \u201CIt\u2019s done \u2013 ship it\u201D;\nconst other = \u201Ckeep\u201D;\n";
    const r = applyEdit(file, { oldText: 'const msg = "It\'s done - ship it";', newText: 'const msg = "Done";' });
    expect(r.strategy).toBe("typography");
    // Only the matched region changes; the rest of the file keeps its typographic quotes.
    expect(r.content).toBe('const msg = "Done";\nconst other = \u201Ckeep\u201D;\n');
  });

  it("ignores trailing whitespace the model dropped", () => {
    const file = "function f() {   \n  return 1;\t\n}\n";
    const r = applyEdit(file, { oldText: "function f() {\n  return 1;\n}", newText: "function f() {\n  return 2;\n}" });
    expect(r.strategy).toBe("trailing-ws");
    expect(r.content).toBe("function f() {\n  return 2;\n}\n");
  });

  it("matches a block written at the wrong indentation and re-indents the replacement", () => {
    const file = ["class A {", "    method() {", "        if (x) {", "            go();", "        }", "    }", "}", ""].join("\n");
    const r = applyEdit(file, {
      oldText: "if (x) {\n    go();\n}",
      newText: "if (x) {\n    go();\n    stop();\n}"
    });
    expect(r.strategy).toBe("indentation");
    expect(r.content).toBe(
      ["class A {", "    method() {", "        if (x) {", "            go();", "            stop();", "        }", "    }", "}", ""].join("\n")
    );
  });

  it("refuses an indentation match whose relative nesting differs", () => {
    // The model's block nests go() one level; the file nests it two. That is a different block.
    const file = "  if (x) {\n        go();\n  }\n";
    expect(() => applyEdit(file, { oldText: "if (x) {\n  go();\n}", newText: "if (y) {\n  go();\n}" })).not.toThrow();
    // ...but it is only accepted by the loosest strategy, never by the indentation one.
    expect(applyEdit(file, { oldText: "if (x) {\n  go();\n}", newText: "if (y) {\n  go();\n}" }).strategy).toBe("whitespace");
  });

  it("collapses whitespace inside a line as a last resort", () => {
    const file = "const   total = a +  b;\n";
    const r = applyEdit(file, { oldText: "const total = a + b;", newText: "const total = a + b + c;" });
    expect(r.strategy).toBe("whitespace");
    expect(r.content).toBe("const total = a + b + c;\n");
  });

  it("deletes whole lines when oldText ends with a newline and newText is empty", () => {
    const file = "keep 1\n  drop me  \nkeep 2\n";
    const r = applyEdit(file, { oldText: "drop me\n", newText: "" });
    expect(r.content).toBe("keep 1\nkeep 2\n");
  });
});

describe("applyEdit: safety rules", () => {
  it("refuses an ambiguous exact match and names the lines", () => {
    let err: unknown;
    try {
      applyEdit("x = 1\ny = 2\nx = 1\n", { oldText: "x = 1", newText: "x = 9" });
    } catch (e) {
      err = e;
    }
    expect(code(err)).toBe("AMBIGUOUS");
    expect(String((err as Error).message)).toMatch(/multiple times \(2 occurrences, at lines 1, 3\)/);
  });

  it("refuses an ambiguous loose match instead of picking one", () => {
    const file = "  call();\n\n    call();\n";
    let err: unknown;
    try {
      applyEdit(file, { oldText: "call();", newText: "callTwice();" });
    } catch (e) {
      err = e;
    }
    // "call();" is an exact substring twice, so exact matching already reports it.
    expect(code(err)).toBe("AMBIGUOUS");

    const file2 = "if (a)  {\n}\nif (a) {\n}\n";
    expect(() => applyEdit(file2, { oldText: "if  (a) {\n}", newText: "if (b) {\n}" })).toThrow(/multiple times/);
  });

  it("replaceAll changes every occurrence and reports the count", () => {
    const r = applyEdit("oldName(); oldName(); other();", { oldText: "oldName", newText: "newName", replaceAll: true });
    expect(r.content).toBe("newName(); newName(); other();");
    expect(r.replacements).toBe(2);
  });

  it("never matches whitespace-only oldText loosely", () => {
    expect(() => applyEdit("a\n\n\nb\n", { oldText: "   \n", newText: "x" })).toThrow(EditMatchError);
  });

  it("rejects empty oldText with a way forward", () => {
    expect(() => applyEdit("abc", { oldText: "", newText: "x" })).toThrow(/oldText is empty.*surrounding|include a few existing lines/);
  });

  it("rejects an edit that changes nothing", () => {
    expect(() => applyEdit("abc", { oldText: "b", newText: "b" })).toThrow(/identical/);
  });
});

describe("applyEdit: not found", () => {
  it("points at the closest region and the first differing line", () => {
    const file = ["export function add(a, b) {", "  return a + b;", "}", "", "export function sub(a, b) {", "  return a - b;", "}"].join("\n");
    let message = "";
    try {
      applyEdit(file, { oldText: "export function sub(a, b) {\n  return b - a;\n}", newText: "x" });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/closest region is lines 5-7 \(2 of 3 lines agree\)/);
    expect(message).toContain('you wrote "  return b - a;" but the file has "  return a - b;"');
  });

  it("says so plainly when nothing resembles oldText", () => {
    expect(() => applyEdit("alpha\nbeta\n", { oldText: "gamma\ndelta", newText: "x" })).toThrow(/No region of the file resembles it/);
  });
});
