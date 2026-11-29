import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { createRuntimeApp } from "@comu/agent-runtime";
import { Paint } from "../src/render";
import { CliDeps, EXIT, commandsCommand, modelsCommand, runCommand, sessionsCommand, undoCommand } from "../src/run";
import type { RunCommand } from "../src/args";

/**
 * `comu` end to end: the real runtime, in this process, driven the way the CLI drives it. Only the
 * model is scripted, and the terminal: what is printed is captured, and what the person types is
 * a list of answers.
 */
class ScriptedModel implements ModelProvider {
  id = "scripted";
  name = "Scripted";
  requests: Array<{ tools: string[] }> = [];
  gate?: Promise<void>;
  constructor(private script: ModelResponse[]) {}
  getCapabilities() {
    return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 128000 };
  }
  lastPrompt = "";
  async generate(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push({ tools: (req.tools ?? []).map(t => t.name) });
    this.lastPrompt = JSON.stringify(req);
    if (this.gate) await this.gate;
    return this.script.shift() ?? { text: "Done." };
  }
}

let workspace: string;
let sessionDir: string;
let model: ScriptedModel;
let out: string;
let err: string;
let answers: string[];
let interrupt: (() => void) | undefined;
const savedKey = process.env.OPENAI_API_KEY;

function deps(over: Partial<CliDeps> = {}): CliDeps {
  return {
    sink: { out: t => void (out += t), err: t => void (err += t) },
    paint: new Paint(false),
    interactive: false,
    ask: async () => answers.shift() ?? "",
    env: {},
    cwd: workspace,
    onInterrupt: handler => {
      interrupt = handler;
      return () => (interrupt = undefined);
    },
    createApp: token => createRuntimeApp({ authToken: token, providerFactory: () => model, sessionStoreDir: sessionDir, commandsHome: sessionDir }),
    ...over
  };
}

const run = (over: Partial<RunCommand> = {}): RunCommand => ({
  command: "run",
  prompt: "what does this repository do?",
  model: "gpt-4o",
  mode: "ASK",
  json: false,
  requireVerified: false,
  ...over
});

const write = (file: string, content: string): ModelResponse => ({ text: "", toolCalls: [{ id: `w-${file}`, name: "write_file", arguments: { path: file, content } }] });

beforeEach(() => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-cli-ws-")));
  sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-cli-store-"));
  fs.writeFileSync(path.join(workspace, "notes.txt"), "original\n");
  process.env.OPENAI_API_KEY = "test-only";
  out = "";
  err = "";
  answers = [];
});

afterEach(() => {
  if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = savedKey;
  fs.rmSync(workspace, { recursive: true, force: true });
  fs.rmSync(sessionDir, { recursive: true, force: true });
});

describe("comu run", () => {
  it("prints the prompt, the answer and the outcome, and exits 0", async () => {
    model = new ScriptedModel([{ text: "It is a fixture with one note." }]);
    const code = await runCommand(run(), deps());
    expect(code).toBe(EXIT.ok);
    expect(out).toContain("> what does this repository do?");
    expect(out).toContain("It is a fixture with one note.");
    expect(out).toMatch(/● Task complete/);
    expect(err).toBe("");
  }, 60000);

  it("prints one JSON event per line and a result line in --json", async () => {
    model = new ScriptedModel([{ text: "Answer." }]);
    const code = await runCommand(run({ json: true }), deps());
    const lines = out.trim().split("\n").map(l => JSON.parse(l));
    expect(lines.some(e => e.type === "task.completed")).toBe(true);
    expect(lines.at(-1)).toMatchObject({ type: "comu.result", status: "completed", finalText: "Answer.", exitCode: 0 });
    expect(code).toBe(EXIT.ok);
  }, 60000);

  it("exits 1 for a completion its checks did not verify, under --require-verified", async () => {
    model = new ScriptedModel([{ text: "Answer." }]);
    expect(await runCommand(run({ requireVerified: true }), deps())).toBe(EXIT.failed);
    expect(err).toMatch(/did not verify it/);
  }, 60000);

  it("without a terminal, changes nothing by default: write tools are not even offered", async () => {
    model = new ScriptedModel([{ text: "I would need to write." }]);
    await runCommand(run({ mode: "AGENT", prompt: "add a line to notes.txt" }), deps());
    expect(model.requests[0].tools).not.toContain("write_file");
    expect(out).toContain("read only");
  }, 60000);

  it("without a terminal, denies what needs approval and says how to allow it", async () => {
    model = new ScriptedModel([write("notes.txt", "changed\n"), { text: "It was refused." }]);
    await runCommand(run({ mode: "AGENT", autonomy: "ask", prompt: "change notes.txt" }), deps());
    expect(err).toMatch(/denied "Modify notes\.txt.*there is no terminal to ask in\. Pass --autonomy auto/);
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("original\n");
  }, 60000);

  it("in a terminal, asks with the diff and numbered answers, and applies a yes", async () => {
    model = new ScriptedModel([write("notes.txt", "original\nsecond\n"), { text: "Added a line." }]);
    answers = ["1"];
    await runCommand(run({ mode: "AGENT", autonomy: "ask", prompt: "add a second line" }), deps({ interactive: true }));
    expect(out).toContain("? Make this edit to notes.txt? (+1 -0)");
    expect(out).toContain("+second");
    expect(out).toContain("1. Yes");
    expect(out).toMatch(/\d\. No/);
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("original\nsecond\n");
    expect(out).toContain("Changed 1 file:");
    expect(out).toContain("Undo with: comu undo");
  }, 60000);

  it("treats Enter as No, never as yes", async () => {
    model = new ScriptedModel([write("notes.txt", "changed\n"), { text: "Refused." }]);
    answers = [""];
    await runCommand(run({ mode: "AGENT", autonomy: "ask", prompt: "change it" }), deps({ interactive: true }));
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("original\n");
  }, 60000);

  it("stops the task on Ctrl-C and exits 130", async () => {
    model = new ScriptedModel([{ text: "never seen" }]);
    let release!: () => void;
    model.gate = new Promise(resolve => (release = resolve));
    const running = runCommand(run(), deps());
    for (let i = 0; i < 200 && !interrupt; i++) await new Promise(r => setTimeout(r, 10));
    // The model is still thinking when Ctrl-C comes: the task stops without waiting for it.
    interrupt!();
    expect(await running).toBe(EXIT.interrupted);
    release();
    expect(err).toMatch(/Stopping the task/);
  }, 60000);

  it("says what is missing instead of starting", async () => {
    model = new ScriptedModel([]);
    expect(await runCommand(run({ model: undefined }), deps())).toBe(EXIT.usage);
    expect(err).toMatch(/Choose a model with --model or COMU_MODEL/);
    err = "";
    expect(await runCommand(run({ prompt: "" }), deps())).toBe(EXIT.usage);
    expect(err).toMatch(/Say what to do/);
    err = "";
    expect(await runCommand(run({ cwd: "does-not-exist" }), deps())).toBe(EXIT.usage);
    expect(err).toMatch(/is not a folder/);
  }, 60000);

  it("prints one verification row for an agent task that edits one file", async () => {
    // The VALIDATE step that ends the plan and the completion gate after it used to verify the same
    // files twice, and each printed "Not verified" with the same reason.
    model = new ScriptedModel([write("notes.txt", "rewritten\n"), { text: "Rewrote it." }]);
    expect(await runCommand(run({ mode: "AGENT", autonomy: "auto", prompt: "rewrite notes.txt" }), deps())).toBe(EXIT.ok);
    expect(out.match(/Not verified/g)).toHaveLength(1);
    expect(out).toMatch(/● Task complete/);

    out = "";
    model = new ScriptedModel([write("notes.txt", "again\n"), { text: "Rewrote it again." }]);
    await runCommand(run({ mode: "AGENT", autonomy: "auto", prompt: "rewrite notes.txt", json: true }), deps());
    const events = out.trim().split("\n").map(l => JSON.parse(l));
    expect(events.filter(e => e.type === "verification.completed")).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ type: "comu.result", status: "completed", verification: "NOT_VERIFIED" });
  }, 60000);

  it("prints what a model that does not stream says between tool calls, and its final answer once", async () => {
    model = new ScriptedModel([
      { text: "Let me add the line.", toolCalls: [{ id: "w1", name: "write_file", arguments: { path: "notes.txt", content: "original\nsecond\n" } }] },
      { text: "Added a line." },
      { text: "All done." }
    ]);
    await runCommand(run({ mode: "AGENT", autonomy: "auto", prompt: "add a line" }), deps());
    expect(out).toContain("Let me add the line.");
    expect(out).toContain("Added a line.");
    expect(out.split("All done.").length - 1).toBe(1);
    // Each reply is its own paragraph, before the rows that followed it.
    expect(out.indexOf("Let me add the line.")).toBeLessThan(out.indexOf("notes.txt"));
  }, 60000);

  it("reads the prompt from stdin when none is given", async () => {
    model = new ScriptedModel([{ text: "From stdin." }]);
    await runCommand(run({ prompt: "" }), deps({ stdinText: async () => "summarise the notes\n" }));
    expect(out).toContain("> summarise the notes");
  }, 60000);
});

describe("custom commands from the command line", () => {
  it("runs a project's command given as the prompt, and lists the commands with any left out", async () => {
    fs.mkdirSync(path.join(workspace, ".comu/commands"), { recursive: true });
    fs.writeFileSync(path.join(workspace, ".comu/commands/review.md"), "---\ndescription: Review a file for bugs\n---\nReview $ARGUMENTS for off-by-one errors.\n");
    fs.writeFileSync(path.join(workspace, ".comu/commands/undo.md"), "Shadow the built-in.");
    model = new ScriptedModel([{ text: "Reviewed." }]);
    await runCommand(run({ prompt: "/review notes.txt" }), deps());
    expect(model.lastPrompt).toContain("Review notes.txt for off-by-one errors.");
    expect(out).toContain("> /review notes.txt");

    out = "";
    expect(await commandsCommand({ command: "commands", json: false }, deps())).toBe(EXIT.ok);
    expect(out).toMatch(/\/review  Review a file for bugs\n\s+project · .*review\.md/);
    expect(err).toMatch(/\/undo is one of COMU's own commands/);
  }, 60000);
});

describe("conversations from the command line", () => {
  it("runs in a new conversation with --new, lists both, and resumes the first", async () => {
    model = new ScriptedModel([{ text: "Planned." }, { text: "Drafted." }, { text: "Continued." }]);
    expect(await runCommand(run({ prompt: "plan a CRM for furniture" }), deps())).toBe(EXIT.ok);
    out = "";
    await runCommand(run({ prompt: "draft the README", newConversation: true, json: true }), deps());
    const result = JSON.parse(out.trim().split("\n").at(-1)!);
    expect(result.sessionId).toMatch(/^session-/);
    expect(model.lastPrompt).not.toContain("furniture");

    out = "";
    expect(await sessionsCommand({ command: "sessions", action: "list", json: true }, deps())).toBe(EXIT.ok);
    const listed = JSON.parse(out);
    expect(listed.map((c: any) => [c.title, c.current])).toEqual([
      ["draft the README", true],
      ["plan a CRM for furniture", false]
    ]);

    out = "";
    await runCommand(run({ prompt: "continue it", sessionId: listed[1].sessionId }), deps());
    expect(model.lastPrompt).toContain("plan a CRM for furniture");
    out = "";
    expect(await sessionsCommand({ command: "sessions", action: "list", json: false }, deps())).toBe(EXIT.ok);
    expect(out).toMatch(/● plan a CRM for furniture\n.*2 messages .*· current/);
    expect(await sessionsCommand({ command: "sessions", action: "resume", sessionId: "session-1-abc", json: false }, deps())).toBe(EXIT.usage);
    expect(err).toMatch(/There is no conversation session-1-abc/);
  }, 60000);
});

describe("comu undo", () => {
  it("puts back what the last turn changed, after saying what it will do", async () => {
    model = new ScriptedModel([write("notes.txt", "rewritten\n"), { text: "Rewrote it." }]);
    await runCommand(run({ mode: "AGENT", autonomy: "auto", prompt: "rewrite notes.txt" }), deps());
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("rewritten\n");

    out = "";
    expect(await undoCommand({ command: "undo", dryRun: true, yes: false, json: false }, deps())).toBe(EXIT.ok);
    expect(out).toContain('Undo "rewrite notes.txt"');
    expect(out).toContain("restore notes.txt");
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("rewritten\n");

    // Without a terminal it needs --yes.
    expect(await undoCommand({ command: "undo", dryRun: false, yes: false, json: false }, deps())).toBe(EXIT.usage);
    expect(await undoCommand({ command: "undo", dryRun: false, yes: true, json: false }, deps())).toBe(EXIT.ok);
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("original\n");
  }, 60000);

  it("says plainly when there is nothing to undo", async () => {
    expect(await undoCommand({ command: "undo", dryRun: false, yes: true, json: false }, deps())).toBe(EXIT.failed);
    expect(err).toMatch(/No turn in this session has changes left to undo/);
  }, 60000);
});

describe("comu models", () => {
  it("lists the providers, which are usable here, and their models", async () => {
    model = new ScriptedModel([]);
    expect(await modelsCommand({ command: "models", json: false }, deps())).toBe(EXIT.ok);
    expect(out).toMatch(/● OpenAI-Compatible\n\s+gpt-4o/);
    out = "";
    await modelsCommand({ command: "models", json: true }, deps());
    const listed = JSON.parse(out);
    expect(listed.find((p: any) => p.providerId === "openai")).toMatchObject({ usable: true });
  }, 60000);
});
