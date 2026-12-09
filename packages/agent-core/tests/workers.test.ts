import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AgentOrchestrator } from "../src/orchestrator.js";
import { SubagentManager } from "../src/subagent_manager.js";
import { createScratchCopy } from "../src/scratch_copy.js";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { ToolExecutor, ToolRegistry, ToolContext } from "@comu/tool-core";
import { ComuDiffEngine } from "@comu/diff-engine";

/**
 * Workers, end to end through the orchestrator: the lead agent and its workers share one model, so
 * requests are routed by who is asking. Worker requests carry a worker system prompt; the goal is
 * the first message.
 */
type WorkerScript = (goal: string, turn: number, req: ModelRequest) => ModelResponse | Promise<ModelResponse>;

class RoleModel implements ModelProvider {
  id = "role";
  name = "Role";
  inFlight = 0;
  maxInFlight = 0;
  leadRequests: ModelRequest[] = [];
  private turns = new Map<string, number>();
  constructor(
    private lead: ModelResponse[],
    private worker: WorkerScript
  ) {}
  getCapabilities() {
    return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 128000 };
  }
  async generate(req: ModelRequest): Promise<ModelResponse> {
    if ((req.systemPrompt ?? "").includes("worker supervised by COMU")) {
      const goal = String(req.messages?.[0]?.content ?? "");
      const turn = (this.turns.get(goal) ?? 0) + 1;
      this.turns.set(goal, turn);
      this.inFlight++;
      this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
      try {
        return await this.worker(goal, turn, req);
      } finally {
        this.inFlight--;
      }
    }
    this.leadRequests.push(JSON.parse(JSON.stringify(req)));
    return this.lead.shift() ?? { text: "Done." };
  }
}

/** Just enough file tools, confined to the context's root as the real ones are. */
function fileTools(): ToolRegistry {
  const registry = new ToolRegistry();
  const inside = (ctx: ToolContext, p: string) => {
    const full = path.resolve(ctx.workspace.rootPath, p);
    if (path.relative(ctx.workspace.rootPath, full).startsWith("..")) throw new Error("outside workspace");
    return full;
  };
  registry.register({
    name: "read_file",
    description: "read",
    capabilities: ["read"],
    inputSchema: {},
    execute: async (args: any, ctx: ToolContext) => {
      const content = fs.readFileSync(inside(ctx, args.path), "utf8");
      return { content, hash: String(content.length) };
    }
  });
  for (const name of ["write_file", "create_file"]) {
    registry.register({
      name,
      description: name,
      capabilities: ["write"],
      inputSchema: {},
      execute: async (args: any, ctx: ToolContext) => {
        const full = inside(ctx, args.path);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, args.content);
        return { success: true, path: args.path };
      }
    });
  }
  return registry;
}

let root: string;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-workers-")));
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src/a.ts"), "export const a = 1;\n");
  fs.writeFileSync(path.join(root, "src/b.ts"), Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n") + "\n");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

async function run(model: RoleModel, options: { mode?: "ASK" | "AGENT"; autonomy?: "auto" | "readonly"; manager?: SubagentManager; prompt?: string } = {}) {
  const registry = fileTools();
  const events: any[] = [];
  const checkpoints: string[] = [];
  const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine(), {
    subagentManager: options.manager ?? new SubagentManager({ scratchParent: os.tmpdir() })
  });
  const result = await orchestrator.run({
    taskId: "lead",
    workspaceRoot: root,
    mode: options.mode ?? "AGENT",
    autonomy: options.autonomy ?? "auto",
    systemPrompt: "",
    userPrompt: options.prompt ?? "Do the work.",
    checkpoint: entry => checkpoints.push(entry.path),
    limits: { maxSteps: 10, maxToolCalls: 30, maxExecutionTimeMs: 30_000 },
    onEvent: e => events.push(e)
  });
  return { result, events, checkpoints };
}

const delegate = (id: string, type: string, goal: string, paths?: string[]) => ({ id, name: "delegate_subtask", arguments: { type, goal, ...(paths ? { paths } : {}) } });
const toolMessages = (model: RoleModel, n: number) => (model.leadRequests[n].messages ?? []).filter((m: any) => m.role === "tool").map((m: any) => String(m.content));

describe("parallel workers", () => {
  it("runs the workers one response asks for at the same time, and answers each in order", async () => {
    let release!: () => void;
    const bothStarted = new Promise<void>(r => (release = r));
    const model = new RoleModel(
      [{ text: "", toolCalls: [delegate("d1", "RESEARCH", "find the config loader"), delegate("d2", "RESEARCH", "find the logger")] }, { text: "Both found." }],
      async goal => {
        if (model.inFlight >= 2) release();
        // Waits for the other worker: it only returns quickly if both are running at once.
        await Promise.race([bothStarted, new Promise(r => setTimeout(r, 2000))]);
        return { text: `Found it for: ${goal}` };
      }
    );
    const { result, events } = await run(model, { mode: "ASK", autonomy: "readonly" });
    expect(result.status).toBe("completed");
    expect(model.maxInFlight).toBe(2);
    const answers = toolMessages(model, 1).map(t => JSON.parse(t));
    expect(answers.map(a => a.summary)).toEqual(["Found it for: find the config loader", "Found it for: find the logger"]);

    // One start and one end per worker, from the manager only: no ghost rows.
    const started = events.filter(e => e.type === "subagent.started");
    const ended = events.filter(e => ["subagent.completed", "subagent.failed", "subagent.cancelled"].includes(e.type));
    expect(started).toHaveLength(2);
    expect(ended.map(e => e.subagentId).sort()).toEqual(started.map(e => e.subagentId).sort());
  }, 20000);

  it("holds the rest back beyond the concurrency limit", async () => {
    const model = new RoleModel(
      [{ text: "", toolCalls: [delegate("d1", "RESEARCH", "one"), delegate("d2", "RESEARCH", "two"), delegate("d3", "RESEARCH", "three")] }, { text: "ok" }],
      async () => {
        await new Promise(r => setTimeout(r, 30));
        return { text: "found" };
      }
    );
    await run(model, { mode: "ASK", autonomy: "readonly", manager: new SubagentManager({ maxConcurrentPerTask: 2 }) });
    expect(model.maxInFlight).toBe(2);
  }, 20000);

  it("asks a worker that has spent its budget to report, without tools, and still ends it once", async () => {
    const model = new RoleModel([{ text: "", toolCalls: [delegate("d1", "RESEARCH", "dig")] }, { text: "ok" }], (_goal, turn, req) =>
      (req.tools ?? []).length === 0 ? { text: `Report after ${turn - 1} steps.` } : { text: "", toolCalls: [{ id: `r${turn}`, name: "read_file", arguments: { path: "src/a.ts" } }] }
    );
    const manager = new SubagentManager({ budgets: { RESEARCH: { maxSteps: 3 } } });
    const { events } = await run(model, { mode: "ASK", autonomy: "readonly", manager });
    const ended = events.filter(e => e.type === "subagent.completed");
    expect(ended).toHaveLength(1);
    expect(ended[0].result.summary).toBe("Report after 2 steps.");
  }, 20000);

  it("offers workers only when the request asks for parallel work", async () => {
    const model = new RoleModel([{ text: "Nothing to do." }], () => ({ text: "" }));
    await run(model, { mode: "ASK", autonomy: "readonly", prompt: "Explain the login flow." });
    const offered = (model.leadRequests[0].tools ?? []).map(t => t.name);
    // Two definitions on every request a small model rarely uses well: offered when asked for.
    expect(offered).not.toContain("delegate_subtask");
  });

  it("offers implementation workers only where files may change", async () => {
    const model = new RoleModel([{ text: "Nothing to do." }], () => ({ text: "" }));
    await run(model, { mode: "ASK", autonomy: "readonly", prompt: "Use workers in parallel to map the modules." });
    const offered = (model.leadRequests[0].tools ?? []).map(t => t.name);
    expect(offered).toContain("delegate_subtask");
    expect(offered).not.toContain("apply_worker_changes");
    const schema = (model.leadRequests[0].tools ?? []).find(t => t.name === "delegate_subtask")!.inputSchema as any;
    expect(schema.properties.type.enum).toEqual(["RESEARCH"]);
  });
});

describe("implementation workers", () => {
  const implement = (goalFiles: Record<string, string>) =>
    ((goal: string, turn: number) => {
      if (turn === 1) {
        const [file, content] = Object.entries(goalFiles).find(([f]) => goal.includes(f))!;
        return { text: "", toolCalls: [{ id: `w-${file}`, name: "write_file", arguments: { path: file, content } }] };
      }
      return { text: "Made the change." };
    }) as WorkerScript;

  it("changes only a private copy, proposes the change, and applies it through the lead agent's own write path", async () => {
    const model = new RoleModel(
      [
        { text: "", toolCalls: [delegate("d1", "IMPLEMENTATION", "update src/a.ts to export 2", ["src/a.ts"])] },
        { text: "Applying.", toolCalls: [] },
        { text: "Done." }
      ],
      implement({ "src/a.ts": "export const a = 2;\n" })
    );
    // The lead agent reads the proposal and applies it: the second response is built from the first.
    const lead = model as any;
    const original = lead.generate.bind(model);
    lead.generate = async (req: ModelRequest) => {
      const response = await original(req);
      if (!(req.systemPrompt ?? "").includes("worker supervised") && model.leadRequests.length === 2) {
        const proposal = JSON.parse(toolMessages(model, 1)[0]);
        expect(proposal.proposal.applied).toBe(false);
        expect(proposal.proposal.files[0]).toMatchObject({ path: "src/a.ts", operation: "MODIFY", additions: 1, deletions: 1 });
        // Not in the workspace yet.
        expect(fs.readFileSync(path.join(root, "src/a.ts"), "utf8")).toBe("export const a = 1;\n");
        return { text: "Applying.", toolCalls: [{ id: "ap1", name: "apply_worker_changes", arguments: { worker: proposal.subagentId } }] };
      }
      return response;
    };
    // The task itself fails at the completion gate here (the fixture has no checks to run); what is
    // under test is how the change got into the workspace.
    const { events, checkpoints } = await run(model);
    expect(fs.readFileSync(path.join(root, "src/a.ts"), "utf8")).toBe("export const a = 2;\n");
    // Applied as an ordinary change: checkpointed (so undoable) and recorded.
    expect(checkpoints).toContain("src/a.ts");
    expect(events.find(e => e.type === "change.created")).toMatchObject({ path: "src/a.ts", operation: "MODIFY" });
    const answer = toolMessages(model, 2).find(t => t.startsWith("Worker "))!;
    expect(answer).toContain("applied 1 of 1 file to the workspace");
    // The private copy is gone.
    expect(fs.readdirSync(os.tmpdir()).filter(d => d.startsWith("comu-worker-")).some(d => fs.existsSync(path.join(os.tmpdir(), d, "src/a.ts")) && fs.readFileSync(path.join(os.tmpdir(), d, "src/a.ts"), "utf8") === "export const a = 2;\n")).toBe(false);
  }, 20000);

  it("keeps a worker to the paths it was given", async () => {
    const model = new RoleModel([{ text: "", toolCalls: [delegate("d1", "IMPLEMENTATION", "change src/b.ts", ["src/a.ts"])] }, { text: "ok" }], (goal, turn) =>
      turn === 1 ? { text: "", toolCalls: [{ id: "w", name: "write_file", arguments: { path: "src/b.ts", content: "x\n" } }] } : { text: "Could not." }
    );
    const { events } = await run(model);
    const done = events.find(e => e.type === "subagent.completed");
    expect(done.result.proposal).toBeUndefined();
    expect(events.find(e => e.type === "subagent.started").scope).toEqual(["src/a.ts"]);
  }, 20000);

  it("carries a worker's change onto a file changed since, and refuses an overlapping one", async () => {
    const manager = new SubagentManager();
    const registry = fileTools();
    const result = await manager.executeSubagent({
      parentTaskId: "t",
      type: "IMPLEMENTATION",
      depth: 1,
      goal: "src/b.ts",
      model: new RoleModel([], (goal, turn) =>
        turn === 1
          ? { text: "", toolCalls: [{ id: "w", name: "write_file", arguments: { path: "src/b.ts", content: fs.readFileSync(path.join(root, "src/b.ts"), "utf8").replace("line 2\n", "LINE TWO\n") } }] }
          : { text: "Changed line 2." }
      ),
      registry,
      executor: new ToolExecutor(registry),
      toolContext: { taskId: "t", workspace: { rootPath: root } },
      onEvent: () => {}
    });
    expect(result.proposal?.files.map(f => f.path)).toEqual(["src/b.ts"]);
    const { planApplication } = await import("../src/workers.js");

    // Someone changed line 11 meanwhile: the worker's line 2 still applies.
    fs.writeFileSync(path.join(root, "src/b.ts"), fs.readFileSync(path.join(root, "src/b.ts"), "utf8").replace("line 11\n", "line eleven\n"));
    const merged = await planApplication(manager.proposalFor("t", result.subagentId), { worker: result.subagentId }, root, "c");
    expect(merged.calls).toHaveLength(1);
    expect(merged.calls[0].arguments.content).toContain("LINE TWO\n");
    expect(merged.calls[0].arguments.content).toContain("line eleven\n");
    expect(merged.notes[0]).toContain("carried onto it");

    // Someone changed line 2 itself: a conflict, and nothing to write.
    fs.writeFileSync(path.join(root, "src/b.ts"), fs.readFileSync(path.join(root, "src/b.ts"), "utf8").replace("line 2\n", "line two!\n"));
    const conflict = await planApplication(manager.proposalFor("t", result.subagentId), { worker: result.subagentId }, root, "c");
    expect(conflict.calls).toHaveLength(0);
    expect(conflict.notes[0]).toMatch(/CONFLICT/);

    // Another task cannot apply it, and a forgotten task's proposals are gone.
    expect(manager.proposalFor("other", result.subagentId)).toBeUndefined();
    manager.forgetTask("t");
    expect(manager.proposalFor("t", result.subagentId)).toBeUndefined();
  }, 20000);
});

describe("the private copy", () => {
  it("copies the working tree as it is, honouring .gitignore, without links or dependency folders", async () => {
    fs.writeFileSync(path.join(root, ".gitignore"), "secret.env\n");
    fs.writeFileSync(path.join(root, "secret.env"), "KEY=1\n");
    fs.mkdirSync(path.join(root, "node_modules/x"), { recursive: true });
    fs.writeFileSync(path.join(root, "node_modules/x/index.js"), "1");
    fs.mkdirSync(path.join(root, ".git"));
    fs.writeFileSync(path.join(root, ".git/HEAD"), "ref");
    fs.symlinkSync("/etc", path.join(root, "etc-link"));
    const copy = await createScratchCopy(root);
    try {
      const listed: string[] = [];
      const walk = (dir: string, rel = "") => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const r = rel ? `${rel}/${e.name}` : e.name;
          if (e.isDirectory()) walk(path.join(dir, e.name), r);
          else listed.push(r);
        }
      };
      walk(copy.root);
      expect(listed.sort()).toEqual([".gitignore", "src/a.ts", "src/b.ts"]);
      expect((fs.statSync(copy.root).mode & 0o777).toString(8)).toBe("700");
    } finally {
      await copy.remove();
    }
    expect(fs.existsSync(copy.root)).toBe(false);
  });
});
