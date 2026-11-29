import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { ReportedDiagnostic } from "@comu/protocol";
import { ModelProvider, ModelRequest, ModelResponse, ModelMessage } from "@comu/model-core";
import { ToolExecutor, ToolRegistry } from "@comu/tool-core";
import { ComuDiffEngine } from "@comu/diff-engine";
import { AgentOrchestrator } from "../src/orchestrator.js";
import { compareDiagnostics, describeDiagnostics, orderForReading } from "../src/diagnostics_feedback.js";
import type { DiagnosticsSource } from "../src/interfaces.js";

const err = (message: string, line = 1, over: Partial<ReportedDiagnostic> = {}): ReportedDiagnostic => ({
  severity: "error",
  message,
  line,
  column: 1,
  source: "ts",
  code: "2304",
  ...over
});

describe("telling new problems from old", () => {
  it("marks a problem that was there before as not introduced, wherever it moved", () => {
    const before = [err("Cannot find name 'a'.", 3)];
    const after = [err("Cannot find name 'a'.", 9), err("Cannot find name 'b'.", 12)];
    expect(compareDiagnostics(before, after).map(d => [d.message, d.introduced])).toEqual([
      ["Cannot find name 'a'.", false],
      ["Cannot find name 'b'.", true]
    ]);
  });

  it("counts duplicates: one old copy does not excuse a second", () => {
    const items = compareDiagnostics([err("x")], [err("x"), err("x")]);
    expect(items.map(d => d.introduced)).toEqual([false, true]);
  });

  it("treats every problem as new when nothing was known before", () => {
    expect(compareDiagnostics(undefined, [err("x")])[0].introduced).toBe(true);
  });

  it("orders introduced errors first", () => {
    const items = compareDiagnostics(
      [err("old error", 1)],
      [err("old error", 1), err("new warning", 2, { severity: "warning" }), err("new error", 5)]
    );
    expect(orderForReading(items).map(d => d.message)).toEqual(["new error", "new warning", "old error"]);
  });
});

describe("the note the model reads", () => {
  it("lists the problems with their place, source, and whether this change caused them", () => {
    const items = compareDiagnostics([err("Old one.", 1)], [err("Old one.", 1), err("Cannot find name 'foo'.", 12, { column: 5 })]);
    const note = describeDiagnostics("src/a.ts", items);
    expect(note).toContain("VS Code reports 2 errors in src/a.ts after this change, 1 of them new:");
    expect(note).toContain("- error, line 12:5, ts(2304): Cannot find name 'foo'.");
    expect(note).toContain("Old one. (already there before this change)");
    expect(note).toMatch(/Fix the problems this change introduced before you finish/);
  });

  it("says plainly when there is nothing wrong", () => {
    expect(describeDiagnostics("src/a.ts", [])).toBe("VS Code reports no problems in src/a.ts after this change.");
  });

  it("does not ask for a fix when nothing is new", () => {
    expect(describeDiagnostics("a.ts", compareDiagnostics([err("x")], [err("x")]))).toMatch(/None of these is new/);
  });

  it("bounds the list and says how many more there are", () => {
    const many = Array.from({ length: 20 }, (_, i) => err(`problem ${i}`, i + 1));
    const note = describeDiagnostics("a.ts", compareDiagnostics(undefined, many));
    expect(note).toContain("- and 5 more.");
  });
});

/**
 * Through orchestrator.run(), on purpose: the kernel copies its input field by field, so a
 * diagnostics source dropped on the way in would make this test fail rather than pass quietly.
 */
describe("diagnostics in the agent loop", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "comu-diag-"));
    writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  class OneEditModel implements ModelProvider {
    id = "one";
    name = "One";
    requests: ModelMessage[][] = [];
    getCapabilities() {
      return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 100_000 };
    }
    async generate(req: ModelRequest): Promise<ModelResponse> {
      this.requests.push(JSON.parse(JSON.stringify(req.messages ?? [])));
      if (this.requests.length === 1) {
        return { text: "", toolCalls: [{ id: "w1", name: "write_file", arguments: { path: "a.ts", content: "export const a = foo;\n" } }] };
      }
      return { text: "Changed a.ts." };
    }
  }

  const sha = (s: string) => createHash("sha256").update(s).digest("hex");

  async function run(diagnostics?: DiagnosticsSource) {
    const model = new OneEditModel();
    const registry = new ToolRegistry();
    registry.register({
      name: "read_file",
      description: "read",
      capabilities: ["read"],
      inputSchema: {},
      execute: async (args: any) => {
        const p = join(root, args.path);
        if (!existsSync(p)) throw new Error("missing");
        const content = readFileSync(p, "utf8");
        return { content, hash: sha(content) };
      }
    });
    registry.register({
      name: "write_file",
      description: "write",
      capabilities: ["write"],
      inputSchema: {},
      execute: async (args: any) => {
        writeFileSync(join(root, args.path), args.content);
        return { success: true };
      }
    });
    const events: any[] = [];
    await new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine()).run({
      taskId: "d1",
      workspaceRoot: root,
      mode: "AGENT",
      autonomy: "auto",
      systemPrompt: "",
      userPrompt: "use foo in a.ts",
      limits: { maxSteps: 6, maxToolCalls: 4, maxExecutionTimeMs: 10_000 },
      diagnostics,
      onEvent: e => events.push(e)
    });
    const toolMessage = model.requests[1]?.find(m => m.role === "tool");
    return { events, toolText: String(toolMessage?.content ?? "") };
  }

  it("asks for the written content's diagnostics and puts them in the result the model reads", async () => {
    const asked: Array<{ path: string; hash?: string }> = [];
    const { events, toolText } = await run({
      current: () => [],
      afterWrite: async (path, hash) => {
        asked.push({ path, hash });
        return [err("Cannot find name 'foo'.", 1, { column: 18 })];
      }
    });
    expect(asked).toEqual([{ path: "a.ts", hash: sha("export const a = foo;\n") }]);
    expect(toolText).toContain("VS Code reports 1 error in a.ts after this change:");
    expect(toolText).toContain("line 1:18, ts(2304): Cannot find name 'foo'.");

    const change = events.find(e => e.type === "change.created");
    expect(change.hash).toBe(sha("export const a = foo;\n"));
    const reported = events.find(e => e.type === "diagnostics.reported");
    expect(reported).toMatchObject({ path: "a.ts", errors: 1, warnings: 0, introduced: 1 });
  });

  it("adds nothing, and waits for nothing, without a diagnostics source", async () => {
    const { events, toolText } = await run(undefined);
    expect(toolText).not.toContain("VS Code");
    expect(events.some(e => e.type === "diagnostics.reported")).toBe(false);
  });

  it("adds nothing when the editor does not answer in time", async () => {
    const { toolText } = await run({ current: () => undefined, afterWrite: async () => undefined });
    expect(toolText).not.toContain("VS Code");
  });
});
