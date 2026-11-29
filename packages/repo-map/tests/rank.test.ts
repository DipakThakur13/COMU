import { describe, it, expect } from "vitest";
import type { Definition, FileTags } from "../src/parser";
import { isTestFile, nameWeight, rankDefinitions } from "../src/rank";

const def = (name: string, kind: Definition["kind"], line: number, parent?: number): Definition => ({
  name,
  kind,
  line,
  startLine: line,
  endLine: line,
  signature: name,
  ...(parent === undefined ? {} : { parent })
});
const file = (definitions: Definition[], references: Record<string, number> = {}, members: Record<string, number> = {}): FileTags => ({ definitions, references, members });
const noFocus = { files: new Map<string, number>(), identifiers: new Set<string>(), distinctive: new Set<string>() };
const order = (tags: Map<string, FileTags>, focus = noFocus) =>
  rankDefinitions(tags, focus).definitions.map(r => tags.get(r.file)!.definitions[r.index].name);

describe("ranking", () => {
  it("counts a.push for a method only where the file uses something from the method's file", () => {
    const tags = new Map<string, FileTags>([
      ["queue.ts", file([def("Queue", "class", 1), def("push", "method", 2, 0)])],
      ["real.ts", file([def("enqueue", "function", 2)], { Queue: 1 }, { push: 1 })],
      ...["a", "b", "c", "d", "e", "f"].map(n => [`use_${n}.ts`, file([def(`go_${n}`, "function", 1)], { items: 1 }, { push: 1 })] as [string, FileTags])
    ]);
    const ranked = order(tags);
    expect(ranked.indexOf("Queue")).toBeLessThan(ranked.indexOf("push"));
    const scores = rankDefinitions(tags, noFocus);
    const push = scores.definitions.find(r => r.file === "queue.ts" && r.index === 1)!;
    const enqueue = scores.definitions.find(r => r.file === "real.ts")!;
    // push is reached from real.ts, which imports Queue, and from none of the six that do not.
    expect(push.score).toBeGreaterThan(enqueue.score);
  });

  it("never lets a bare name reach a method", () => {
    const tags = new Map<string, FileTags>([
      ["render.ts", file([def("Renderer", "class", 1), def("event", "method", 2, 0)])],
      ["a.ts", file([def("a", "function", 1)], { event: 5 })],
      ["b.ts", file([def("b", "function", 1)], { event: 5 })]
    ]);
    const scores = rankDefinitions(tags, noFocus).definitions;
    const event = scores.find(r => r.file === "render.ts" && r.index === 1)!;
    const renderer = scores.find(r => r.file === "render.ts" && r.index === 0)!;
    // Only the floor every definition gets: nested ranks below its own class.
    expect(event.score).toBeLessThan(renderer.score);
  });

  it("follows the focus: what the focused file uses ranks first", () => {
    const tags = new Map<string, FileTags>([
      ["auth.ts", file([def("login", "function", 1)], { hashPassword: 1 })],
      ["crypto.ts", file([def("hashPassword", "function", 1)])],
      ["billing.ts", file([def("charge", "function", 1)], { formatMoney: 1 })],
      ["money.ts", file([def("formatMoney", "function", 1)])]
    ]);
    const focused = order(tags, { files: new Map([["billing.ts", 1]]), identifiers: new Set<string>(), distinctive: new Set<string>() });
    expect(focused.indexOf("formatMoney")).toBeLessThan(focused.indexOf("hashPassword"));
    const other = order(tags, { files: new Map([["auth.ts", 1]]), identifiers: new Set<string>(), distinctive: new Set<string>() });
    expect(other.indexOf("hashPassword")).toBeLessThan(other.indexOf("formatMoney"));
  });

  it("weighs names as Aider does, and damps the ambiguous ones", () => {
    expect(nameWeight("parseConfig", 1, false)).toBe(10);
    expect(nameWeight("parse_config", 1, false)).toBe(10);
    expect(nameWeight("parse", 1, false)).toBe(1);
    expect(nameWeight("parse", 1, true)).toBe(10);
    expect(nameWeight("_cache", 1, false)).toBeCloseTo(0.1);
    expect(nameWeight("e", 1, false)).toBeCloseTo(0.1);
    expect(nameWeight("init", 9, false)).toBeCloseTo(0.1);
  });

  it("knows a test file when it sees one", () => {
    for (const f of ["tests/a.ts", "src/__tests__/a.tsx", "a.test.ts", "a.spec.js", "pkg/a_test.go", "test_a.py", "a_test.py", "FooTest.java", "spec/a_spec.rb"]) {
      expect(isTestFile(f)).toBe(true);
    }
    for (const f of ["src/a.ts", "src/testing.ts", "latest/a.ts", "contest.py"]) expect(isTestFile(f)).toBe(false);
  });
});
