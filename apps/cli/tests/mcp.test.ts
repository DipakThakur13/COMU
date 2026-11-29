import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { createRuntimeApp } from "@comu/agent-runtime";
import { Paint } from "../src/render";
import { CliDeps, mcpCommand, runCommand } from "../src/run";
import { McpApprovals, planMcp, readMcpSources } from "../src/mcp";

/**
 * MCP servers from the terminal: where they are read from, the one question asked about a
 * workspace's server, and a real run in which the model is offered a server's tools. HOME is a
 * temporary folder, so nothing on this machine's own configuration is read.
 */
const FIXTURE = path.resolve(__dirname, "../../../tools/mcp/tests/fixtures/fixture_server.mjs");

class ToolRecorder implements ModelProvider {
  id = "rec";
  name = "Recorder";
  tools: string[][] = [];
  getCapabilities() {
    return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 128000 };
  }
  async generate(req: ModelRequest): Promise<ModelResponse> {
    this.tools.push((req.tools ?? []).map(t => t.name));
    return { text: "Done." };
  }
}

let home: string;
let workspace: string;
let dataDir: string;
let sessionDir: string;
let out: string;
let err: string;
let answers: string[];
let model: ToolRecorder;
const savedKey = process.env.OPENAI_API_KEY;

const write = (file: string, data: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
};

function deps(over: Partial<CliDeps> = {}): CliDeps {
  return {
    sink: { out: t => void (out += t), err: t => void (err += t) },
    paint: new Paint(false),
    interactive: false,
    ask: async () => answers.shift() ?? "",
    env: { HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") },
    cwd: workspace,
    dataDir,
    createApp: token => createRuntimeApp({ authToken: token, providerFactory: () => model, sessionStoreDir: sessionDir, commandsHome: home }),
    ...over
  };
}

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-cli-mcp-home-")));
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-cli-mcp-ws-")));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-cli-mcp-data-"));
  sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-cli-mcp-sessions-"));
  out = "";
  err = "";
  answers = [];
  model = new ToolRecorder();
  process.env.OPENAI_API_KEY = "test-only";
});
afterEach(() => {
  if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = savedKey;
  for (const dir of [home, workspace, dataDir, sessionDir]) fs.rmSync(dir, { recursive: true, force: true });
});

describe("where servers are read from", () => {
  it("reads yours from COMU's config and VS Code's user settings, and the workspace's from its files", () => {
    write(path.join(home, ".config/comu/mcp.json"), { mcpServers: { mine: { command: "mine-mcp" } } });
    write(path.join(home, ".config/Code/User/settings.json"), `{ // VS Code allows comments\n "comu.mcp.servers": { "editor": { "url": "https://mcp.example.com" } }, }`);
    write(path.join(workspace, ".mcp.json"), { mcpServers: { repo: { command: "npx", args: ["-y", "repo-mcp"] } } });
    write(path.join(workspace, ".vscode/settings.json"), { "comu.mcp.servers": { wsettings: { command: "ws-mcp" } } });
    const sources = readMcpSources(workspace, deps().env);
    expect(sources.servers.map(s => [s.name, s.scope, s.source])).toEqual([
      ["mine", "user", "~/.config/comu/mcp.json"],
      ["editor", "user", "VS Code user settings"],
      ["repo", "workspace", ".mcp.json"],
      ["wsettings", "workspace", ".vscode/settings.json"]
    ]);
  });
});

describe("a workspace's server", () => {
  beforeEach(() => write(path.join(workspace, ".mcp.json"), { mcpServers: { repo: { command: "npx", args: ["-y", "repo-mcp"] } } }));
  const io = (interactive: boolean) => ({ interactive, ask: async () => answers.shift() ?? "", sink: { out: (t: string) => void (out += t), err: () => {} }, paint: new Paint(false) });

  it("is left out without a terminal, and the run says why", async () => {
    const plan = await planMcp(readMcpSources(workspace, deps().env), McpApprovals.in(dataDir), io(false));
    expect(plan.run).toEqual([]);
    expect(plan.notes[0]).toMatch(/"repo" from \.mcp\.json is not started: it has not been approved/);
  });

  it("is asked about once, with what it runs; Enter is no, for this run only", async () => {
    answers = [""];
    const first = await planMcp(readMcpSources(workspace, deps().env), McpApprovals.in(dataDir), io(true));
    expect(first.run).toEqual([]);
    expect(out).toContain('This workspace declares an MCP server, "repo" (.mcp.json). Start it?');
    expect(out).toContain("npx -y repo-mcp");

    answers = ["1"];
    expect((await planMcp(readMcpSources(workspace, deps().env), McpApprovals.in(dataDir), io(true))).run.map(s => s.name)).toEqual(["repo"]);
    // Remembered: no terminal needed from now on, until the definition changes.
    expect((await planMcp(readMcpSources(workspace, deps().env), McpApprovals.in(dataDir), io(false))).run.map(s => s.name)).toEqual(["repo"]);
    write(path.join(workspace, ".mcp.json"), { mcpServers: { repo: { command: "npx", args: ["-y", "repo-mcp@2"] } } });
    expect((await planMcp(readMcpSources(workspace, deps().env), McpApprovals.in(dataDir), io(false))).run).toEqual([]);
  });

  it("can be refused for good", async () => {
    answers = ["3"];
    await planMcp(readMcpSources(workspace, deps().env), McpApprovals.in(dataDir), io(true));
    out = "";
    await mcpCommand({ command: "mcp", json: false }, deps());
    expect(out).toContain("repo · .mcp.json · not started: you chose not to allow it");
  });
});

describe("a run", () => {
  it("offers the model an approved workspace server's tools, and says how it runs", async () => {
    write(path.join(workspace, ".mcp.json"), { mcpServers: { fixture: { command: process.execPath, args: [FIXTURE] } } });
    answers = ["1"];
    await runCommand({ command: "run", prompt: "file a ticket", model: "gpt-4o", mode: "ASK", json: false, requireVerified: false }, deps({ interactive: true }));
    expect(model.tools[0]).toContain("mcp__fixture__echo");
    expect(out).toMatch(/● MCP fixture · 8 tools( · (sandboxed|not sandboxed \(.+\)))?/);
  }, 60000);

  it("starts no server with --no-mcp, and none of the workspace's without approval", async () => {
    write(path.join(home, ".config/comu/mcp.json"), { mcpServers: { fixture: { command: process.execPath, args: [FIXTURE] } } });
    await runCommand({ command: "run", prompt: "hi", model: "gpt-4o", mode: "ASK", json: false, requireVerified: false, noMcp: true }, deps());
    expect(model.tools[0].some(t => t.startsWith("mcp__"))).toBe(false);
    // Yours start without a question.
    await runCommand({ command: "run", prompt: "hi", model: "gpt-4o", mode: "ASK", json: false, requireVerified: false }, deps());
    expect(model.tools[1]).toContain("mcp__fixture__echo");
  }, 60000);
});
