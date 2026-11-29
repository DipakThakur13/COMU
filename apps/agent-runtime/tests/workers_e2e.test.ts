import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { Server } from "http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { createRuntimeApp } from "../src/server";
import { collectTaskEvents } from "./helpers/sse";

/**
 * Workers through the real runtime and its real tools: two research workers at once, then an
 * implementation worker whose proposal the lead agent applies. The model is scripted by role; the
 * lead agent's second turn applies whatever proposal its first turn received.
 */
class LeadAndWorkers implements ModelProvider {
  id = "lw";
  name = "Lead and workers";
  inFlight = 0;
  maxInFlight = 0;
  lead: ModelRequest[] = [];
  getCapabilities() {
    return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 128000 };
  }
  async generate(req: ModelRequest): Promise<ModelResponse> {
    const system = req.systemPrompt ?? "";
    if (system.includes("worker supervised by COMU")) {
      this.inFlight++;
      this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
      try {
        await new Promise(r => setTimeout(r, 50));
        const toolResults = (req.messages ?? []).filter(m => m.role === "tool").length;
        if (system.startsWith("You are an IMPLEMENTATION worker") && toolResults === 0) {
          return { text: "", toolCalls: [{ id: "w1", name: "edit_file", arguments: { path: "src/greet.ts", edits: [{ oldText: "Hello", newText: "Hello there" }] } }] };
        }
        return { text: system.startsWith("You are an IMPLEMENTATION") ? "Changed the greeting in src/greet.ts." : `Read it: ${String(req.messages?.[0]?.content)}` };
      } finally {
        this.inFlight--;
      }
    }
    this.lead.push(JSON.parse(JSON.stringify(req)));
    const turn = this.lead.length;
    if (turn === 1) {
      return {
        text: "Splitting the work.",
        toolCalls: [
          { id: "r1", name: "delegate_subtask", arguments: { type: "RESEARCH", goal: "Where is the greeting defined?" } },
          { id: "r2", name: "delegate_subtask", arguments: { type: "RESEARCH", goal: "Who calls greet?" } },
          { id: "i1", name: "delegate_subtask", arguments: { type: "IMPLEMENTATION", goal: "Make the greeting say Hello there", paths: ["src/greet.ts"] } }
        ]
      };
    }
    if (turn === 2) {
      const results = (req.messages ?? []).filter(m => m.role === "tool").map(m => JSON.parse(String(m.content)));
      const proposal = results.find(r => r.proposal);
      return { text: "Applying the worker's change.", toolCalls: [{ id: "a1", name: "apply_worker_changes", arguments: { worker: proposal?.subagentId ?? "none" } }] };
    }
    return { text: "The greeting now says Hello there." };
  }
}

describe("workers through the runtime", () => {
  let server: Server;
  let baseUrl: string;
  let root: string;
  let sessionDir: string;
  const model = new LeadAndWorkers();

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-rt-workers-")));
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "src/greet.ts"), "export function greet() { return 'Hello'; }\n");
    fs.writeFileSync(path.join(root, "src/main.ts"), "import { greet } from './greet';\nconsole.log(greet());\n");
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  beforeAll(async () => {
    sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-rt-workers-sessions-"));
    const app = createRuntimeApp({ providerFactory: () => model, sessionStoreDir: sessionDir });
    await new Promise<void>(resolve => {
      server = app.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
        resolve();
      });
    });
    await fetch(`${baseUrl}/v1/config`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ config: { "lw-model": { apiKey: "test-only" } } }) });
  });
  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(sessionDir, { recursive: true, force: true });
  });

  it("runs workers in parallel, and applies an implementation worker's proposal as an ordinary, undoable change", async () => {
    const res = await fetch(`${baseUrl}/v1/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelId: "lw-model", mode: "AGENT", autonomy: "auto", prompt: "Make the greeting friendlier.", workspace: { rootPath: root } })
    });
    expect(res.status).toBe(201);
    const events = await collectTaskEvents(baseUrl, ((await res.json()) as any).taskId, {}, 30000);

    // All three workers ran at once, each started and ended exactly once.
    expect(model.maxInFlight).toBe(3);
    const started = events.filter(e => e.type === "subagent.started") as any[];
    const ended = events.filter(e => e.type === "subagent.completed") as any[];
    expect(started.map(e => e.subagentType).sort()).toEqual(["IMPLEMENTATION", "RESEARCH", "RESEARCH"]);
    expect(ended.map(e => e.subagentId).sort()).toEqual(started.map(e => e.subagentId).sort());
    const implementation = ended.find(e => e.subagentType === "IMPLEMENTATION");
    expect(implementation.result.proposal.files).toEqual([expect.objectContaining({ path: "src/greet.ts", operation: "MODIFY", additions: 1, deletions: 1 })]);

    // Applied by the lead agent, through its own write path.
    expect(fs.readFileSync(path.join(root, "src/greet.ts"), "utf8")).toBe("export function greet() { return 'Hello there'; }\n");
    expect(events.find(e => e.type === "change.created")).toMatchObject({ path: "src/greet.ts" });
    const applied = (model.lead[2].messages ?? []).filter(m => m.role === "tool").map(m => String(m.content));
    expect(applied.some(t => t.includes("applied 1 of 1 file to the workspace"))).toBe(true);

    // Every worker ended before the task did.
    const terminal = events.findIndex(e => e.type === "task.completed" || e.type === "task.failed");
    expect(events.findLastIndex(e => e.type.startsWith("subagent."))).toBeLessThan(terminal);

    // And it is part of the turn: undo would put it back.
    const plan = await fetch(`${baseUrl}/v1/session/undo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspace: { rootPath: root }, dryRun: true })
    });
    const body = (await plan.json()) as any;
    expect(JSON.stringify(body)).toContain("src/greet.ts");
  }, 40000);
});
