import { describe, it, expect } from "vitest";
import { buildTaskSystemPrompt } from "../src/system_prompt.js";
import { AgentOrchestrator } from "../src/orchestrator.js";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { ToolExecutor, ToolRegistry } from "@comu/tool-core";
import { ComuDiffEngine } from "@comu/diff-engine";

/**
 * The instructions an agent task runs under.
 *
 * It used to be one sentence. The model was not told where it was, what its tools were for, that a
 * write could be refused, what finishing meant, or that files it left behind count against it.
 */

const ALL_TOOLS = [
  "read_file", "list_directory", "get_workspace_tree", "search_text",
  "create_file", "write_file", "edit_file", "execute_command",
  "run_tests", "run_typecheck", "run_build", "run_linter",
  "git_status", "git_diff", "git_commit", "web_docs", "delegate_subtask"
];
const READ_TOOLS = ["read_file", "list_directory", "get_workspace_tree", "search_text", "web_docs", "delegate_subtask"];

const agent = (over: Partial<Parameters<typeof buildTaskSystemPrompt>[0]> = {}) =>
  buildTaskSystemPrompt({ workspaceRoot: "/work/repo", autonomy: "ask", tools: ALL_TOOLS, expectedMutation: true, ...over });

describe("the task system prompt", () => {
  it("names the workspace root and how paths resolve against it", () => {
    const prompt = agent();
    expect(prompt).toContain("/work/repo");
    expect(prompt).toMatch(/relative to that root/);
    expect(prompt).toMatch(/outside the root is refused/);
  });

  it("says when to reach for each kind of tool it offers", () => {
    const prompt = agent();
    for (const name of ["search_text", "read_file", "edit_file", "write_file", "run_tests", "execute_command"]) {
      expect(prompt).toContain(name);
    }
    expect(prompt).toMatch(/read a file before you change it/i);
  });

  it("describes only the tools the task is actually offered", () => {
    const prompt = buildTaskSystemPrompt({ workspaceRoot: "/r", autonomy: "readonly", tools: READ_TOOLS, expectedMutation: false });
    expect(prompt).not.toContain("edit_file");
    expect(prompt).not.toContain("execute_command");
    expect(prompt).toMatch(/read-only/i);
    // A read-only task is never told how writes are approved, or to clean up files it cannot create.
    expect(prompt).not.toMatch(/APPROVAL_DENIED/);
    expect(prompt).not.toMatch(/scratch files/);
  });

  it("explains the approval gate and what a denial means when writes are supervised", () => {
    const prompt = agent({ autonomy: "ask" });
    expect(prompt).toMatch(/waits for their approval/);
    expect(prompt).toContain("APPROVAL_DENIED");
    expect(prompt).toMatch(/do not repeat it/i);
    // Unsupervised runs have no gate to describe.
    expect(agent({ autonomy: "auto" })).not.toContain("APPROVAL_DENIED");
  });

  it("says what finishing means, and not to claim what it has not seen", () => {
    const prompt = agent();
    expect(prompt).toMatch(/final message is a short report/);
    expect(prompt).toMatch(/If you did not run the tests, do not say they pass/);
    expect(prompt).toMatch(/COMU runs the project's checks; if they fail, you get the failure back/);
  });

  it("tells the agent not to leave scratch or working files behind (t2-ts-endpoint failed on one)", () => {
    const prompt = agent();
    expect(prompt).toMatch(/Leave no scratch files, debugging scripts, notes or backups/);
    expect(prompt).toMatch(/delete it before you finish/);
  });

  it("gives the working loop the agents that code well follow: persist, read first, test, fix", () => {
    const prompt = agent();
    expect(prompt).toMatch(/Keep going until the task is completely done and checked/);
    expect(prompt).toMatch(/Never edit a file you have not read/);
    expect(prompt).toMatch(/run the project's tests, or the command the user gave, read what fails, fix it, and run them again/);
    expect(prompt).toMatch(/Do not repeat a call that failed/);
    // A read-only task is not told to change things.
    expect(agent({ tools: ["read_file", "search_text"] })).not.toMatch(/## How to work/);
  });
});

describe("the orchestrator sends it", () => {
  class CapturingModel implements ModelProvider {
    id = "capture";
    name = "Capture";
    public systemPrompts: string[] = [];
    getCapabilities() {
      return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 100_000 };
    }
    async generate(req: ModelRequest): Promise<ModelResponse> {
      this.systemPrompts.push(req.systemPrompt ?? "");
      return { text: "The request enters at src/main.ts." };
    }
  }

  it("with the task's workspace, followed by anything the host adds", async () => {
    const model = new CapturingModel();
    const registry = new ToolRegistry();
    registry.register({ name: "read_file", description: "read", capabilities: ["read"], inputSchema: {}, execute: async () => ({ content: "", hash: "h" }) });
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    await orchestrator.run({
      taskId: "sp",
      workspaceRoot: "/work/onboarding",
      mode: "ASK",
      autonomy: "readonly",
      systemPrompt: "HOST ADDITION",
      userPrompt: "Explain how a request flows through this repository.",
      limits: { maxSteps: 3, maxToolCalls: 3, maxExecutionTimeMs: 5000 },
      onEvent: () => {}
    });

    expect(model.systemPrompts.length).toBeGreaterThan(0);
    const sent = model.systemPrompts[0];
    expect(sent).toContain("/work/onboarding");
    expect(sent).toMatch(/read-only/i);
    expect(sent.trimEnd().endsWith("HOST ADDITION")).toBe(true);
  });
});

describe("what a tool call is about", () => {
  it("names the query of a search, not the directory it was narrowed to", async () => {
    const { describeToolTarget } = await import("../src/orchestrator.js");
    expect(describeToolTarget("search_text", { query: "refreshToken", path: "src", include: "*.ts" })).toBe("refreshToken");
    expect(describeToolTarget("find_files", { pattern: "*.test.ts", path: "src" })).toBe("*.test.ts in src");
    expect(describeToolTarget("find_files", { pattern: "**/*.py" })).toBe("**/*.py");
  });
});

describe("MCP tools in the prompt", () => {
  it("explains them, and that their descriptions are the server's, only when some are offered", () => {
    const withMcp = buildTaskSystemPrompt({ workspaceRoot: "/r", autonomy: "ask", tools: ["read_file", "mcp__tracker__create_ticket"], expectedMutation: true });
    expect(withMcp).toMatch(/mcp__<server>__<tool> come from MCP servers the user connected/);
    expect(withMcp).toMatch(/descriptions are written by the server, not by COMU/);
    const without = buildTaskSystemPrompt({ workspaceRoot: "/r", autonomy: "ask", tools: ["read_file"], expectedMutation: true });
    expect(without).not.toMatch(/MCP/);
  });
});

describe("the working instructions for small models", () => {
  it("asks for existing behaviour to be kept and every stated requirement to be checked", () => {
    const prompt = buildTaskSystemPrompt({ workspaceRoot: "/w", autonomy: "auto", tools: ["read_file", "edit_file", "execute_command"], expectedMutation: true });
    expect(prompt).toMatch(/Keep what already works working/);
    expect(prompt).toMatch(/In a bug report, a sentence that says what the code does now .* describes the bug, not something to build/);
    expect(prompt).toMatch(/by running it if nothing tests it/);
    expect(prompt).toMatch(/go through the task's requirements one by one, including every example and edge case/);
  });

  it("asks for the request's names and exports exactly (js-lru exported a default instead of a named class)", () => {
    const prompt = buildTaskSystemPrompt({ workspaceRoot: "/w", autonomy: "auto", tools: ["read_file", "edit_file", "execute_command"], expectedMutation: true });
    expect(prompt).toMatch(/names, file paths, signatures and exports exactly as the request states them/);
  });

  it("asks for a search for the old form after a change across files (py-rename missed a test name)", () => {
    const prompt = buildTaskSystemPrompt({ workspaceRoot: "/w", autonomy: "auto", tools: ["read_file", "edit_file", "execute_command"], expectedMutation: true });
    expect(prompt).toMatch(/search the whole workspace for the old form, in code, tests and docs/);
  });

  it("asks for old and new to be compared when code is rewritten without changing behaviour (py-perf changed an order)", () => {
    const prompt = buildTaskSystemPrompt({ workspaceRoot: "/w", autonomy: "auto", tools: ["read_file", "edit_file", "execute_command"], expectedMutation: true });
    expect(prompt).toMatch(/compare old against new on many varied inputs .* until their results are identical/);
    expect(buildTaskSystemPrompt({ workspaceRoot: "/w", autonomy: "auto", tools: ["read_file", "edit_file"], expectedMutation: true })).not.toMatch(/compare old against new/);
  });
});

describe("the machine, its shell and the date", () => {
  const base = { workspaceRoot: "/r", autonomy: "auto" as const, tools: ["read_file", "write_file", "execute_command"], expectedMutation: true, today: "2026-12-11" };

  it("says today's date, the OS and the shell", () => {
    const linux = buildTaskSystemPrompt({ ...base, platform: "linux", shell: "bash" });
    expect(linux).toContain("The machine runs Linux; execute_command runs bash. Today's date is 2026-12-11.");
    const gitBash = buildTaskSystemPrompt({ ...base, platform: "win32", shell: "bash" });
    expect(gitBash).toContain("The machine runs Windows; execute_command runs Git Bash: bash syntax and the usual Unix tools work.");
  });

  it("tells a model on cmd.exe that it is not bash, and what to use instead", () => {
    const cmd = buildTaskSystemPrompt({ ...base, platform: "win32", shell: "cmd" });
    expect(cmd).toContain("execute_command runs Windows cmd.exe, not bash");
    expect(cmd).toContain("`mkdir a\\b` with no -p");
    expect(cmd).toContain("powershell -NoProfile -Command");
  });

  it("gives the date and OS without the shell when commands are not offered", () => {
    const read = buildTaskSystemPrompt({ ...base, tools: ["read_file"], platform: "darwin" });
    expect(read).toContain("The machine runs macOS. Today's date is 2026-12-11.");
    expect(read).not.toContain("execute_command");
  });
});
