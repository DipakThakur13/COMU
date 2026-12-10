import { describe, it, expect } from "vitest";
import { AgentOrchestrator } from "../src/orchestrator.js";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { ToolExecutor, ToolRegistry } from "@comu/tool-core";
import { ComuDiffEngine } from "@comu/diff-engine";

/**
 * One verification of one state of the workspace, reported once; and a failed one handed back.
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

async function run(model: ModelProvider, registry: ToolRegistry, userPrompt: string) {
  const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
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

describe("checking the work when the model stops", () => {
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
  ])("reports one verification for $shape", async ({ prompt, path, passesWhen }) => {
    const { registry, testRuns } = workspace({ initial: "before", passesWhen });
    const model = new ScriptedModel([write("w1", path, "after"), { text: "Changed it." }]);

    const { result, events } = await run(model, registry, prompt);

    expect(result.status).toBe("completed");
    expect(result.verificationResult?.status).toBe("NOT_VERIFIED");

    const verifications = events.filter(e => e.type === "verification.completed");
    expect(verifications).toHaveLength(1);
    // The outcome is that verification's, not a second one's: the gate adds none.
    expect(result.verificationResult?.verificationId).toBe(verifications[0].verificationId);
    expect(events.find(e => e.type === "task.completed")?.verification).toBe("NOT_VERIFIED");
    // The suite ran once before the change and once after it, not twice after it.
    if (passesWhen) expect(testRuns).toEqual(["before", "after"]);
  });

  it("hands a failed check back to the model, which fixes it, and the task completes verified", async () => {
    const { registry, testRuns } = workspace({ initial: "missing", passesWhen: content => content === "right" });
    const requests: any[] = [];
    const model = new ScriptedModel([write("w1", "src/calc.ts", "wrong"), { text: "Implemented." }, write("w2", "src/calc.ts", "right"), { text: "Fixed it." }]);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };

    const { result, events } = await run(model, registry, "Implement calculator in src/calc.ts");

    expect(events.filter(e => e.type === "verification.completed").map(v => v.result.status)).toEqual(["FAILED", "PASSED"]);
    expect(testRuns).toEqual(["missing", "wrong", "right"]);
    // The model was told what failed, in the conversation, and worked on.
    const handedBack = requests[2].messages.at(-1);
    expect(handedBack.role).toBe("user");
    expect(handedBack.content).toMatch(/COMU ran the project's checks on your change/);
    expect(handedBack.content).toMatch(/1 failed/);
    expect(events.some(e => e.type === "diagnosis.created")).toBe(true);
    expect(result.status).toBe("completed");
    expect(result.verificationResult?.status).toBe("PASSED");
  });

  it("hands failing checks back to a model that stopped without changing anything", async () => {
    // The early stop: the model says it is done before doing the work. The gate would fail the task
    // on these same checks, so the model hears it first, while there is still time to do the work.
    const { registry, testRuns } = workspace({ initial: "missing", passesWhen: content => content === "right" });
    const requests: any[] = [];
    const model = new ScriptedModel([{ text: "That should already work." }, write("w1", "src/calc.ts", "right"), { text: "Implemented." }]);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };

    const { result, events } = await run(model, registry, "Implement calculator in src/calc.ts");

    const handedBack = requests[1].messages.at(-1);
    expect(handedBack.role).toBe("user");
    expect(handedBack.content).toMatch(/You have not changed any files/);
    expect(testRuns).toEqual(["missing", "missing", "right"]);
    expect(events.filter(e => e.type === "verification.completed").map(v => v.result.status)).toEqual(["FAILED", "PASSED"]);
    expect(result.status).toBe("completed");
  });

  it("stops handing failures back once the rounds are spent, and reports the failure", async () => {
    const { registry } = workspace({ initial: "missing", passesWhen: content => content === "right" });
    const model = new ScriptedModel([
      write("w1", "src/calc.ts", "wrong"),
      { text: "Done." },
      write("w2", "src/calc.ts", "still wrong"),
      { text: "Done again." },
      write("w3", "src/calc.ts", "wrong again"),
      { text: "Really done." }
    ]);
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    const events: any[] = [];
    const result = await orchestrator.run({
      taskId: "t-rounds",
      workspaceRoot: "/fake",
      mode: "AGENT",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: "Implement calculator in src/calc.ts",
      limits: { maxSteps: 20, maxToolCalls: 20, maxExecutionTimeMs: 10000, maxRepairAttempts: 2 },
      onEvent: e => events.push(e)
    });

    expect(events.filter(e => e.type === "verification.completed").map(v => v.result.status)).toEqual(["FAILED", "FAILED", "FAILED"]);
    expect(result.status).toBe("failed");
    expect(events.find(e => e.type === "task.failed")?.payload?.code).toBe("VERIFICATION_FAILED");
    expect(events.some(e => e.type === "task.completed")).toBe(false);
  });
});

describe("reviewing the change before it is handed over (decision 0025)", () => {
  const recording = (script: ModelResponse[]) => {
    const requests: any[] = [];
    const model = new ScriptedModel(script);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };
    return { model, requests };
  };

  it("hands the request and the whole diff back once, and checks a fix made in review again", async () => {
    const { registry, testRuns } = workspace({ initial: "missing", passesWhen: content => content.startsWith("right") });
    const { model, requests } = recording([
      write("w1", "src/calc.ts", "right but rough"),
      { text: "Implemented." },
      write("w2", "src/calc.ts", "right and tidy"),
      { text: "Reviewed it and tidied the output." }
    ]);

    const { result, events } = await run(model, registry, "Implement calculator in src/calc.ts");

    const review = requests[2].messages.at(-1);
    expect(review.role).toBe("user");
    expect(review.content).toMatch(/review your change as a strict reviewer would/);
    expect(review.content).toContain("<request>\nImplement calculator in src/calc.ts\n</request>");
    expect(review.content).toContain("+right but rough");
    expect(events.filter(e => e.type === "agent.status" && e.status === "Reviewing the change against the request")).toHaveLength(1);
    // The change made in review is checked, so the result describes the reviewed work.
    expect(testRuns).toEqual(["missing", "right but rough", "right and tidy"]);
    expect(requests).toHaveLength(4);
    expect(result.status).toBe("completed");
    expect(result.verificationResult?.status).toBe("PASSED");
  });

  it("comes as soon as the model sends a finished plan and nothing else", async () => {
    // Round 13's py-unicode: the fix was in at 75 seconds and the plan finished at 96; the model
    // kept sending the finished plan, and looking at its work between, until 664.
    const { registry, testRuns } = workspace({ initial: "missing", passesWhen: content => content === "right" });
    const finished = (id: string, text = ""): ModelResponse => ({
      text,
      toolCalls: [{ id, name: "update_plan", arguments: { steps: [{ step: "Fix calc", status: "completed" }] } }]
    });
    const { model, requests } = recording([
      write("w1", "src/calc.ts", "right"),
      finished("p1", "Fixed calc; the tests pass."),
      { text: "Reviewed: it does what was asked." }
    ]);

    const { result, events } = await run(model, registry, "Implement calculator in src/calc.ts");

    expect(requests).toHaveLength(3);
    expect(requests[2].messages.at(-1).content).toMatch(/review your change as a strict reviewer would/);
    // The finished plan is still shown, and the answer it came in carries no call left unanswered.
    expect(events.filter(e => e.type === "plan.created")).toHaveLength(1);
    expect(requests[2].messages.filter((m: any) => m.role === "assistant" && m.toolCalls?.some((c: any) => c.name === "update_plan"))).toHaveLength(0);
    expect(testRuns).toEqual(["missing", "right"]);
    expect(result.status).toBe("completed");
    expect(result.finalText).toBe("Reviewed: it does what was asked.");
  });

  it("is skipped when the host turns it off", async () => {
    const { registry } = workspace({ initial: "missing", passesWhen: content => content === "right" });
    const { model, requests } = recording([write("w1", "src/calc.ts", "right"), { text: "Implemented." }]);
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    const result = await orchestrator.run({
      taskId: "t-no-review",
      workspaceRoot: "/fake",
      mode: "AGENT",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: "Implement calculator in src/calc.ts",
      review: false,
      limits: { maxSteps: 10, maxToolCalls: 10, maxExecutionTimeMs: 10000 },
      onEvent: () => {}
    });
    expect(requests).toHaveLength(2);
    expect(result.status).toBe("completed");
  });

  it("lists where a renamed name is still written, found by searching the workspace", async () => {
    // Round 7's py-rename: every call and import renamed, `def test_calc_total` left in the tests.
    const { registry } = workspace({ initial: "def calc_total(): pass", passesWhen: () => true });
    const queries: any[] = [];
    registry.register({
      name: "search_text",
      description: "search",
      capabilities: ["read"],
      inputSchema: {},
      execute: async (args: any) => {
        queries.push(args);
        return { matches: [{ path: "tests/test_totals.py", line: 9, preview: "    def test_calc_total(self):" }], truncated: false };
      }
    });
    const { model, requests } = recording([write("w1", "billing/totals.py", "def compute_order_total(): pass"), { text: "Renamed." }, { text: "Renamed; the test name too." }]);

    await run(model, registry, "Rename the function `calc_total` to `compute_order_total` everywhere in this repository.");

    expect(queries).toEqual([{ query: "calc_total", caseSensitive: true }]);
    const review = requests[2].messages.at(-1).content as string;
    expect(review).toMatch(/COMU checked the change against the request and found:/);
    expect(review).toContain("tests/test_totals.py:9: def test_calc_total(self):");
  });
});

describe("a parameter added and never passed", () => {
  const recording = (script: ModelResponse[]) => {
    const requests: any[] = [];
    const model = new ScriptedModel(script);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };
    return { model, requests };
  };

  it("is named in the review with the calls that leave it out", async () => {
    // js-cli-flag, rounds 5 and 9: --dry-run reached cleanup()'s signature, not the command's call.
    const { registry } = workspace({ initial: "export function cleanup(dir, days, onDelete = () => {}) {\n  return 0;\n}\n", passesWhen: () => true });
    const queries: any[] = [];
    registry.register({
      name: "search_text",
      description: "search",
      capabilities: ["read"],
      inputSchema: {},
      execute: async (args: any) => {
        queries.push(args);
        return {
          matches: [
            { path: "lib/cleanup.js", line: 1, preview: "export function cleanup(dir, days, onDelete = () => {}, dryRun = false) {" },
            { path: "bin/cleanup.js", line: 19, preview: "const removed = cleanup(options.dir, options.days, onDelete);" }
          ],
          truncated: false
        };
      }
    });
    const after = "export function cleanup(dir, days, onDelete = () => {}, dryRun = false) {\n  return 0;\n}\n";
    const { model, requests } = recording([write("w1", "lib/cleanup.js", after), { text: "Added --dry-run." }, { text: "Passed it through." }]);

    await run(model, registry, "Add a `--dry-run` option to the cleanup CLI.");

    expect(queries.some(q => q.isRegex && String(q.query).includes("cleanup"))).toBe(true);
    const review = requests[2].messages.at(-1).content as string;
    expect(review).toMatch(/lib\/cleanup\.js: cleanup\(\) gained `dryRun`, but no call passes it/);
    expect(review).toContain("bin/cleanup.js:19: const removed = cleanup(options.dir, options.days, onDelete);");
    expect(review).not.toContain("lib/cleanup.js:1: export function");
  });
});

describe("a call that passes more than the function takes", () => {
  it("is named in the write's result and in the review, from the function's one definition", async () => {
    // Round 14's js-cli-flag: the entry point passed options.dryRun to a cleanup() that never took
    // it, so the dry run printed the right lines and deleted the files.
    const files = new Map<string, string>([
      ["lib/cleanup.js", "export function cleanup(dir, days, onDelete = () => {}) {\n  return 0;\n}\n"],
      ["bin/cleanup.js", "const removed = cleanup(options.dir, options.days, path => console.log(`deleted ${path}`));\n"]
    ]);
    const registry = new ToolRegistry();
    registry.register({ name: "write_file", description: "write", capabilities: ["write"], inputSchema: {}, execute: async (args: any) => (files.set(args.path, args.content), { status: "ok" }) });
    registry.register({
      name: "read_file",
      description: "read",
      capabilities: ["read"],
      inputSchema: {},
      execute: async (args: any) => {
        const content = files.get(args.path);
        if (content === undefined) throw new Error(`ENOENT: ${args.path}`);
        return { content, hash: `h-${content.length}` };
      }
    });
    registry.register({
      name: "search_text",
      description: "search",
      capabilities: ["read"],
      inputSchema: {},
      execute: async (args: any) => {
        const re = new RegExp(args.query);
        const matches = [...files].flatMap(([path, content]) => content.split("\n").flatMap((preview, i) => (re.test(preview) ? [{ path, line: i + 1, preview }] : [])));
        return { matches, truncated: false };
      }
    });
    const bin = "const removed = cleanup(options.dir, options.days, path => console.log(`deleted ${path}`), options.dryRun);\n";
    const requests: any[] = [];
    const model = new ScriptedModel([write("w1", "bin/cleanup.js", bin), { text: "Added --dry-run." }, { text: "Checked." }]);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };

    await run(model, registry, "Add a `--dry-run` option to the cleanup CLI.");

    const written = requests[1].messages.at(-1).content as string;
    expect(written).toContain("bin/cleanup.js:1 calls cleanup() with 4 arguments, but cleanup in lib/cleanup.js takes 3 (`dir`, `days`, `onDelete`)");
    expect(written).toContain("the 4th argument, `options.dryRun`, is dropped without an error");
    expect(requests[2].messages.at(-1).content).toMatch(/calls cleanup\(\) with 4 arguments/);
  });
});

describe("a program the request names, changed and never run", () => {
  // The held-out py-config: app/server.py handed load_config its --set values without the --sets,
  // and the model's tests called load_config directly; the server was never run.
  const server = 'import sys\nfrom app.config import load_config\n\ndef main(argv):\n    config = load_config(args=[a for a in argv if a != "--set"])\n\nif __name__ == "__main__":\n    main(sys.argv[1:])\n';
  const prompt = "Add `--set` options to load_config. Also make `app/server.py` pass its `--set` options through.";
  const setup = () => {
    const { registry } = workspace({ initial: "" });
    const commands: string[] = [];
    registry.register({ name: "execute_command", description: "run", capabilities: ["execute"], inputSchema: {}, execute: async (args: any) => (commands.push(args.command), { exitCode: 0, stdout: "ok", stderr: "" }) });
    return { registry, commands };
  };
  const exec = (id: string, command: string): ModelResponse => ({ text: "", toolCalls: [{ id, name: "execute_command", arguments: { command } }] });
  const reviewOf = async (script: ModelResponse[]) => {
    const { registry } = setup();
    const requests: any[] = [];
    const model = new ScriptedModel(script);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };
    await run(model, registry, prompt);
    return requests.map(r => r.messages.at(-1).content as string).find(c => c.startsWith("Before this is handed over")) ?? "";
  };

  it("is named in the review when only the tests ran", async () => {
    const review = await reviewOf([write("w1", "app/server.py", server), exec("c1", "python3 -m unittest discover"), { text: "Done." }, { text: "Checked." }]);
    expect(review).toContain("`app/server.py` is a program (it has a `__main__` block) that the request names, and no command has run it since you last changed it.");
  });

  it("is not named once the program has run as it is now", async () => {
    const review = await reviewOf([write("w1", "app/server.py", server), exec("c1", "python3 -m app.server --set server.port=7001"), { text: "Done." }, { text: "Checked." }]);
    expect(review).toContain("Before this is handed over");
    expect(review).not.toContain("is a program");
  });

  it("is named again when the program changed after it ran", async () => {
    const review = await reviewOf([write("w1", "app/server.py", server), exec("c1", "python3 -m app.server --set a=1"), write("w2", "app/server.py", server + "# changed\n"), { text: "Done." }, { text: "Checked." }]);
    expect(review).toContain("`app/server.py` is a program");
  });
});

describe("a default the request describes, written as a stub", () => {
  it("is named in the write's result", async () => {
    // The held-out js-retry: `sleep = (ms) => Promise.resolve()`, so no retry ever waited.
    const { registry } = workspace({ initial: "" });
    const requests: any[] = [];
    const code = "export function withRetry(transport, { retries = 3, sleep = (ms) => Promise.resolve() } = {}) {\n  return transport;\n}\n";
    const model = new ScriptedModel([write("w1", "src/retry.js", code), { text: "Done." }, { text: "Checked." }]);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };
    await run(model, registry, "Add `withRetry`. Options: `retries` (default 3), `sleep` (default: a `setTimeout`-based function `ms => Promise`).");
    const written = requests[1].messages.at(-1).content as string;
    expect(written).toContain("src/retry.js:1 gives `sleep` the default `(ms) => Promise.resolve()`, which never uses `ms`");
  });
});

describe("a file changed again and again with one-off checks", () => {
  // The held-out py-csv: about forty rewrites, each checked with python3 -c prints, no tests.
  const exec = (id: string, command: string): ModelResponse => ({ text: "", toolCalls: [{ id, name: "execute_command", arguments: { command } }] });
  const results = async (script: ModelResponse[]) => {
    const { registry } = workspace({ initial: "" });
    registry.register({
      name: "execute_command",
      description: "run",
      capabilities: ["execute"],
      inputSchema: {},
      execute: async (args: any) => ({ exitCode: 0, stdout: /unittest/.test(args.command) ? "test_a (t.T.test_a) ... ok\n\nRan 1 test in 0.001s\n\nOK\n" : "[['a', 'b']]", stderr: "" })
    });
    const requests: any[] = [];
    const model = new ScriptedModel(script);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    await orchestrator.run({ taskId: "t-churn", workspaceRoot: "/fake", mode: "AGENT", autonomy: "auto", systemPrompt: "sys", userPrompt: "Make parse follow RFC 4180. Add tests.", limits: { maxSteps: 40, maxToolCalls: 40, maxExecutionTimeMs: 10000 }, onEvent: () => {} });
    return requests.at(-1).messages.filter((m: any) => m.role === "tool").map((m: any) => m.content as string);
  };
  const rewrites = (n: number, between: (i: number) => ModelResponse[]) => Array.from({ length: n }, (_, i) => [write(`w${i}`, "csvlite/parser.py", `v${i}`), ...between(i)]).flat();

  it("is said at the fifth change once one-off commands are what checks it", async () => {
    const out = await results([...rewrites(5, i => [exec(`c${i}`, `python3 -c "print(parse('a,b'))"`)]), { text: "Done." }, { text: "Checked." }]);
    const noted = out.filter(c => c.includes("since the last test run, checking it with one-off commands"));
    expect(noted).toHaveLength(1);
    expect(noted[0]).toContain("You have changed `csvlite/parser.py` 5 times");
  });

  it("is not said when a test run comes between", async () => {
    const out = await results([...rewrites(6, i => [exec(`c${i}`, i === 3 ? "python3 -m unittest -v" : `python3 -c "print(1)"`)]), { text: "Done." }, { text: "Checked." }]);
    expect(out.some(c => c.includes("since the last test run"))).toBe(false);
  });

  it("is not said for changes with no commands between them", async () => {
    const out = await results([...rewrites(6, () => []), { text: "Done." }, { text: "Checked." }]);
    expect(out.some(c => c.includes("since the last test run"))).toBe(false);
  });
});

describe("findings said as the file is written", () => {
  it("names a default-only export in the write's result, at most twice", async () => {
    // Round 8's js-lru: a default export, fifteen minutes on its own failing tests, no review.
    const { registry } = workspace({ initial: "", passesWhen: () => true });
    const requests: any[] = [];
    const bad = "export default class LRUCache {}\n";
    const script: ModelResponse[] = [write("w1", "src/lru.js", bad), write("w2", "src/lru.js", bad + "// again\n"), write("w3", "src/lru.js", bad + "// and again\n"), { text: "Done." }, { text: "Done." }];
    const model = new ScriptedModel(script);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };

    await run(model, registry, "Implement `src/lru.js` exporting a class `LRUCache` (ES module).");

    const results = requests.at(-1).messages.filter((m: any) => m.role === "tool").map((m: any) => m.content as string);
    const noticed = results.filter(c => c.includes("COMU checked this file against the request and found:"));
    expect(noticed).toHaveLength(2);
    expect(noticed[0]).toMatch(/src\/lru\.js exports `LRUCache` only as its default/);
  });
  it("names an entry point the write took away", async () => {
    // fresh2's py-logsum: an edit dropped `if __name__ == "__main__"`, and sixty calls went on finding why nothing printed.
    const guarded = 'import sys\n\ndef main():\n    print("hi")\n\n\nif __name__ == "__main__":\n    sys.exit(main())\n';
    const { registry } = workspace({ initial: guarded, passesWhen: () => true });
    const requests: any[] = [];
    const model = new ScriptedModel([write("w1", "logsum/__main__.py", 'import sys\n\ndef main():\n    print("hi")\n'), { text: "Done." }, { text: "Done." }]);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };

    await run(model, registry, "Add a --top option to `python -m logsum`.");

    const results = requests.at(-1).messages.filter((m: any) => m.role === "tool").map((m: any) => m.content as string);
    expect(results.some(c => c.includes('logsum/__main__.py has lost its `if __name__ == "__main__":` block'))).toBe(true);
  });
});

describe("tests that passed before and fail now", () => {
  it("are named with what changed since the better run, in the latest run's result", async () => {
    // Round 9's js-lru: down to 3 failing tests, one edit broke 5 more, ten more minutes of rewrites.
    const { registry } = workspace({ initial: "", passesWhen: () => true });
    const tap: Record<string, string> = {
      v1: "ok 1 - stores\nnot ok 2 - expires\nnot ok 3 - orders keys\n# tests 3",
      v2: "ok 1 - stores\nok 2 - expires\nnot ok 3 - orders keys\n# tests 3",
      v3: "not ok 1 - stores\nok 2 - expires\nnot ok 3 - orders keys\n# tests 3"
    };
    registry.register({
      name: "execute_command",
      description: "run",
      capabilities: ["execute"],
      inputSchema: {},
      execute: async () => {
        const { content } = (await registry.get("read_file").execute({}, {} as any)) as { content: string };
        return { exitCode: 1, stdout: tap[content.trim()] ?? "", stderr: "" };
      }
    });
    const npmTest: ModelResponse = { text: "", toolCalls: [{ id: "", name: "execute_command", arguments: { command: "npm test" } }] };
    const call = (id: string): ModelResponse => ({ ...npmTest, toolCalls: [{ ...npmTest.toolCalls![0], id }] });
    const requests: any[] = [];
    const model = new ScriptedModel([
      write("w1", "src/lru.js", "v1\n"),
      call("t1"),
      write("w2", "src/lru.js", "v2\n"),
      call("t2"),
      write("w3", "src/lru.js", "v3\n"),
      call("t3"),
      call("t4"),
      { text: "Done." },
      { text: "Done." }
    ]);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };

    await run(model, registry, "Implement `src/lru.js`.");

    const results = requests.at(-1).messages.filter((m: any) => m.role === "tool").map((m: any) => m.content as string);
    const latest = results.at(-1) as string;
    expect(latest).toContain("COMU compared this with an earlier run of `npm test` that had fewer failures.");
    expect(latest).toContain("This test passed then and fails now:\n- stores");
    expect(latest).toMatch(/-v2\n\+v3/);
    // The run that only fixed a test says nothing, and the repeated run's earlier result is elided.
    expect(results[3]).not.toContain("COMU compared");
    expect(results.filter(c => c.includes("COMU compared"))).toHaveLength(1);
  });
});

describe("a test that no change makes pass", () => {
  it("is named after four runs with the code changed between them", async () => {
    // Round 10's js-lru: its own test expected an eviction from a cache not yet full, and failed nineteen times.
    const { registry } = workspace({ initial: "", passesWhen: () => true });
    registry.register({
      name: "execute_command",
      description: "run",
      capabilities: ["execute"],
      inputSchema: {},
      execute: async () => ({ exitCode: 1, stdout: "ok 1 - stores\nnot ok 2 - does not change recency\n# tests 2", stderr: "" })
    });
    const runTests = (id: string): ModelResponse => ({ text: "", toolCalls: [{ id, name: "execute_command", arguments: { command: "node --test" } }] });
    const requests: any[] = [];
    const model = new ScriptedModel([
      write("w1", "src/lru.js", "v1\n"), runTests("t1"),
      write("w2", "src/lru.js", "v2\n"), runTests("t2"),
      write("w3", "src/lru.js", "v3\n"), runTests("t3"),
      write("w4", "src/lru.js", "v4\n"), runTests("t4"),
      { text: "Done." }
    ]);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };

    await run(model, registry, "Implement `src/lru.js`.");

    const results = requests.at(-1).messages.filter((m: any) => m.role === "tool").map((m: any) => m.content as string);
    expect(results.at(-1)).toContain("This test has failed in each of your last 4 runs of `node --test`, with the code changed between them, and never passed:\n- does not change recency");
    expect(results.filter(c => c.includes("never passed"))).toHaveLength(1);
  });
});

describe("a test written in the task that the code is rewritten against", () => {
  it("is pointed at once the latest changes all went to the code", async () => {
    // Round 12's js-lru: seven rewrites of src/lru.js; the tests that failed were wrong, and never changed.
    const files = new Map<string, string>();
    const registry = new ToolRegistry();
    registry.register({
      name: "write_file",
      description: "write",
      capabilities: ["write"],
      inputSchema: {},
      execute: async (args: any) => {
        files.set(args.path, args.content);
        return { status: "ok" };
      }
    });
    registry.register({
      name: "read_file",
      description: "read",
      capabilities: ["read"],
      inputSchema: {},
      execute: async (args: any) => {
        const content = files.get(args.path);
        if (content === undefined) throw new Error("ENOENT");
        return { content, hash: `h-${content.length}` };
      }
    });
    registry.register({
      name: "execute_command",
      description: "run",
      capabilities: ["execute"],
      inputSchema: {},
      execute: async () => ({ exitCode: 1, stdout: "ok 1 - stores\nnot ok 2 - orders keys\n# tests 2", stderr: "" })
    });
    const runTests = (id: string): ModelResponse => ({ text: "", toolCalls: [{ id, name: "execute_command", arguments: { command: "node --test" } }] });
    const requests: any[] = [];
    const model = new ScriptedModel([
      write("w1", "src/lru.js", "v1\n"), write("t1", "test/lru.test.js", "t1\n"), runTests("r1"),
      write("t2", "test/lru.test.js", "t2\n"), runTests("r2"),
      write("w2", "src/lru.js", "v2\n"), runTests("r3"),
      write("w3", "src/lru.js", "v3\n"), runTests("r4"),
      write("w4", "src/lru.js", "v4\n"), runTests("r5"),
      { text: "Done." }
    ]);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };

    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    await orchestrator.run({
      taskId: "t-own-tests",
      workspaceRoot: "/fake",
      mode: "AGENT",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: "Implement `src/lru.js` and write tests for it.",
      limits: { maxSteps: 20, maxToolCalls: 20, maxExecutionTimeMs: 10000 },
      onEvent: () => {}
    });

    const results = requests.at(-1).messages.filter((m: any) => m.role === "tool").map((m: any) => m.content as string);
    const stuck = results.filter(c => c.includes("never passed"));
    // Stuck from the fourth run on; the test file was still among the latest changes then.
    expect(stuck.length).toBeGreaterThanOrEqual(1);
    expect(results.at(-1)).toContain("Your last 3 changes went to `src/lru.js` and not to `test/lru.test.js`. That test file was written in this task");
    expect(results.filter(c => c.includes("Your last 3 changes"))).toHaveLength(1);
  });
});

describe("output that does not fit the format the request gives", () => {
  it("is named in the command's result, each line at most twice", async () => {
    // Round 11's js-cli-flag: `would delete would delete old.txt`, seen four times, reported as working.
    const { registry } = workspace({ initial: "", passesWhen: () => true });
    registry.register({
      name: "execute_command",
      description: "run",
      capabilities: ["execute"],
      inputSchema: {},
      execute: async () => ({ exitCode: 0, stdout: "would delete would delete old.txt\n1 files would be deleted", stderr: "" })
    });
    const dryRun = (id: string): ModelResponse => ({ text: "", toolCalls: [{ id, name: "execute_command", arguments: { command: `node bin/cleanup.js dir${id} --days 1 --dry-run` } }] });
    const requests: any[] = [];
    const model = new ScriptedModel([write("w1", "bin/cleanup.js", "x\n"), dryRun("1"), dryRun("2"), dryRun("3"), { text: "Done." }, { text: "Done." }]);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };

    await run(model, registry, "Add a `--dry-run` option. With it, it prints `would delete <path>` for each file, then `<N> files would be deleted`.");

    const results = requests.at(-1).messages.filter((m: any) => m.role === "tool").map((m: any) => m.content as string);
    const noted = results.filter(c => c.includes("- `would delete would delete old.txt` does not fit `would delete <path>`"));
    expect(noted).toHaveLength(2);
  });

  it("is named in the review when no command printed it at all", async () => {
    // Round 13's js-cli-flag: each dry run came after a normal run had deleted the files, so it
    // printed only `0 files would be deleted`, and the broken `would delete <path>` lines never showed.
    const { registry } = workspace({ initial: "", passesWhen: () => true });
    registry.register({
      name: "execute_command",
      description: "run",
      capabilities: ["execute"],
      inputSchema: {},
      execute: async () => ({ exitCode: 0, stdout: "0 files would be deleted", stderr: "" })
    });
    const requests: any[] = [];
    const model = new ScriptedModel([
      write("w1", "bin/cleanup.js", "x\n"),
      { text: "", toolCalls: [{ id: "c1", name: "execute_command", arguments: { command: "node bin/cleanup.js dir --days 1 --dry-run" } }] },
      { text: "Done." },
      { text: "Done." }
    ]);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };

    await run(model, registry, "Add a `--dry-run` option. With it, it prints `would delete <path>` for each file (like the normal `deleted <path>` lines), then `<N> files would be deleted`.");

    const review = requests.at(-1).messages.find((m: any) => m.role === "user" && String(m.content).includes("no command you ran in this task printed"));
    expect(review?.content).toContain("The request says the output has lines like `would delete <path>`, and no command you ran in this task printed such a line.");
    expect(review?.content).not.toContain("`<N> files would be deleted`, and no command");
  });
});

describe("a model that cannot stop inspecting its finished work", () => {
  it("is told after twelve calls that change nothing, and loses its tools after twenty-four", async () => {
    // js-async on the benchmark: the fix was in by the thirteenth call, then the model ran the
    // tests and looked at the diff thirty-eight more times until the task's time ran out.
    const { registry } = workspace({ initial: "missing", passesWhen: content => content === "right" });
    const requests: any[] = [];
    let n = 0;
    const model: ModelProvider = {
      id: "inspector",
      name: "Inspector",
      getCapabilities: () => ({ toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 128000 }),
      generate: async (req: ModelRequest) => {
        requests.push(JSON.parse(JSON.stringify(req)));
        n++;
        if (n === 1) return write("w1", "src/calc.ts", "right");
        if (!req.tools?.length) return { text: "Implemented calc in src/calc.ts; the tests pass." };
        return { text: "", toolCalls: [{ id: `r${n}`, name: "read_file", arguments: { path: "src/calc.ts" } }] };
      }
    } as any;

    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    const result = await orchestrator.run({
      taskId: "t-stall",
      workspaceRoot: "/fake",
      mode: "AGENT",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: "Implement calculator in src/calc.ts",
      limits: { maxSteps: 60, maxToolCalls: 60, maxExecutionTimeMs: 15000 },
      onEvent: () => {}
    });

    const toolResults = requests.flatMap(r => r.messages).filter((m: any) => m.role === "tool").map((m: any) => m.content as string);
    expect(toolResults.some(c => c.includes("You have made 12 tool calls since your last change"))).toBe(true);
    expect(toolResults.some(c => c.includes("tools are no longer available for this task"))).toBe(true);
    const withdrawnAt = requests.findIndex(r => !r.tools?.length);
    expect(withdrawnAt).toBeGreaterThan(20);
    expect(withdrawnAt).toBeLessThan(30);
    expect(result.status).toBe("completed");
  }, 20_000);
});

describe("a function the request names, changed and called by no test", () => {
  // The held-out py-dates: next_billing_date gained "if the date is today, take the next one",
  // checked with prints; the project's two tests never called it, and the model added none.
  const prompt = "`next_billing_date` must give the same dates as the schedule. Fix it.";
  const before = "def next_billing_date(start, today):\n    return start\n";
  const after = "def next_billing_date(start, today):\n    if start == today:\n        return today\n    return start\n";
  const reviewOf = async (tests: Record<string, string>, extra: ModelResponse[] = []) => {
    const files = new Map<string, string>([["billing/schedule.py", before], ...Object.entries(tests)]);
    const registry = new ToolRegistry();
    registry.register({
      name: "write_file",
      description: "write",
      capabilities: ["write"],
      inputSchema: {},
      execute: async (args: any) => (files.set(args.path, args.content), { status: "ok" })
    });
    registry.register({ name: "read_file", description: "read", capabilities: ["read"], inputSchema: {}, execute: async (args: any) => ({ content: files.get(args.path) ?? "", hash: "h" }) });
    registry.register({ name: "find_files", description: "find", capabilities: ["read"], inputSchema: {}, execute: async () => ({ files: [...files.keys()], truncated: false }) });
    const requests: any[] = [];
    const model = new ScriptedModel([write("w1", "billing/schedule.py", after), ...extra, { text: "Done." }, { text: "Checked." }]);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };
    await run(model, registry, prompt);
    return requests.map(r => r.messages.at(-1).content as string).find(c => c.startsWith("Before this is handed over")) ?? "";
  };

  it("is named in the review when the project's tests never call it", async () => {
    const review = await reviewOf({ "tests/test_schedule.py": "from billing.schedule import billing_dates\n" });
    expect(review).toContain("The request names `next_billing_date`, and your change rewrote it in `billing/schedule.py`, but no test calls it");
  });

  it("is not named when a test calls it, one the model wrote included", async () => {
    const tested = await reviewOf({ "tests/test_schedule.py": "from billing.schedule import next_billing_date\n" });
    expect(tested).toContain("Before this is handed over");
    expect(tested).not.toContain("no test calls it");
    const own = await reviewOf({ "tests/test_schedule.py": "x = 1\n" }, [write("w2", "tests/test_next.py", "from billing.schedule import next_billing_date\n")]);
    expect(own).toContain("Before this is handed over");
    expect(own).not.toContain("no test calls it");
  });

  it("is not named in a project with no tests", async () => {
    const review = await reviewOf({});
    expect(review).toContain("Before this is handed over");
    expect(review).not.toContain("no test calls it");
  });
});

describe("exact text from the request that the code writes and no test checks", () => {
  it("is named in the review", async () => {
    // The second held-out js-emitter: the tests checked assert.throws(fn, Error), never the message.
    const files = new Map<string, string>([["test/emitter.test.js", "assert.throws(() => e.emit(\"error\"), Error);\n"]]);
    const registry = new ToolRegistry();
    registry.register({ name: "write_file", description: "write", capabilities: ["write"], inputSchema: {}, execute: async (args: any) => (files.set(args.path, args.content), { status: "ok" }) });
    registry.register({ name: "read_file", description: "read", capabilities: ["read"], inputSchema: {}, execute: async (args: any) => ({ content: files.get(args.path) ?? "", hash: "h" }) });
    registry.register({ name: "find_files", description: "find", capabilities: ["read"], inputSchema: {}, execute: async () => ({ files: [...files.keys()], truncated: false }) });
    const requests: any[] = [];
    const model = new ScriptedModel([write("w1", "src/emitter.js", "throw new Error(\"Unhandled error event\");\n"), { text: "Done." }, { text: "Checked." }]);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };
    await run(model, registry, "Otherwise throw an `Error` with the message `Unhandled error event`.");
    const review = requests.map(r => r.messages.at(-1).content as string).find(c => c.startsWith("Before this is handed over")) ?? "";
    expect(review).toContain("The request gives the exact text `Unhandled error event`, and `src/emitter.js` writes it, but no test checks for it.");
  });
});

describe("tests added for a reported problem that pass on the old code", () => {
  // The second held-out js-ndjson: the test for characters split across chunks wrote each one in a
  // single chunk, so it passed on the old code as well, and the fix did not handle a split.
  const setup = async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } = await import("node:fs");
    const { join, dirname } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const root = mkdtempSync(join(tmpdir(), "comu-oldcode-"));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/parse.js"), "old code\n");
    const registry = new ToolRegistry();
    registry.register({
      name: "write_file",
      description: "write",
      capabilities: ["write"],
      inputSchema: {},
      execute: async (args: any) => {
        mkdirSync(dirname(join(root, args.path)), { recursive: true });
        writeFileSync(join(root, args.path), args.content);
        return { status: "ok" };
      }
    });
    registry.register({
      name: "read_file",
      description: "read",
      capabilities: ["read"],
      inputSchema: {},
      execute: async (args: any) => {
        if (!existsSync(join(root, args.path))) throw new Error("ENOENT");
        return { content: readFileSync(join(root, args.path), "utf8"), hash: "h" };
      }
    });
    const ranIn: string[] = [];
    registry.register({
      name: "execute_command",
      description: "run",
      capabilities: ["execute"],
      inputSchema: {},
      // The split-character test passes on either code; the order test only on the new code.
      execute: async (_args: any, context: any) => {
        const where = context.workspace.rootPath as string;
        ranIn.push(where);
        const fixed = readFileSync(join(where, "src/parse.js"), "utf8").includes("new code");
        const stdout = `TAP version 13\nok 1 - decodes a character split across chunks\n${fixed ? "ok" : "not ok"} 2 - keeps records in order\n1..2\n`;
        return { exitCode: fixed ? 0 : 1, stdout, stderr: "" };
      }
    });
    return { root, registry, ranIn, cleanup: () => rmSync(root, { recursive: true, force: true }) };
  };
  const reviewOf = async (prompt: string) => {
    const { root, registry, ranIn, cleanup } = await setup();
    const tests = 'test("decodes a character split across chunks", () => {});\ntest("keeps records in order", () => {});\n';
    const script: ModelResponse[] = [
      write("w1", "src/parse.js", "new code\n"),
      write("w2", "test/parse.test.js", tests),
      { text: "", toolCalls: [{ id: "c1", name: "execute_command", arguments: { command: "node --test" } }] },
      { text: "Done." },
      { text: "Checked." }
    ];
    const requests: any[] = [];
    const model = new ScriptedModel(script);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      return generate(req);
    };
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    await orchestrator.run({
      taskId: "t-oldcode",
      workspaceRoot: root,
      mode: "AGENT",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: prompt,
      // This check alone; the acceptance tests have their own.
      acceptanceTests: false,
      limits: { maxSteps: 12, maxToolCalls: 12, maxExecutionTimeMs: 10000 },
      onEvent: () => {}
    });
    cleanup();
    const review = requests.map(r => r.messages.at(-1).content as string).find(c => c.startsWith("Before this is handed over")) ?? "";
    return { review, ranIn, root };
  };

  it("names a test that passes on the old code, and not one that fails there", async () => {
    const { review, ranIn, root } = await reviewOf("Records come out broken when a character is split across chunks. Fix it.");
    expect(ranIn.length).toBe(2);
    expect(ranIn[1]).not.toBe(root);
    expect(review).toContain("These tests you added passed there too: `decodes a character split across chunks`.");
    expect(review).not.toContain("`keeps records in order`");
  });

  it("runs nothing more for a request that reports nothing broken", async () => {
    const { review, ranIn } = await reviewOf("Add a parser for records split across chunks.");
    expect(ranIn.length).toBe(1);
    expect(review).toContain("Before this is handed over");
    expect(review).not.toContain("passed there too");
  });
});

describe("acceptance tests written from the request alone", () => {
  // Fresh run 1's js-queue: the model's test checked that a task throwing at once rejects its add,
  // not that the queue went on after it, and the slot it held was never freed.
  const run = async (opts: { acceptance?: boolean; answer?: string } = {}) => {
    const { ACCEPTANCE_SYSTEM_PROMPT } = await import("../src/acceptance.js");
    const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } = await import("node:fs");
    const { join, dirname } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const root = mkdtempSync(join(tmpdir(), "comu-acceptance-"));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/queue.js"), "old code\n");
    const registry = new ToolRegistry();
    registry.register({
      name: "write_file",
      description: "write",
      capabilities: ["write"],
      inputSchema: {},
      execute: async (args: any) => {
        mkdirSync(dirname(join(root, args.path)), { recursive: true });
        writeFileSync(join(root, args.path), args.content);
        return { status: "ok" };
      }
    });
    registry.register({
      name: "read_file",
      description: "read",
      capabilities: ["read"],
      inputSchema: {},
      execute: async (args: any) => {
        if (!existsSync(join(root, args.path))) throw new Error("ENOENT");
        return { content: readFileSync(join(root, args.path), "utf8"), hash: "h" };
      }
    });
    const ran: Array<{ where: string; command: string }> = [];
    registry.register({
      name: "execute_command",
      description: "run",
      capabilities: ["execute"],
      inputSchema: {},
      // The model's own file passes; the acceptance file, where it exists, fails one of its two tests.
      execute: async (args: any, context: any) => {
        const where = context.workspace.rootPath as string;
        ran.push({ where, command: args.command });
        const acceptance = args.command.includes("comu-acceptance") && existsSync(join(where, "test/queue.comu-acceptance.test.js"));
        const stdout = acceptance
          ? "TAP version 13\nok 1 - resolves with what the task returns\nnot ok 2 - a task that throws at once rejects, and the queue goes on\n  ---\n  error: 'test timed out after 30000ms'\n  ...\n1..2\n"
          : "TAP version 13\nok 1 - rejects when a task throws\n1..1\n";
        return { exitCode: acceptance ? 1 : 0, stdout, stderr: "" };
      }
    });
    const tests = 'test("rejects when a task throws", () => {});\n';
    const script: ModelResponse[] = [
      write("w1", "src/queue.js", "new code\n"),
      write("w2", "test/queue.test.js", tests),
      { text: "", toolCalls: [{ id: "c1", name: "execute_command", arguments: { command: "node --test test/queue.test.js" } }] },
      { text: "Done." },
      { text: "Checked." }
    ];
    const answer =
      opts.answer ??
      '```js\ntest("resolves with what the task returns", async () => {});\ntest("a task that throws at once rejects, and the queue goes on", async () => {\n  await q.add(() => { throw new Error("now"); });\n});\n```';
    const requests: any[] = [];
    const model = new ScriptedModel(script);
    const generate = model.generate.bind(model);
    model.generate = async req => {
      requests.push(JSON.parse(JSON.stringify(req)));
      if (req.systemPrompt === ACCEPTANCE_SYSTEM_PROMPT) return { text: answer, usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } };
      return generate(req);
    };
    const events: any[] = [];
    const orchestrator = new AgentOrchestrator(model, registry, new ToolExecutor(registry), new ComuDiffEngine());
    await orchestrator.run({
      taskId: "t-acceptance",
      workspaceRoot: root,
      mode: "AGENT",
      autonomy: "auto",
      systemPrompt: "sys",
      userPrompt: "A task that throws before it returns a promise should reject its add, and the queue should go on.",
      limits: { maxSteps: 12, maxToolCalls: 12, maxExecutionTimeMs: 10000 },
      ...(opts.acceptance === false ? { acceptanceTests: false } : {}),
      onEvent: e => events.push(e)
    });
    const leftInWorkspace = existsSync(join(root, "test/queue.comu-acceptance.test.js"));
    rmSync(root, { recursive: true, force: true });
    const review = requests.map(r => r.messages.at(-1)?.content as string).find(c => typeof c === "string" && c.startsWith("Before this is handed over")) ?? "";
    const asked = requests.filter(r => r.systemPrompt === ACCEPTANCE_SYSTEM_PROMPT);
    return { review, ran, root, asked, events, leftInWorkspace };
  };

  it("asks for tests from the request, runs them in a copy and names the one that failed", async () => {
    const { review, ran, root, asked, events, leftInWorkspace } = await run();
    expect(asked).toHaveLength(1);
    expect(asked[0].tools).toEqual([]);
    expect(asked[0].maxTokens).toBe(10_000);
    expect(asked[0].prompt).toContain("the queue should go on");
    expect(asked[0].prompt).toContain("`test/queue.test.js`:");
    expect(ran).toHaveLength(2);
    expect(ran[1].where).not.toBe(root);
    expect(ran[1].command).toBe("node --test test/queue.comu-acceptance.test.js");
    expect(review).toContain("1 of 2 passed; these failed:");
    expect(review).toContain("`a task that throws at once rejects, and the queue goes on`:");
    expect(review).toContain("test timed out after 30000ms");
    expect(leftInWorkspace).toBe(false);
    // Its tokens are counted like any request's, on a channel the interface never shows as the reply.
    const succeeded = events.filter(e => e.type === "model_request.succeeded" && e.subagentId === "acceptance-tests");
    expect(succeeded).toHaveLength(1);
    expect(succeeded[0].usage.totalTokens).toBe(15);
  });

  it("does nothing when a host turns it off, and the review goes on when the answer has no file", async () => {
    const off = await run({ acceptance: false });
    expect(off.asked).toHaveLength(0);
    expect(off.ran).toHaveLength(1);
    expect(off.review).toContain("Before this is handed over");
    const noFile = await run({ answer: "I cannot write tests for this." });
    // Asked once more, with what went wrong, and then left alone.
    expect(noFile.asked).toHaveLength(2);
    expect(noFile.asked[1].messages.at(-1).content).toContain("Your answer had no test file in it");
    expect(noFile.ran).toHaveLength(1);
    expect(noFile.review).toContain("Before this is handed over");
    expect(noFile.review).not.toContain("passed; these failed");
  });
});
