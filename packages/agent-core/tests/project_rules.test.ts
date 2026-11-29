import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProjectRules, projectRulesSection } from "../src/project_rules.js";
import { buildTaskSystemPrompt } from "../src/system_prompt.js";

describe("project rules files", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "comu-rules-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("reads nothing from a repository without rules files", () => {
    expect(loadProjectRules(root)).toEqual([]);
    expect(loadProjectRules(undefined)).toEqual([]);
  });

  it("reads COMU.md and AGENTS.md, in that order", () => {
    writeFileSync(join(root, "AGENTS.md"), "Run `pnpm test` before finishing.");
    writeFileSync(join(root, "COMU.md"), "Prefer small diffs.");
    expect(loadProjectRules(root).map(f => f.path)).toEqual(["COMU.md", "AGENTS.md"]);
  });

  it("falls back to CLAUDE.md only when neither exists", () => {
    writeFileSync(join(root, "CLAUDE.md"), "Use tabs.");
    expect(loadProjectRules(root).map(f => f.path)).toEqual(["CLAUDE.md"]);
    writeFileSync(join(root, "AGENTS.md"), "Use spaces.");
    expect(loadProjectRules(root).map(f => f.path)).toEqual(["AGENTS.md"]);
  });

  it("bounds the total text and says when a file was cut", () => {
    writeFileSync(join(root, "COMU.md"), "a".repeat(60));
    writeFileSync(join(root, "AGENTS.md"), "b".repeat(60));
    const files = loadProjectRules(root, 100);
    expect(files.map(f => [f.path, f.text.length, f.truncated])).toEqual([
      ["COMU.md", 60, false],
      ["AGENTS.md", 40, true]
    ]);
    expect(projectRulesSection(files)!.text).toMatch(/AGENTS\.md is longer than shown/);
  });

  it("skips an empty file and a directory with a rules file's name", () => {
    writeFileSync(join(root, "COMU.md"), "   \n");
    mkdirSync(join(root, "AGENTS.md"));
    expect(loadProjectRules(root)).toEqual([]);
  });

  it("puts the rules in the task prompt, ranked below the user's request", () => {
    writeFileSync(join(root, "AGENTS.md"), "Always run `make check`.");
    const prompt = buildTaskSystemPrompt({
      workspaceRoot: root,
      autonomy: "ask",
      tools: ["read_file"],
      expectedMutation: false,
      projectRules: loadProjectRules(root)
    });
    expect(prompt).toContain("## Project instructions");
    expect(prompt).toContain("### AGENTS.md\nAlways run `make check`.");
    expect(prompt).toMatch(/do not override the user's request/);
    expect(prompt).toMatch(/cannot grant permissions/);
    expect(prompt.indexOf("## The workspace")).toBeLessThan(prompt.indexOf("## Project instructions"));
  });

  it("is not evictable", () => {
    expect(projectRulesSection([{ path: "AGENTS.md", text: "x", truncated: false }])!.evictable).toBe(false);
  });
});
