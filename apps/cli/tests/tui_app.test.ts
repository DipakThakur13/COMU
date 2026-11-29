import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { createRuntimeApp } from "@comu/agent-runtime";
import { Paint } from "../src/render";
import { CliDeps, EXIT } from "../src/run";
import { TuiApp, type Terminal, type TuiOptions } from "../src/tui/app";

/**
 * The full-screen session end to end: the real runtime in this process, a terminal that records
 * what is drawn and types what a person would, and a scripted model. What a test reads is the
 * screen as text, exactly what a person would see.
 */
class ScriptedModel implements ModelProvider {
  id = "scripted";
  name = "Scripted";
  gate?: Promise<void>;
  calls = 0;
  constructor(private script: ModelResponse[]) {}
  getCapabilities() {
    return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 128000 };
  }
  lastPrompt = "";
  async generate(req: ModelRequest): Promise<ModelResponse> {
    this.calls++;
    this.lastPrompt = JSON.stringify(req);
    if (this.gate) await this.gate;
    return this.script.shift() ?? { text: "Done." };
  }
}

class FakeTerminal implements Terminal {
  output = "";
  raw = false;
  private data: Array<(d: string) => void> = [];
  constructor(private width = 100, private height = 32) {}
  columns = () => this.width;
  rows = () => this.height;
  write(d: string) {
    this.output += d;
  }
  onData(handler: (d: string) => void) {
    this.data.push(handler);
    return () => void (this.data = this.data.filter(h => h !== handler));
  }
  onResize() {
    return () => {};
  }
  setRawMode(on: boolean) {
    this.raw = on;
  }
  type(text: string) {
    for (const handler of this.data) handler(text);
  }
}

const KEYS = { enter: "\r", esc: "\u001b", backtab: "\u001b[Z", ctrlC: "\u0003", ctrlD: "\u0004", up: "\u001b[A" };

let home: string;
let workspace: string;
let sessionDir: string;
let dataDir: string;
let model: ScriptedModel;
const savedKey = process.env.OPENAI_API_KEY;

function deps(): CliDeps {
  return {
    sink: { out: () => {}, err: () => {} },
    paint: new Paint(false),
    interactive: true,
    ask: async () => "",
    env: { HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") },
    cwd: workspace,
    dataDir,
    sessionStoreDir: sessionDir,
    createApp: token => createRuntimeApp({ authToken: token, providerFactory: () => model, sessionStoreDir: sessionDir, commandsHome: home })
  };
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Each wait below is for what the screen shows, bounded at 20 s; a test may make a dozen of them,
// so its own limit leaves room for a slow moment in a full parallel run.

/** Opens a session; returns the app, its terminal, and what run() resolves with. */
async function open(options: Partial<TuiOptions> = {}) {
  const term = new FakeTerminal();
  const app = new TuiApp({ model: "gpt-4o", mode: "ASK", noMcp: true, ...options }, deps(), term, new Paint(false));
  const exit = app.run();
  await screenShows(app, "enter send");
  return { app, term, exit };
}

async function screenShows(app: TuiApp, text: string | RegExp, timeout = 20000): Promise<string> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const screen = app.screenText();
    if (typeof text === "string" ? screen.includes(text) : text.test(screen)) return screen;
    if (Date.now() > deadline) throw new Error(`The screen never showed ${text}. It shows:\n${screen}`);
    await sleep(15);
  }
}

/** Answers the choice on screen once keys reach it (a key typed as it appears answers nothing). */
async function choose(app: TuiApp, term: FakeTerminal, question: string | RegExp, key: string) {
  await screenShows(app, question);
  await sleep(350);
  term.type(key);
}

const write = (file: string, content: string): ModelResponse => ({ text: "", toolCalls: [{ id: `w-${file}-${Math.random()}`, name: "write_file", arguments: { path: file, content } }] });

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-tui-home-")));
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-tui-ws-")));
  sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-tui-store-"));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-tui-data-"));
  fs.writeFileSync(path.join(workspace, "notes.txt"), "original\n");
  process.env.OPENAI_API_KEY = "test-only";
});

afterEach(() => {
  if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = savedKey;
  for (const dir of [home, workspace, sessionDir, dataDir]) fs.rmSync(dir, { recursive: true, force: true });
});

describe("the full-screen session", () => {
  it("takes the terminal, runs a turn from what is typed, and gives the terminal back on /quit", async () => {
    model = new ScriptedModel([{ text: "It is a fixture with one note." }]);
    const { app, term, exit } = await open();
    expect(term.raw).toBe(true);
    expect(term.output.startsWith("\u001b[?1049h\u001b[?2004h")).toBe(true);
    expect(app.screenText()).toMatch(/^comu gpt-4o · ask · ask before edits · sandbox: next task · /);

    term.type("what does this repository do?");
    await screenShows(app, "│ > what does this repository do?");
    term.type(KEYS.enter);
    const screen = await screenShows(app, /● Task complete/);
    expect(screen).toContain("> what does this repository do?");
    expect(screen).toContain("● It is a fixture with one note.");

    term.type("/quit\r");
    expect(await exit).toBe(EXIT.ok);
    expect(term.raw).toBe(false);
    expect(term.output.endsWith("\u001b[?2004l\u001b[?25h\u001b[?1049l")).toBe(true);
  }, 120000);

  it("asks before a change with a choice, and makes it when chosen", async () => {
    model = new ScriptedModel([write("notes.txt", "original\nsecond\n"), { text: "Added a line." }]);
    const { app, term, exit } = await open({ mode: "AGENT", autonomy: "ask" });
    term.type("add a second line\r");
    const asked = await screenShows(app, "Make this edit to notes.txt?");
    expect(asked).toContain("+second");
    expect(asked).toContain("❯ 1. Yes");
    expect(asked).toMatch(/\d\. No/);
    expect(asked).toContain("esc says no");
    await choose(app, term, "Make this edit", "1");
    await screenShows(app, /● Task complete/);
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("original\nsecond\n");
    term.type(KEYS.ctrlD);
    expect(await exit).toBe(EXIT.ok);
  }, 120000);

  it("shows what a model that does not stream says between tool calls", async () => {
    model = new ScriptedModel([
      { text: "Let me add the line.", toolCalls: [{ id: "w1", name: "write_file", arguments: { path: "notes.txt", content: "original\nsecond\n" } }] },
      { text: "Added a line." },
      { text: "All done." }
    ]);
    const { app, term, exit } = await open({ mode: "AGENT", autonomy: "auto" });
    term.type("add a line\r");
    const screen = await screenShows(app, /● Task complete/);
    expect(screen).toContain("● Let me add the line.");
    expect(screen).toContain("● Added a line.");
    expect(screen.split("All done.").length - 1).toBe(1);
    term.type("/quit\r");
    await exit;
  }, 120000);

  it("says no on Esc, and ignores an Enter typed as the question appears", async () => {
    model = new ScriptedModel([write("notes.txt", "changed\n"), { text: "It was refused." }]);
    const { app, term, exit } = await open({ mode: "AGENT", autonomy: "ask" });
    term.type("change notes.txt\r");
    await screenShows(app, "Make this edit to notes.txt?");
    // Typed ahead: the question has only just appeared, so this Enter answers nothing.
    term.type(KEYS.enter);
    await choose(app, term, "Make this edit", KEYS.esc);
    const screen = await screenShows(app, /● Task (complete|failed)/);
    expect(screen).toContain("● Not approved: Modify notes.txt");
    // The question's own row does not stay behind, still waiting.
    expect(screen).not.toContain("Waiting for your decision");
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("original\n");
    term.type("/quit\r");
    await exit;
  }, 120000);

  it("stops the running task on Esc", async () => {
    model = new ScriptedModel([{ text: "never seen" }]);
    let release!: () => void;
    model.gate = new Promise(resolve => (release = resolve));
    const { app, term, exit } = await open();
    term.type("think for a long time\r");
    await screenShows(app, "esc to stop");
    for (let i = 0; i < 400 && model.calls === 0; i++) await sleep(10);
    term.type(KEYS.esc);
    await screenShows(app, /● (Task )?(cancelled|stopped)/i);
    release();
    expect(app.screenText()).not.toContain("never seen");
    term.type("/quit\r");
    await exit;
  }, 120000);

  it("changes the model, mode and autonomy from commands and Shift+Tab, shown in the header", async () => {
    model = new ScriptedModel([]);
    const { app, term, exit } = await open({ model: undefined });
    term.type("hello\r");
    await screenShows(app, "Choose a model first");

    term.type("/model\r");
    await screenShows(app, /OpenAI-Compatible: gpt-4o/);
    term.type("/model gpt-4o\r");
    // The message sent without a model comes back with Up, behind the two commands since.
    term.type(KEYS.up.repeat(3));
    await screenShows(app, "│ > hello");
    term.type(KEYS.ctrlC);
    term.type("/mode plan\r");
    await screenShows(app, /^comu gpt-4o · plan · ask before edits/);
    term.type(KEYS.backtab);
    await screenShows(app, /^comu gpt-4o · plan · edit automatically/);
    term.type(KEYS.backtab);
    await screenShows(app, /^comu gpt-4o · plan · read only/);
    term.type("/autonomy ask\r");
    await screenShows(app, /^comu gpt-4o · plan · ask before edits/);

    term.type("/help\r");
    await screenShows(app, "/undo           put back what the last turn changed");
    term.type("/nonsense\r");
    await screenShows(app, "There is no /nonsense. /help lists the commands.");
    term.type("/quit\r");
    await exit;
  }, 120000);

  it("undoes the last turn after showing what it puts back, and marks the turn undone", async () => {
    model = new ScriptedModel([write("notes.txt", "rewritten\n"), { text: "Rewrote it." }]);
    const { app, term, exit } = await open({ mode: "AGENT", autonomy: "auto" });
    term.type("rewrite notes.txt\r");
    await screenShows(app, /● Task complete/);
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("rewritten\n");

    term.type("/undo\r");
    const asked = await screenShows(app, 'Undo "rewrite notes.txt"?');
    expect(asked).toContain("restore notes.txt");
    await choose(app, term, 'Undo "rewrite notes.txt"?', "1");
    await screenShows(app, "Undone: 1 file back as before.");
    expect(app.screenText()).toContain("(its changes were undone)");
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("original\n");
    term.type("/quit\r");
    await exit;
  }, 120000);

  it("opens on the folder's session so far", async () => {
    model = new ScriptedModel([{ text: "First answer." }]);
    const first = await open();
    first.term.type("the first question\r");
    await screenShows(first.app, /● Task complete/);
    first.term.type("/quit\r");
    await first.exit;

    model = new ScriptedModel([]);
    const second = await open();
    await screenShows(second.app, "> the first question");
    second.term.type("/quit\r");
    await second.exit;
  }, 120000);

  it("lists the project's commands in /help and runs one as a message", async () => {
    fs.mkdirSync(path.join(workspace, ".comu/commands"), { recursive: true });
    fs.writeFileSync(path.join(workspace, ".comu/commands/review.md"), "---\ndescription: Review a file for bugs\nargument-hint: <file>\n---\nReview $ARGUMENTS for off-by-one errors.\n");
    model = new ScriptedModel([{ text: "No off-by-one errors." }]);
    const { app, term, exit } = await open();
    term.type("/help\r");
    await screenShows(app, /\/review <file>\s+Review a file for bugs/);
    term.type("/review notes.txt\r");
    const screen = await screenShows(app, /● Task complete/);
    expect(screen).toContain("> /review notes.txt");
    expect(model.lastPrompt).toContain("Review notes.txt for off-by-one errors.");
    term.type("/quit\r");
    await exit;
  }, 120000);

  it("says how to make a command when there are none", async () => {
    model = new ScriptedModel([]);
    const { app, term, exit } = await open();
    term.type("/commands\r");
    await screenShows(app, "No custom commands yet. Save a prompt as .comu/commands/<name>.md");
    term.type("/quit\r");
    await exit;
  }, 120000);

  it("starts a new conversation on /clear, and goes back to the last one on /resume", async () => {
    model = new ScriptedModel([{ text: "A furniture CRM plan." }, { text: "A README draft." }]);
    const { app, term, exit } = await open();
    term.type("plan a CRM for furniture\r");
    await screenShows(app, /● Task complete/);

    term.type("/clear\r");
    await screenShows(app, "New conversation. The last one is kept: /resume goes back to it.");
    expect(app.screenText()).not.toContain("plan a CRM for furniture");
    term.type("draft the README\r");
    await screenShows(app, /● Task complete/);
    expect(model.lastPrompt).not.toContain("furniture");

    term.type("/resume\r");
    await choose(app, term, "Resume which conversation?", "1");
    await screenShows(app, 'Resumed "plan a CRM for furniture". The next message continues it.');
    expect(app.screenText()).toContain("> plan a CRM for furniture");
    expect(app.screenText()).not.toContain("draft the README");
    term.type("/quit\r");
    await exit;
  }, 120000);

  it("clears the prompt on one Ctrl-C and quits on two", async () => {
    model = new ScriptedModel([]);
    const { app, term, exit } = await open();
    term.type("half a thought");
    await screenShows(app, "> half a thought");
    term.type(KEYS.ctrlC);
    await screenShows(app, /│ >\s+│/);
    term.type(KEYS.ctrlC);
    expect(await exit).toBe(EXIT.ok);
  }, 120000);

  it("asks once about a workspace's MCP server, and starts it when approved", async () => {
    const fixture = path.resolve(__dirname, "../../../tools/mcp/tests/fixtures/fixture_server.mjs");
    fs.writeFileSync(path.join(workspace, ".mcp.json"), JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [fixture] } } }));
    model = new ScriptedModel([]);
    const term = new FakeTerminal();
    const app = new TuiApp({ model: "gpt-4o", mode: "ASK" }, deps(), term, new Paint(false));
    const exit = app.run();
    const asked = await screenShows(app, 'This workspace declares an MCP server, "fixture"');
    expect(asked).toContain("❯ 2. Not this time");
    await choose(app, term, "declares an MCP server", "1");
    term.type("/mcp\r");
    await screenShows(app, /fixture: connected, 8 tools/);
    term.type("/quit\r");
    await exit;
  }, 120000);
});
