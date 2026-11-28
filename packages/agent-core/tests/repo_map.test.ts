import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentOrchestrator } from "../src/orchestrator.js";
import { repoMapBudget, repoMapFocus, repoMapSection, type RepoMapSettings } from "../src/repo_map.js";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { ToolExecutor, ToolRegistry } from "@comu/tool-core";
import { ComuDiffEngine } from "@comu/diff-engine";
import { clearMemoryCache } from "@comu/repo-map";

/** Answers at once, and keeps the system prompt it was given. */
class RecordingModel implements ModelProvider {
  id = "rec";
  name = "Recording";
  systemPrompts: string[] = [];
  constructor(private window = 128_000) {}
  getCapabilities() {
    return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: this.window };
  }
  async generate(req: ModelRequest): Promise<ModelResponse> {
    this.systemPrompts.push(req.systemPrompt ?? "");
    return { text: "Answered." };
  }
}

let root: string;
beforeEach(() => {
  clearMemoryCache();
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-core-map-")));
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src/billing.ts"), "export class Invoice {\n  total(): number { return 0; }\n}\nexport function chargeCustomer(invoice: Invoice) { return invoice.total(); }\n");
  fs.writeFileSync(path.join(root, "src/api.ts"), "import { chargeCustomer, Invoice } from './billing';\nexport function handle() { return chargeCustomer(new Invoice()); }\n");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

async function run(options: { mode?: "ASK" | "CHAT"; repoMap?: RepoMapSettings; window?: number; prompt?: string } = {}) {
  const model = new RecordingModel(options.window);
  const registry = new ToolRegistry();
  registry.register({ name: "read_file", description: "read", capabilities: ["read"], inputSchema: {}, execute: async () => ({ content: "", hash: "h" }) });
  const events: any[] = [];
  const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
  const result = await orchestrator.run({
    taskId: "map",
    workspaceRoot: root,
    mode: options.mode ?? "ASK",
    autonomy: "readonly",
    systemPrompt: "",
    userPrompt: options.prompt ?? "How is a customer charged?",
    repoMap: options.repoMap,
    limits: { maxSteps: 5, maxToolCalls: 5, maxExecutionTimeMs: 20_000 },
    onEvent: e => events.push(e)
  });
  return { model, events, result };
}

describe("the repository map in a task", () => {
  it("puts a ranked outline in the first prompt and journals what it cost", async () => {
    const { model, events, result } = await run({ repoMap: { maxTokens: 1024 } });
    expect(result.status).toBe("completed");
    const prompt = model.systemPrompts[0];
    expect(prompt).toContain("## Repository map");
    expect(prompt).toContain("src/billing.ts:\n  1: export class Invoice");
    expect(prompt).toContain("4: export function chargeCustomer(invoice: Invoice)");
    expect(prompt).toContain("read_file with a range starting there lands on it");
    const mapped = events.find(e => e.type === "context.repo_mapped");
    expect(mapped).toMatchObject({ budgetTokens: 1024, sourceFiles: 2, filesIndexed: 2, partial: false });
    expect(mapped.tokens).toBeGreaterThan(0);
    expect(mapped.tokens).toBeLessThanOrEqual(1024);
    expect(mapped.error).toBeUndefined();
  }, 30000);

  it("focuses on the file open in the editor", async () => {
    const { events } = await run({ repoMap: { maxTokens: 1024, editor: { activeFile: path.join(root, "src/api.ts"), openFiles: ["/elsewhere/x.ts"] } }, prompt: "explain this" });
    expect(events.find(e => e.type === "context.repo_mapped").focusFiles).toEqual(["src/api.ts"]);
  }, 30000);

  it("builds nothing when the host does not ask, when it is off, or when the task only talks", async () => {
    for (const options of [{}, { repoMap: { maxTokens: 0 } }, { mode: "CHAT" as const, repoMap: { maxTokens: 1024 } }]) {
      const { model, events } = await run(options);
      expect(model.systemPrompts.join("\n")).not.toContain("## Repository map");
      expect(events.some(e => e.type === "context.repo_mapped")).toBe(false);
    }
  }, 30000);

  it("scales the map to a small model's window, and skips it when the window is too small", async () => {
    const { events } = await run({ repoMap: { maxTokens: 4096 }, window: 8192 });
    expect(events.find(e => e.type === "context.repo_mapped").budgetTokens).toBe(512);
    const tiny = await run({ repoMap: { maxTokens: 4096 }, window: 2048 });
    expect(tiny.events.some(e => e.type === "context.repo_mapped")).toBe(false);
  }, 30000);
});

describe("its parts", () => {
  it("budgets a sixteenth of the window at most, nothing under 256 tokens", () => {
    expect(repoMapBudget(2048, 128_000)).toBe(2048);
    expect(repoMapBudget(2048, 32_768)).toBe(2048);
    expect(repoMapBudget(2048, 16_384)).toBe(1024);
    expect(repoMapBudget(2048, 4096)).toBe(256);
    expect(repoMapBudget(2048, 4000)).toBe(0);
    expect(repoMapBudget(2048, undefined)).toBe(2048);
    expect(repoMapBudget(0, 128_000)).toBe(0);
  });

  it("focuses on the editor, the session's files and both requests", () => {
    const focus = repoMapFocus({
      userPrompt: "now add tests",
      repoMap: { maxTokens: 1, editor: { activeFile: "/w/a.ts", openFiles: ["/w/b.ts"] } },
      session: { workingState: { goal: "fix parseConfig", filesChanged: [{ path: "src/c.ts", summary: "" }], filesRead: ["src/d.ts"] } } as any
    });
    expect(focus.text).toBe("now add tests\nfix parseConfig");
    expect(focus.files).toEqual([
      { path: "/w/a.ts", weight: 3 },
      { path: "/w/b.ts", weight: 1 },
      { path: "src/c.ts", weight: 2 },
      { path: "src/d.ts", weight: 1 }
    ]);
  });

  it("says when the map is partial, and why", () => {
    expect(repoMapSection({ text: "a.ts", partial: true, filesIndexed: 10, sourceFiles: 40 }).text).toContain("Only 10 of 40 source files");
    expect(repoMapSection({ text: "a.ts", partial: true, filesIndexed: 40, sourceFiles: 40 }).text).toContain("more source files than the map covers");
    expect(repoMapSection({ text: "a.ts", partial: false, filesIndexed: 40, sourceFiles: 40 })).toMatchObject({ id: "repo-map", evictable: true });
  });
});
