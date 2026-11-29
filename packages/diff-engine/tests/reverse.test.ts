import { describe, it, expect } from "vitest";
import { ComuDiffEngine } from "../src/engine.js";
import { reverseUnifiedDiff } from "../src/reverse.js";

const engine = new ComuDiffEngine();

describe("reverseUnifiedDiff", () => {
  const cases: Record<string, [string, string]> = {
    "an ordinary change": ["a\nb\nc\n", "a\nB\nc\nd\n"],
    "CRLF line endings": ["a\r\nb\r\nc\r\n", "a\r\nB\r\nc\r\n"],
    "a file that had no final newline": ["a\nb", "a\nb\nc\n"],
    "a change that removed the final newline": ["a\nb\n", "a\nX"],
    "a file emptied": ["a\nb\n", ""],
    "a file written from nothing": ["", "new file\nline 2\n"],
    "non-ASCII text": ["héllo “x”\n", "héllo “y”\n"],
    "a large rewrite": [
      Array.from({ length: 300 }, (_, i) => `line ${i}`).join("\n") + "\n",
      Array.from({ length: 300 }, (_, i) => (i % 7 ? `line ${i}` : `changed ${i}`)).join("\n") + "\n"
    ]
  };

  for (const [name, [before, after]] of Object.entries(cases)) {
    it(`gives back exactly what was there before ${name}`, () => {
      const patch = engine.createUnifiedDiff("f.txt", before, after);
      expect(reverseUnifiedDiff(patch, after)).toBe(before);
    });
  }

  it("refuses when the file no longer matches what the change produced", () => {
    const patch = engine.createUnifiedDiff("f.txt", "a\nb\nc\n", "a\nB\nc\n");
    expect(reverseUnifiedDiff(patch, "a\nsomething else\nc\n")).toBeUndefined();
  });

  it("refuses something that is not a single-file diff", () => {
    expect(reverseUnifiedDiff("not a diff at all", "x")).toBeUndefined();
    const two = engine.createUnifiedDiff("a", "1\n", "2\n") + engine.createUnifiedDiff("b", "1\n", "2\n");
    expect(reverseUnifiedDiff(two, "2\n")).toBeUndefined();
  });
});
