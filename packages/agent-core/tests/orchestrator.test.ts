import { describe, it, expect, vi } from "vitest";
import { AgentOrchestrator, OrchestratorContext } from "../src/orchestrator.js";
import { InteractionManager } from "../src/interaction_manager.js";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { ToolExecutor, ToolRegistry } from "@comu/tool-core";
import { ComuDiffEngine } from "@comu/diff-engine";
import { PLAN_DONE_NOTE, PLAN_REPORT_NOTE, TRUNCATED_NOTE, MAX_TRUNCATED_IN_A_ROW, EMPTY_ANSWER_NOTE, ANNOUNCED_NOTE, LAST_REQUEST_NOTE } from "../src/loop_support.js";

class MockModel implements ModelProvider {
  id = "mock";
  name = "Mock";

  public responses: ModelResponse[] = [];

  getCapabilities() {
    return {
      toolCalling: true,
      streaming: false,
      reasoning: false,
      vision: false,
      structuredOutput: true,
      maxContextTokens: 100
    };
  }

  async generate(req: ModelRequest): Promise<ModelResponse> {
    const res = this.responses.shift();
    if (!res) {
      return { text: "Default completion" };
    }
    return res;
  }
}

describe("Agent Orchestrator M6", () => {
  it("completes a documentation change without checks, and says it was not verified", async () => {
    // The skip used to come from the word "documentation" in the prompt. It now comes from the
    // change itself: a README edit has nothing a typecheck or a test run can judge. And a completion
    // with nothing checked says so, rather than passing for verified.
    const model = new MockModel();
    model.responses = [
      { text: "", toolCalls: [{ id: "d1", name: "write_file", arguments: { path: "README.md", content: "# Updated" } }] },
      { text: "Updated README.md content" }
    ];

    const registry = new ToolRegistry();
    registry.register({ name: "write_file", description: "write", capabilities: ["write"], inputSchema: {}, execute: async () => ({ status: "ok" }) });
    registry.register({ name: "read_file", description: "read", capabilities: ["read"], inputSchema: {}, execute: async () => ({ content: "# Updated", hash: "h" }) });
    const executor = new ToolExecutor(registry);
    const diffEngine = new ComuDiffEngine();

    const orchestrator = new AgentOrchestrator(model, registry, executor, diffEngine);

    const events: any[] = [];
    const ctx: OrchestratorContext = {
      taskId: "t1",
      workspaceRoot: "/fake",
      autonomy: "auto", // unsupervised harness run: no interaction channel is wired
      systemPrompt: "sys",
      userPrompt: "Update the README.md documentation",
      limits: { maxSteps: 5, maxToolCalls: 5, maxExecutionTimeMs: 5000 },
      onEvent: e => events.push(e)
    };

    const res = await orchestrator.run(ctx);

    expect(res.status).toBe("completed");
    expect(res.finalText).toBe("Updated README.md content");
    // The plan is the model's own: a model that keeps none leaves none, and no template is invented.
    expect(res.plan).toBeUndefined();
    expect(events.find(e => e.type === "plan.created")).toBeUndefined();
    expect(res.verificationResult?.status).toBe("NOT_VERIFIED");
    expect(events.find(e => e.type === "task.completed")?.verification).toBe("NOT_VERIFIED");
  });

  it("should pass completion gate when required validation checks pass", async () => {
    const model = new MockModel();
    model.responses = [
      { text: "", toolCalls: [{ id: "c1", name: "write_file", arguments: { path: "src/calc.ts", content: "export const x = 1;" } }] },
      { text: "Implementation complete" }
    ];

    // The suite fails until the implementation is written, so passing afterwards is evidence of it.
    // (A suite that passed before the change too would be NOT_VERIFIED; see the next test.)
    let implemented = false;
    const registry = new ToolRegistry();
    registry.register({
      name: "write_file",
      description: "write",
      capabilities: ["write"],
      inputSchema: {},
      execute: async () => {
        implemented = true;
        return { status: "ok" };
      }
    });
    registry.register({
      name: "read_file",
      description: "read",
      capabilities: ["read"],
      inputSchema: {},
      execute: async () => ({ content: "export const x = 1;", hash: "hash-1" })
    });
    registry.register({
      name: "run_typecheck",
      description: "typecheck",
      capabilities: ["execute"],
      inputSchema: {},
      execute: async () => ({ status: "PASS", exitCode: 0, stdout: "Typecheck passed" })
    });
    registry.register({
      name: "run_tests",
      description: "tests",
      capabilities: ["execute"],
      inputSchema: {},
      execute: async () =>
        implemented
          ? { status: "PASS", exitCode: 0, stdout: "1 test passed" }
          : { status: "FAIL", exitCode: 1, stderr: "calc is not defined" }
    });

    const executor = new ToolExecutor(registry);
    const diffEngine = new ComuDiffEngine();
    const orchestrator = new AgentOrchestrator(model, registry, executor, diffEngine);

    const events: any[] = [];
    const ctx: OrchestratorContext = {
      taskId: "t2",
      workspaceRoot: "/fake",
      autonomy: "auto", // unsupervised harness run: no interaction channel is wired
      systemPrompt: "sys",
      userPrompt: "Implement calculator in src/calc.ts",
      limits: { maxSteps: 5, maxToolCalls: 5, maxExecutionTimeMs: 5000 },
      onEvent: e => events.push(e)
    };

    const res = await orchestrator.run(ctx);

    expect(res.status).toBe("completed");
    expect(res.verificationResult?.status).toBe("PASSED");
    expect(res.workspaceIntegrity?.status).toBe("VERIFIED");
    expect(events.find(e => e.type === "verification.completed")).toBeDefined();
    expect(events.find(e => e.type === "task.completed")?.verification).toBe("PASSED");
  });

  it("completes a change whose required checks already passed before it, but not as verified", async () => {
    // t2-py-validator: the task said the existing suite passes today, the agent added no test, the
    // suite passed again, and COMU reported PASSED while a required behaviour was missing.
    const model = new MockModel();
    model.responses = [
      { text: "", toolCalls: [{ id: "c1", name: "write_file", arguments: { path: "orders/validation.py", content: "def validate_order(p): return []" } }] },
      { text: "Added validate_order." }
    ];
    const registry = new ToolRegistry();
    registry.register({ name: "write_file", description: "write", capabilities: ["write"], inputSchema: {}, execute: async () => ({ status: "ok" }) });
    registry.register({ name: "read_file", description: "read", capabilities: ["read"], inputSchema: {}, execute: async () => ({ content: "", hash: "h" }) });
    registry.register({ name: "run_tests", description: "tests", capabilities: ["execute"], inputSchema: {}, execute: async () => ({ status: "PASS", exitCode: 0, stdout: "9 passed" }) });
    registry.register({ name: "run_typecheck", description: "typecheck", capabilities: ["execute"], inputSchema: {}, execute: async () => ({ status: "PASS", exitCode: 0 }) });
    const executor = new ToolExecutor(registry);
    const orchestrator = new AgentOrchestrator(model, registry, executor, new ComuDiffEngine());

    const events: any[] = [];
    const memories: any[] = [];
    const res = await orchestrator.run({
      taskId: "t2b",
      workspaceRoot: "/fake",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: "Add a validate_order function to orders/validation.py. The existing tests pass today.",
      limits: { maxSteps: 5, maxToolCalls: 5, maxExecutionTimeMs: 5000 },
      onEvent: e => (e.type === "memory.recorded" ? memories.push(e) : events.push(e))
    });

    expect(res.status).toBe("completed");
    expect(res.verificationResult?.status).toBe("NOT_VERIFIED");
    expect(res.verificationResult?.notVerifiedReason).toMatch(/passed before/);
    expect(events.find(e => e.type === "task.completed")?.verification).toBe("NOT_VERIFIED");
    // Nothing unverified is remembered as a verified lesson.
    expect(memories.some(m => m.entry?.trustLevel === "TASK_VERIFIED")).toBe(false);
  });

  it("verifies nothing for a read-only task, and never runs a check against a workspace it did not touch", async () => {
    // The T7 onboarding shape: ASK and readonly. Every check it ran used to fail on an untouched repo.
    const model = new MockModel();
    model.responses = [{ text: "The request enters at src/main.ts and is dispatched by a registry." }];
    const ran: string[] = [];
    const registry = new ToolRegistry();
    for (const name of ["run_tests", "run_typecheck", "run_build", "run_linter"]) {
      registry.register({ name, description: name, capabilities: ["execute"], inputSchema: {}, execute: async () => {
        ran.push(name);
        return { status: "FAIL", exitCode: 1, stderr: "TS5097" };
      } });
    }
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    const events: any[] = [];
    const res = await orchestrator.run({
      taskId: "t7",
      workspaceRoot: "/fake",
      mode: "ASK",
      autonomy: "readonly",
      systemPrompt: "sys",
      userPrompt: "You have just been handed this repository. Explain how a request flows through it. Do not modify any file.",
      limits: { maxSteps: 5, maxToolCalls: 5, maxExecutionTimeMs: 5000 },
      onEvent: e => events.push(e)
    });

    expect(ran).toEqual([]);
    expect(res.status).toBe("completed");
    expect(res.verificationResult?.status).toBe("NOT_VERIFIED");
    expect(events.find(e => e.type === "task.completed")?.verification).toBe("NOT_VERIFIED");
  });

  it("completes, not verified, when the required checks cannot run, and says why", async () => {
    const model = new MockModel();
    model.responses = [{ text: "Done without test runner" }];

    const registry = new ToolRegistry();
    // No run_tests registered!
    const executor = new ToolExecutor(registry);
    const orchestrator = new AgentOrchestrator(model, registry, executor, new ComuDiffEngine());

    const ctx: OrchestratorContext = {
      taskId: "t3",
      workspaceRoot: "/fake",
      autonomy: "auto", // unsupervised harness run: no interaction channel is wired
      systemPrompt: "sys",
      userPrompt: "Fix the failing tests",
      limits: { maxSteps: 5, maxToolCalls: 5, maxExecutionTimeMs: 5000 },
      onEvent: e => events.push(e)
    };
    const events: any[] = [];

    const res = await orchestrator.run(ctx);
    // Work nothing could check is reported as unchecked, never as a failure the person must chase.
    expect(res.status).toBe("completed");
    expect(res.verificationResult?.status).toBe("NOT_VERIFIED");
    expect(res.verificationResult?.notVerifiedReason).toMatch(/could not run/i);
    expect(events.find(e => e.type === "task.completed")?.verification).toBe("NOT_VERIFIED");
    expect(events.find(e => e.type === "task.failed")).toBeUndefined();
  });

  it("shows the model's own plan, from update_plan, as the task's plan", async () => {
    const model = new MockModel();
    model.responses = [
      { text: "", toolCalls: [{ id: "p1", name: "update_plan", arguments: { steps: [{ step: "Find the handler", status: "in_progress" }, { step: "Add the limiter", status: "pending" }] } }] },
      { text: "", toolCalls: [{ id: "p2", name: "update_plan", arguments: { steps: [{ step: "Find the handler", status: "completed" }, { step: "Add the limiter", status: "completed" }] } }] },
      { text: "Done." }
    ];
    const registry = new ToolRegistry();
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    const events: any[] = [];
    const res = await orchestrator.run({
      taskId: "t-plan",
      workspaceRoot: "/fake",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: "Explain the login flow",
      mode: "ASK",
      limits: { maxSteps: 5, maxToolCalls: 5, maxExecutionTimeMs: 5000 },
      onEvent: e => events.push(e)
    });
    expect(res.status).toBe("completed");
    expect(events.filter(e => e.type === "plan.created")).toHaveLength(1);
    expect(events.filter(e => e.type === "plan.updated")).toHaveLength(1);
    expect(res.plan?.steps.map(s => [s.title, s.status])).toEqual([["Find the handler", "COMPLETED"], ["Add the limiter", "COMPLETED"]]);
    expect(res.plan?.version).toBe(2);
    // The plan is not a tool: nothing about it appears as a tool call in the thread.
    expect(events.some(e => e.type === "tool.started" && e.tool === "update_plan")).toBe(false);
  });

  it("should support InteractionManager pausing and resuming", async () => {
    const interactionManager = new InteractionManager(1000);
    const events: any[] = [];

    const inputPromise = interactionManager.requestInput(
      "task-interact",
      "Choose Strategy",
      "Which approach should we use?",
      ["JWT", "Session"],
      1000,
      e => events.push(e)
    );

    const pending = interactionManager.getPendingInteraction("task-interact");
    expect(pending).toBeDefined();
    expect(pending?.title).toBe("Choose Strategy");
    expect(events.find(e => e.type === "interaction.requested")).toBeDefined();

    // User responds
    const resolved = interactionManager.resolveInteraction(
      "task-interact",
      pending!.interactionId,
      { type: "INPUT", value: "JWT" },
      e => events.push(e)
    );

    expect(resolved).toBe(true);
    const choice = await inputPromise;
    expect(choice).toBe("JWT");
    expect(events.find(e => e.type === "interaction.responded")).toBeDefined();
  });

  it("should complete an informational query with clean finalText and 1-step plan", async () => {
    const model = new MockModel();
    model.responses = [{ text: "<think>Thinking about C++</think>Here is C++ sample code:\n```cpp\nint main() { return 0; }\n```" }];

    const registry = new ToolRegistry();
    const executor = new ToolExecutor(registry);
    const diffEngine = new ComuDiffEngine();

    const orchestrator = new AgentOrchestrator(model, registry, executor, diffEngine);

    const events: any[] = [];
    const ctx: OrchestratorContext = {
      taskId: "t-cpp",
      workspaceRoot: "/fake",
      autonomy: "auto", // unsupervised harness run: no interaction channel is wired
      systemPrompt: "sys",
      userPrompt: "give a sample code of C++",
      limits: { maxSteps: 5, maxToolCalls: 5, maxExecutionTimeMs: 5000 },
      onEvent: e => events.push(e)
    };

    const res = await orchestrator.run(ctx);
    expect(res.status).toBe("completed");
    expect(res.finalText).toBe("Here is C++ sample code:\n```cpp\nint main() { return 0; }\n```");

    const completedEvt = events.find(e => e.type === "task.completed");
    expect(completedEvt).toBeDefined();
    expect(completedEvt.finalText).toBe("Here is C++ sample code:\n```cpp\nint main() { return 0; }\n```");
  });

  it("a failed edit to a file already changed in the task goes back to the model; the task carries on", async () => {
    // B0 and the benchmark: the integrity check compared against the file as it was at the start of
    // the task, so any failed edit after a successful one looked like corruption and ended the task.
    let content = "v1";
    const registry = new ToolRegistry();
    registry.register({ name: "read_file", description: "r", capabilities: ["read"], inputSchema: {}, execute: async () => ({ content, hash: `h-${content}` }) });
    registry.register({ name: "write_file", description: "w", capabilities: ["write"], inputSchema: {}, execute: async (a: any) => { content = a.content; return { success: true }; } });
    registry.register({ name: "edit_file", description: "e", capabilities: ["write"], inputSchema: {}, execute: async () => { throw new Error("Edit failed: oldText not found in file"); } });
    const model = new MockModel();
    model.responses = [
      { text: "", toolCalls: [{ id: "w1", name: "write_file", arguments: { path: "a.ts", content: "v2" } }] },
      { text: "", toolCalls: [{ id: "e1", name: "edit_file", arguments: { path: "a.ts", oldText: "nope", newText: "x" } }] },
      { text: "", toolCalls: [{ id: "w2", name: "write_file", arguments: { path: "a.ts", content: "v3" } }] },
      { text: "Done." }
    ];
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    const events: any[] = [];
    const res = await orchestrator.run({
      taskId: "t-edit-fail",
      workspaceRoot: "/fake",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: "Change a.ts",
      mode: "AGENT",
      limits: { maxSteps: 8, maxToolCalls: 8, maxExecutionTimeMs: 5000 },
      onEvent: e => events.push(e)
    });
    expect(events.some(e => e.type === "task.failed")).toBe(false);
    expect(res.status).toBe("completed");
    expect(content).toBe("v3");
    const failedEdit = events.find(e => e.type === "tool.completed" && e.tool === "edit_file");
    expect(failedEdit.result.error).toMatch(/oldText not found/);
  });
});

describe("an answer cut off at the output limit", () => {
  const ask = async (responses: any[]) => {
    const model = new MockModel();
    const lastMessages: any[] = [];
    const generate = model.generate.bind(model);
    model.generate = async (req: any) => {
      lastMessages.push(req.messages?.at(-1));
      return generate(req);
    };
    model.responses = responses;
    const registry = new ToolRegistry();
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    const res = await orchestrator.run({
      taskId: "t-cut",
      workspaceRoot: "/fake",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: "Explain the module",
      mode: "ASK",
      limits: { maxSteps: 10, maxToolCalls: 10, maxExecutionTimeMs: 5000 },
      onEvent: () => {}
    });
    return { res, lastMessages };
  };
  const cut = { text: "", thinking: "still weighing the test against the code", truncated: true };

  it("is not taken as the model stopping: it is asked to act on what it had settled", async () => {
    // Round 12's js-lru: two minutes of reasoning cut off with no call was taken as done; the
    // checks ran and a repair round was spent on work not yet made.
    const { res, lastMessages } = await ask([cut, { text: "It reads the config." }]);
    expect(res.status).toBe("completed");
    expect(lastMessages[1]).toEqual({ role: "user", content: TRUNCATED_NOTE });
    expect(res.finalText).toBe("It reads the config.");
  });

  it("ends as usual after three in a row, and a cut-off report with words in it ends at once", async () => {
    const many = await ask([cut, cut, cut, cut, { text: "never asked for" }]);
    expect(many.lastMessages.filter(m => m?.content === TRUNCATED_NOTE)).toHaveLength(MAX_TRUNCATED_IN_A_ROW);
    expect(many.lastMessages).toHaveLength(MAX_TRUNCATED_IN_A_ROW + 1);
    // Nothing changed and no usable answer: a failure that says so, not a completion with no report.
    expect(many.res.status).toBe("failed");
    expect(many.res.error).toMatch(/^The model gave no answer that could be used: 4 answers in a row came back empty or cut off/);
    const report = await ask([{ text: "A long report that ran o", truncated: true }, { text: "never asked for" }]);
    expect(report.lastMessages).toHaveLength(1);
    expect(report.res.finalText).toBe("A long report that ran o");
  });

  it("an empty answer the provider did not mark as cut off is asked again too, three times at most", async () => {
    // Fresh run 1's js-semver: 16,384 tokens of reasoning came back with no words, no call and no
    // "length" finish reason, and the task ended with nothing changed.
    const empty = { text: "", thinking: "weighing the ranges" };
    const once = await ask([empty, { text: "It reads the config." }]);
    expect(once.lastMessages[1]).toEqual({ role: "user", content: EMPTY_ANSWER_NOTE });
    expect(once.res.finalText).toBe("It reads the config.");
    const many = await ask([empty, empty, empty, empty, { text: "never asked for" }]);
    expect(many.lastMessages.filter(m => m?.content === EMPTY_ANSWER_NOTE)).toHaveLength(MAX_TRUNCATED_IN_A_ROW);
  });

  it("says a call was most likely lost when an empty answer spent far more tokens than it shows", async () => {
    // The blind py-args: about 1,000 output tokens a time, a few lines of reasoning, no call.
    const lost = { text: "", thinking: "Let me add the tests.", usage: { promptTokens: 9000, completionTokens: 1066, totalTokens: 10066 } };
    const { res, lastMessages } = await ask([lost, { text: "It reads the config." }]);
    expect(lastMessages[1].content).toContain("Your last answer used 1066 output tokens, but none of it arrived");
    expect(lastMessages[1].content).toContain("write it in parts");
    expect(res.finalText).toBe("It reads the config.");
  });

  it("asks for the step an answer only announced, twice at most", async () => {
    // The blind py-args ended on "Now let me add comprehensive tests to `tests/test_split.py`:".
    const announce = { text: "Now let me add comprehensive tests to `tests/test_split.py`:" };
    const once = await ask([announce, { text: "It reads the config, and its tests pass." }]);
    expect(once.lastMessages[1]).toEqual({ role: "user", content: ANNOUNCED_NOTE });
    expect(once.res.finalText).toBe("It reads the config, and its tests pass.");
    const many = await ask([announce, announce, announce, { text: "never asked for" }]);
    expect(many.lastMessages.filter(m => m?.content === ANNOUNCED_NOTE)).toHaveLength(2);
    expect(many.res.finalText).toBe(announce.text);
  });
});

describe("a model that only rewrites its plan", () => {
  it("is told an unchanged plan is not progress, and loses update_plan after three plan-only answers", async () => {
    const plan = (status: string) => ({ text: "", toolCalls: [{ id: `p-${Math.random()}`, name: "update_plan", arguments: { steps: [{ step: "Make it fast", status }] } }] });
    const model = new MockModel();
    const seenTools: string[][] = [];
    const generate = model.generate.bind(model);
    model.generate = async (req: any) => {
      seenTools.push((req.tools ?? []).map((t: any) => t.name));
      return generate(req);
    };
    model.responses = [plan("in_progress"), plan("in_progress"), plan("completed"), plan("pending"), { text: "Done." }];
    const registry = new ToolRegistry();
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    const events: any[] = [];
    const res = await orchestrator.run({
      taskId: "t-plan-loop",
      workspaceRoot: "/fake",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: "Explain the module",
      mode: "ASK",
      limits: { maxSteps: 10, maxToolCalls: 10, maxExecutionTimeMs: 5000 },
      onEvent: e => events.push(e)
    });
    expect(res.status).toBe("completed");
    // The second answer repeated the first: no new version for it.
    expect(events.filter(e => e.type === "plan.created" || e.type === "plan.updated").map(e => e.plan.version)).toEqual([1, 2, 3]);
    expect(seenTools[0]).toContain("update_plan");
    // After three plan-only answers in a row, it is withdrawn.
    expect(seenTools[3]).not.toContain("update_plan");
  });

  it("is asked for its final report once every step is done, not sent back to work", async () => {
    // Rounds 10 and 11: told "Continue with the work" and "Do the next step", a model that had
    // finished sent its finished plan again 35 times before it wrote its report.
    const plan = (status: string) => ({ text: "", toolCalls: [{ id: `p-${Math.random()}`, name: "update_plan", arguments: { steps: [{ step: "Read it", status: "completed" }, { step: "Explain it", status }] } }] });
    const model = new MockModel();
    const replies: string[] = [];
    const generate = model.generate.bind(model);
    model.generate = async (req: any) => {
      const last = req.messages.at(-1);
      if (last?.role === "tool") replies.push(last.content);
      return generate(req);
    };
    const seenTools: string[][] = [];
    const generate2 = model.generate.bind(model);
    model.generate = async (req: any) => {
      seenTools.push((req.tools ?? []).map((t: any) => t.name));
      return generate2(req);
    };
    model.responses = [plan("in_progress"), plan("completed"), plan("completed"), { text: "It reads the config." }];
    const registry = new ToolRegistry();
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    const res = await orchestrator.run({
      taskId: "t-plan-done",
      workspaceRoot: "/fake",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: "Explain the module",
      mode: "ASK",
      limits: { maxSteps: 10, maxToolCalls: 10, maxExecutionTimeMs: 5000 },
      onEvent: () => {}
    });
    expect(res.status).toBe("completed");
    expect(replies[0]).toBe("Plan updated. Continue with the work.");
    expect(replies[1]).toBe(`Plan updated. ${PLAN_DONE_NOTE}`);
    // The second answer that is only the finished plan: the next request goes without tools.
    expect(replies[2]).toBe(`The plan is unchanged. ${PLAN_REPORT_NOTE}`);
    expect(PLAN_DONE_NOTE).toMatch(/reply now with your final report and no tool call/);
    expect(seenTools[2]).toContain("update_plan");
    expect(seenTools[3]).toEqual([]);
    expect(res.finalText).toBe("It reads the config.");
  });

  it("is not sent back to retry a plan it cannot write once every step is done", async () => {
    // Round 13's py-unicode took the error for the tool failing and tried again for ten minutes.
    const model = new MockModel();
    const replies: string[] = [];
    const generate = model.generate.bind(model);
    model.generate = async (req: any) => {
      const last = req.messages.at(-1);
      if (last?.role === "tool") replies.push(last.content);
      return generate(req);
    };
    model.responses = [
      { text: "", toolCalls: [{ id: "p1", name: "update_plan", arguments: { steps: [{ step: "Explain it", status: "completed" }] } }] },
      { text: "", toolCalls: [{ id: "p2", name: "update_plan", arguments: { plan: "all done" } }] },
      { text: "It reads the config." }
    ];
    const registry = new ToolRegistry();
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    await orchestrator.run({
      taskId: "t-plan-bad",
      workspaceRoot: "/fake",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: "Explain the module",
      mode: "ASK",
      limits: { maxSteps: 10, maxToolCalls: 10, maxExecutionTimeMs: 5000 },
      onEvent: () => {}
    });
    expect(replies[1]).toBe(`The plan is unchanged. ${PLAN_REPORT_NOTE}`);
    expect(replies.some(r => r.startsWith("ERROR"))).toBe(false);
  });
});

describe("files a command the model ran has changed", () => {
  it("are taken into the change set, so the gate does not fail the task as changed from outside", async () => {
    // The blind ts-router: `echo "" >> src/router.ts` after the last write, and the task failed at
    // the gate with work that passed 9 of 10 hidden tests.
    const files = new Map<string, string>();
    const hash = (c: string) => `h-${c.length}-${c}`;
    const registry = new ToolRegistry();
    registry.register({
      name: "write_file",
      description: "write",
      capabilities: ["write"],
      inputSchema: {},
      execute: async (args: any) => {
        files.set(args.path, args.content);
        return { success: true, hash: hash(args.content) };
      }
    });
    registry.register({
      name: "read_file",
      description: "read",
      capabilities: ["read"],
      inputSchema: {},
      execute: async (args: any) => {
        if (!files.has(args.path)) throw new Error("ENOENT");
        const content = files.get(args.path)!;
        return { content, hash: hash(content) };
      }
    });
    registry.register({
      name: "execute_command",
      description: "run",
      capabilities: ["execute"],
      inputSchema: {},
      execute: async () => {
        files.set("src/a.js", `${files.get("src/a.js")}\n`);
        return { exitCode: 0, stdout: "", stderr: "" };
      }
    });
    const model = new MockModel();
    model.responses = [
      { text: "", toolCalls: [{ id: "w", name: "write_file", arguments: { path: "src/a.js", content: "export const a = 1;" } }] },
      { text: "", toolCalls: [{ id: "c", name: "execute_command", arguments: { command: 'echo "" >> src/a.js' } }] },
      { text: "Added a." },
      { text: "Checked: a is exported." }
    ];
    const diffEngine = new ComuDiffEngine();
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), diffEngine);
    const res = await orchestrator.run({
      taskId: "t-sync",
      workspaceRoot: "/fake",
      mode: "AGENT",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: "Export a constant a from src/a.js.",
      limits: { maxSteps: 8, maxToolCalls: 8, maxExecutionTimeMs: 5000 },
      onEvent: () => {}
    });
    expect(res.workspaceIntegrity?.status).toBe("VERIFIED");
    expect(res.status).toBe("completed");
    expect(Array.from(res.changeSet!.changes.values()).map((c: any) => c.newContent)).toEqual(["export const a = 1;\n"]);
  });
});

describe("the end of a task's budget", () => {
  it("is said ten requests before, and the last request goes without tools for the report", async () => {
    // The blind js-template: 7 of 8 hidden tests passing, then cut off at the step limit with no report.
    const files = new Map<string, string>();
    const registry = new ToolRegistry();
    registry.register({
      name: "write_file",
      description: "write",
      capabilities: ["write"],
      inputSchema: {},
      execute: async (args: any) => {
        files.set(args.path, args.content);
        return { success: true, hash: `h-${args.content}` };
      }
    });
    registry.register({
      name: "read_file",
      description: "read",
      capabilities: ["read"],
      inputSchema: {},
      execute: async (args: any) => {
        if (!files.has(args.path)) throw new Error("ENOENT");
        return { content: files.get(args.path), hash: `h-${files.get(args.path)}` };
      }
    });
    const model = new MockModel();
    const seen: Array<{ tools: number; last: string }> = [];
    let n = 0;
    model.generate = async (req: any) => {
      seen.push({ tools: (req.tools ?? []).length, last: String(req.messages?.at(-1)?.content ?? "") });
      n++;
      return (req.tools ?? []).length === 0
        ? { text: "Report: wrote src/a.js; the last version is unchecked." }
        : { text: "", toolCalls: [{ id: `w${n}`, name: "write_file", arguments: { path: "src/a.js", content: `v${n}` } }] };
    };
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    const res = await orchestrator.run({
      taskId: "t-budget",
      workspaceRoot: "/fake",
      mode: "AGENT",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: "Write src/a.js.",
      limits: { maxSteps: 30, maxToolCalls: 100, maxExecutionTimeMs: 20000 },
      onEvent: () => {}
    });
    expect(seen).toHaveLength(30);
    expect(seen[19].last).toContain("You have 10 more requests in this task before it is stopped");
    expect(seen.filter(r => r.last.includes("more requests in this task"))).toHaveLength(1);
    expect(seen[29]).toEqual({ tools: 0, last: LAST_REQUEST_NOTE });
    expect(seen.slice(0, 29).every(r => r.tools > 0)).toBe(true);
    expect(res.finalText).toBe("Report: wrote src/a.js; the last version is unchecked.");
    expect(res.status).not.toBe("limit_reached");
  });
});

describe("the end of a task's time", () => {
  it("is said with about two and a half minutes left, and the request with about a minute left goes without tools", async () => {
    // The blind py-args and py-cron: out of time mid-edit, py-cron's module left broken.
    const files = new Map<string, string>();
    const registry = new ToolRegistry();
    registry.register({
      name: "write_file",
      description: "write",
      capabilities: ["write"],
      inputSchema: {},
      execute: async (args: any) => {
        files.set(args.path, args.content);
        return { success: true, hash: `h-${args.content}` };
      }
    });
    registry.register({
      name: "read_file",
      description: "read",
      capabilities: ["read"],
      inputSchema: {},
      execute: async (args: any) => {
        if (!files.has(args.path)) throw new Error("ENOENT");
        return { content: files.get(args.path), hash: `h-${files.get(args.path)}` };
      }
    });
    const realNow = Date.now.bind(Date);
    const base = realNow();
    let offset = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => base + offset);
    try {
      const model = new MockModel();
      const seen: Array<{ tools: number; last: string }> = [];
      let n = 0;
      model.generate = async (req: any) => {
        seen.push({ tools: (req.tools ?? []).length, last: String(req.messages?.at(-1)?.content ?? "") });
        n++;
        offset += 60_000; // each answer takes a minute
        return (req.tools ?? []).length === 0
          ? { text: "Report: wrote src/a.js." }
          : { text: "", toolCalls: [{ id: `w${n}`, name: "write_file", arguments: { path: "src/a.js", content: `v${n}` } }] };
      };
      const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
      const res = await orchestrator.run({
        taskId: "t-time",
        workspaceRoot: "/fake",
        mode: "AGENT",
        autonomy: "auto",
        systemPrompt: "sys",
        userPrompt: "Write src/a.js.",
        limits: { maxSteps: 100, maxToolCalls: 100, maxExecutionTimeMs: 6 * 60_000 },
        onEvent: () => {}
      });
      // Asked at 0, 1, 2, 3 minutes with tools; at 4 (2 left) told to finish; at 5 (1 left) the last, without tools.
      expect(seen[4].last).toMatch(/^About 2 minutes of this task's time are left\. Finish now/);
      expect(seen[5]).toEqual({ tools: 0, last: LAST_REQUEST_NOTE });
      expect(seen.slice(0, 5).every(r => r.tools > 0)).toBe(true);
      expect(res.finalText).toBe("Report: wrote src/a.js.");
      expect(seen).toHaveLength(6);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("a report given at the end of the budget", () => {
  it("stands when the checks fail: nothing is handed back once the last request is spent", async () => {
    // The blind py-cron: after its last-request report the failing tests were handed back, and it
    // called tools until the time limit stopped it with no report.
    const files = new Map<string, string>();
    const registry = new ToolRegistry();
    registry.register({
      name: "write_file",
      description: "write",
      capabilities: ["write"],
      inputSchema: {},
      execute: async (args: any) => {
        files.set(args.path, args.content);
        return { success: true, hash: `h-${args.content}` };
      }
    });
    registry.register({
      name: "read_file",
      description: "read",
      capabilities: ["read"],
      inputSchema: {},
      execute: async (args: any) => {
        if (!files.has(args.path)) throw new Error("ENOENT");
        return { content: files.get(args.path), hash: `h-${files.get(args.path)}` };
      }
    });
    registry.register({ name: "run_tests", description: "tests", capabilities: ["execute"], inputSchema: {}, execute: async () => ({ status: "FAIL", exitCode: 1, stderr: "1 failed" }) });
    registry.register({ name: "run_typecheck", description: "typecheck", capabilities: ["execute"], inputSchema: {}, execute: async () => ({ status: "PASS", exitCode: 0 }) });
    const model = new MockModel();
    let calls = 0;
    model.generate = async (req: any) => {
      calls++;
      return (req.tools ?? []).length === 0
        ? { text: "Report: src/a.js is written; one test still fails." }
        : { text: "", toolCalls: [{ id: `w${calls}`, name: "write_file", arguments: { path: "src/a.js", content: `v${calls}` } }] };
    };
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    const res = await orchestrator.run({
      taskId: "t-last",
      workspaceRoot: "/fake",
      mode: "AGENT",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: "Write src/a.js.",
      limits: { maxSteps: 30, maxToolCalls: 100, maxExecutionTimeMs: 20000 },
      onEvent: () => {}
    });
    expect(calls).toBe(30);
    expect(res.status).not.toBe("limit_reached");
  });
});
