import { describe, it, expect } from "vitest";
import { AgentOrchestrator } from "../src/orchestrator.js";
import { ModelProvider, ModelRequest, ModelResponse, ModelMessage } from "@comu/model-core";
import { ToolExecutor, ToolRegistry } from "@comu/tool-core";
import { ComuDiffEngine } from "@comu/diff-engine";

/**
 * A long read-only investigation on a small window: four large reads, then an answer. Before
 * compaction, every read stayed in the conversation for the rest of the task, so the fourth request
 * carried all four files and exceeded the window.
 */
class SmallWindowModel implements ModelProvider {
  id = "small";
  name = "Small";
  requests: ModelMessage[][] = [];
  constructor(private window: number) {}
  getCapabilities() {
    return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: this.window };
  }
  async generate(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push(JSON.parse(JSON.stringify(req.messages ?? [])));
    const n = this.requests.length;
    if (n <= 4) return { text: "", toolCalls: [{ id: `r${n}`, name: "read_file", arguments: { path: `src/part${n}.ts` } }] };
    return { text: "The four parts form a pipeline." };
  }
}

async function run(window: number) {
  const model = new SmallWindowModel(window);
  const registry = new ToolRegistry();
  registry.register({
    name: "read_file",
    description: "read",
    capabilities: ["read"],
    inputSchema: {},
    execute: async (args: any) => ({ content: `// ${args.path}\n${"const x = 1;\n".repeat(1000)}`, hash: "h" })
  });
  const events: any[] = [];
  const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
  const result = await orchestrator.run({
    taskId: "cc",
    workspaceRoot: "/work/repo",
    mode: "ASK",
    autonomy: "readonly",
    systemPrompt: "",
    userPrompt: "How do the four parts in src fit together?",
    limits: { maxSteps: 10, maxToolCalls: 10, maxExecutionTimeMs: 10_000 },
    onEvent: e => events.push(e)
  });
  return { model, events, result };
}

describe("context compaction in the agent loop", () => {
  it("elides the oldest reads once the conversation outgrows the window, and records it", async () => {
    // Sized so the four reads overflow and only the oldest may be shortened (the newest six messages
    // never are): the window less the system prompt and the tools' definitions.
    const { model, events, result } = await run(22_000);
    expect(result.status).toBe("completed");

    const last = model.requests[model.requests.length - 1];
    const toolResults = last.filter(m => m.role === "tool").map(m => String(m.content));
    expect(toolResults[0]).toMatch(/^\[COMU: elided the result of read_file "src\/part1\.ts"/);
    // The most recent read is intact: compaction works from the oldest.
    expect(toolResults[toolResults.length - 1]).toContain("// src/part4.ts");
    // The request itself is never shortened.
    expect(last[0]).toEqual({ role: "user", content: "How do the four parts in src fit together?" });

    const compacted = events.filter(e => e.type === "context.compacted");
    expect(compacted.length).toBeGreaterThan(0);
    expect(compacted[0].tokensAfter).toBeLessThan(compacted[0].tokensBefore);
    expect(compacted[0].tokensAfter).toBeLessThanOrEqual(compacted[0].budgetTokens);
  });

  it("does nothing on a window the task fits in", async () => {
    const { model, events } = await run(1_000_000);
    const last = model.requests[model.requests.length - 1];
    expect(last.filter(m => m.role === "tool").every(m => !String(m.content).startsWith("[COMU: elided"))).toBe(true);
    expect(events.some(e => e.type === "context.compacted")).toBe(false);
  });
});
