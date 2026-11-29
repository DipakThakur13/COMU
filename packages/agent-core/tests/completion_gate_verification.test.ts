import { describe, it, expect } from "vitest";
import { AgentOrchestrator } from "../src/orchestrator.js";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { ToolExecutor, ToolRegistry } from "@comu/tool-core";
import { ComuDiffEngine } from "@comu/diff-engine";
import { TaskPlanner } from "@comu/planning-engine";
import type { TaskPlan } from "@comu/protocol";

/**
 * One verification of one state of the workspace, reported once.
 *
 * An agent task that changed a file reported `verification.completed` twice: once from the VALIDATE
 * step that ends its plan, and again from the completion gate a moment later, over the same files,
 * with nothing run in between. Each carried its own verificationId, so the panel and `comu run`
 * printed two identical "Not verified" rows. The gate re-ran anything that had not PASSED; it now
 * asks whether the last verification still describes the workspace instead.
 */
class ScriptedModel implements ModelProvider {
  id = "scripted";
  name = "Scripted";
  constructor(private script: ModelResponse[]) {}
  getCapabilities() {
    return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 128000 };
  }
  async generate(_req: ModelRequest): Promise<ModelResponse> {
    return this.script.shift() ?? { text: "Done." };
  }
}

const write = (id: string, path: string, content: string): ModelResponse => ({
  text: "",
  toolCalls: [{ id, name: "write_file", arguments: { path, content } }]
});

/** A workspace of one file, with a test suite that passes when the file says what `passesWhen` says. */
function workspace(opts: { initial: string; passesWhen?: (content: string) => boolean }) {
  let content = opts.initial;
  const testRuns: string[] = [];
  const registry = new ToolRegistry();
  registry.register({
    name: "write_file",
    description: "write",
    capabilities: ["write"],
    inputSchema: {},
    execute: async (args: any) => {
      content = args.content;
      return { status: "ok" };
    }
  });
  registry.register({ name: "read_file", description: "read", capabilities: ["read"], inputSchema: {}, execute: async () => ({ content, hash: `h-${content.length}` }) });
  if (opts.passesWhen) {
    const passesWhen = opts.passesWhen;
    registry.register({
      name: "run_tests",
      description: "tests",
      capabilities: ["execute"],
      inputSchema: {},
      execute: async () => {
        testRuns.push(content);
        return passesWhen(content) ? { status: "PASS", exitCode: 0, stdout: "1 passed" } : { status: "FAIL", exitCode: 1, stderr: "1 failed" };
      }
    });
    registry.register({ name: "run_typecheck", description: "typecheck", capabilities: ["execute"], inputSchema: {}, execute: async () => ({ status: "PASS", exitCode: 0 }) });
  }
  return { registry, testRuns };
}

async function run(model: ModelProvider, registry: ToolRegistry, userPrompt: string, planner?: TaskPlanner) {
  const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine(), planner ? { planner } : undefined);
  const events: any[] = [];
  const result = await orchestrator.run({
    taskId: "t-gate",
    workspaceRoot: "/fake",
    mode: "AGENT",
    autonomy: "auto",
    systemPrompt: "sys",
    userPrompt,
    limits: { maxSteps: 10, maxToolCalls: 10, maxExecutionTimeMs: 10000 },
    onEvent: e => events.push(e)
  });
  return { result, events };
}

describe("the completion gate and the VALIDATE step", () => {
  it.each([
    {
      shape: "a README edit, which has nothing to check",
      prompt: "Update the README.md documentation",
      path: "README.md",
      passesWhen: undefined
    },
    {
      shape: "a code edit whose checks also passed before it",
      prompt: "Add a validate_order function to orders/validation.py",
      path: "orders/validation.py",
      passesWhen: () => true
    }
  ])("report one verification for $shape", async ({ prompt, path, passesWhen }) => {
    const { registry, testRuns } = workspace({ initial: "before", passesWhen });
    const model = new ScriptedModel([write("w1", path, "after"), { text: "Changed it." }]);

    const { result, events } = await run(model, registry, prompt);

    expect(result.status).toBe("completed");
    expect(result.verificationResult?.status).toBe("NOT_VERIFIED");

    const verifications = events.filter(e => e.type === "verification.completed");
    expect(verifications).toHaveLength(1);
    // It is the VALIDATE step's: it lands before that step completes, and the gate adds none.
    const validated = events.findIndex(e => e.type === "plan.step.completed" && e.stepId === "step-3-validate");
    expect(validated).toBeGreaterThan(-1);
    expect(events.indexOf(verifications[0])).toBeLessThan(validated);
    // The outcome is that verification's, not a second one's.
    expect(result.verificationResult?.verificationId).toBe(verifications[0].verificationId);
    expect(events.find(e => e.type === "task.completed")?.verification).toBe("NOT_VERIFIED");
    // The suite ran once before the change and once after it, not twice after it.
    if (passesWhen) expect(testRuns).toEqual(["before", "after"]);
  });

  it("verifies again at the gate when a tool ran after the VALIDATE step, and reports the failure it finds", async () => {
    // A plan with work after its VALIDATE step. The step passes; the work after it breaks the suite.
    // The gate used to take any earlier pass as final, so a change made after it was never checked.
    class ValidateThenImplement extends TaskPlanner {
      async createPlan(taskId: string, goal: string): Promise<TaskPlan> {
        const now = new Date().toISOString();
        const step = (id: string, type: "IMPLEMENT" | "VALIDATE", title: string, dependencies: string[]) => ({
          id, type, title, description: title, dependencies, status: "PENDING" as const, attempts: 0
        });
        return {
          planId: "plan-gate",
          taskId,
          version: 1,
          goal,
          steps: [
            step("step-1-implement", "IMPLEMENT", "Implement", []),
            step("step-2-validate", "VALIDATE", "Validate", ["step-1-implement"]),
            step("step-3-polish", "IMPLEMENT", "Polish", ["step-2-validate"])
          ],
          status: "READY",
          createdAt: now,
          updatedAt: now
        };
      }
    }

    const { registry, testRuns } = workspace({ initial: "missing", passesWhen: content => content === "right" });
    const model = new ScriptedModel([
      write("w1", "src/calc.ts", "right"),
      { text: "Implemented." },
      write("w2", "src/calc.ts", "wrong"),
      { text: "Polished." }
    ]);

    const { result, events } = await run(model, registry, "Implement calculator in src/calc.ts", new ValidateThenImplement());

    const verifications = events.filter(e => e.type === "verification.completed");
    expect(verifications.map(v => v.result.status)).toEqual(["PASSED", "FAILED"]);
    expect(verifications[0].verificationId).not.toBe(verifications[1].verificationId);
    expect(testRuns).toEqual(["missing", "right", "wrong"]);

    expect(result.status).toBe("failed");
    expect(result.verificationResult?.verificationId).toBe(verifications[1].verificationId);
    const failed = events.find(e => e.type === "task.failed");
    expect(failed?.payload?.code).toBe("VERIFICATION_FAILED");
    expect(events.some(e => e.type === "task.completed")).toBe(false);
  });
});
