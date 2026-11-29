import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Server } from "http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { ModelMessage, ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import type { McpManager } from "@comu/tool-mcp";
import { createRuntimeApp } from "../src/server";
import { collectTaskEvents } from "./helpers/sse";

/**
 * Block 8: an MCP server's tools, through the runtime, under COMU's governance.
 *
 * The server is real (the SDK's own server classes, over stdio). The runtime is configured over
 * its HTTP surface the way the extension configures it, and a scripted model calls the tools.
 */
const FIXTURE = path.resolve(__dirname, "../../../tools/mcp/tests/fixtures/fixture_server.mjs");

class ScriptedModel implements ModelProvider {
  id = "scripted";
  name = "Scripted";
  requests: Array<{ messages: ModelMessage[]; tools: string[] }> = [];
  constructor(private script: ModelResponse[]) {}
  getCapabilities() {
    return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 128000 };
  }
  async generate(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push({ messages: structuredClone(req.messages ?? []), tools: (req.tools ?? []).map(t => t.name) });
    return this.script.shift() ?? { text: "Done." };
  }
}

describe("MCP tools in a task", () => {
  let workspace: string;
  let sessionDir: string;
  let server: Server | undefined;
  let baseUrl: string;
  let model: ScriptedModel;
  let app: ReturnType<typeof createRuntimeApp>;

  const json = async (route: string, method = "GET", body?: unknown) => {
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
  };

  const connectFixture = () =>
    json("/v1/config/mcp", "POST", { servers: [{ name: "tracker", type: "stdio", command: process.execPath, args: [FIXTURE] }] });

  const start = (mode: string, autonomy: string) =>
    json("/v1/tasks", "POST", { modelId: "scripted-model", prompt: "file a ticket", mode, autonomy, workspace: { rootPath: workspace } });

  beforeEach(async () => {
    workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-mcp-ws-")));
    sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-mcp-store-"));
    fs.writeFileSync(path.join(workspace, "README.md"), "# fixture\n");
    model = new ScriptedModel([]);
    app = createRuntimeApp({ providerFactory: () => model, sessionStoreDir: sessionDir });
    await new Promise<void>(resolve => {
      server = app.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${(server!.address() as any).port}`;
        resolve();
      });
    });
    await json("/v1/config", "POST", { config: { "scripted-model": { apiKey: "test-only" } } });
  });

  afterEach(async () => {
    await (app.locals.mcp as McpManager).closeAll();
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(sessionDir, { recursive: true, force: true });
  });

  it("connects to a configured server and reports its tools", async () => {
    const configured = await connectFixture();
    expect(configured.status).toBe(200);
    expect(configured.body.servers[0]).toMatchObject({ name: "tracker", status: "connected" });
    const listed = await json("/v1/mcp/servers");
    expect(listed.body.servers[0].tools.map((t: any) => t.name)).toContain("create_ticket");
  }, 60000);

  it("refuses a definition that is not one", async () => {
    expect((await json("/v1/config/mcp", "POST", { servers: [{ name: "x", type: "stdio" }] })).status).toBe(400);
    expect((await json("/v1/config/mcp", "POST", { servers: [{ name: "x", type: "http", url: "file:///etc/passwd" }] })).status).toBe(400);
    expect((await json("/v1/config/mcp", "POST", { servers: "nope" })).status).toBe(400);
  });

  it("lets the agent call a tool and hear its result, naming where it came from", async () => {
    await connectFixture();
    model = new ScriptedModel([
      { text: "", toolCalls: [{ id: "m1", name: "mcp__tracker__create_ticket", arguments: { title: "Login is slow" } }] },
      { text: "Filed it." }
    ]);
    const { body } = await start("AGENT", "auto");
    const events = await collectTaskEvents(baseUrl, body.taskId, {}, 30000);

    expect(model.requests[0].tools).toContain("mcp__tracker__create_ticket");
    const toolMessage = model.requests[1].messages.find(m => m.role === "tool");
    // A string result reaches the model as plain text, not JSON-encoded.
    expect(String(toolMessage?.content)).toBe('created ticket "Login is slow"');
    const completed = events.find(e => e.type === "tool.completed" && (e as any).tool === "mcp__tracker__create_ticket") as any;
    expect(completed.origin).toEqual({ kind: "mcp", server: "tracker", tool: "create_ticket" });
    expect(completed.target).toBe("Login is slow");
  }, 60000);

  it("asks before a call that acts on the world, saying which server, and runs it only when approved", async () => {
    await connectFixture();
    model = new ScriptedModel([
      { text: "", toolCalls: [{ id: "m1", name: "mcp__tracker__create_ticket", arguments: { title: "Needs approval" } }] },
      { text: "Filed it." }
    ]);
    const { body } = await start("AGENT", "ask");
    const collecting = collectTaskEvents(baseUrl, body.taskId, {}, 30000);

    let interaction: any;
    for (let i = 0; i < 200 && !interaction; i++) {
      interaction = (await json(`/v1/tasks/${body.taskId}/interactions`)).body.interaction;
      if (!interaction) await new Promise(r => setTimeout(r, 25));
    }
    expect(interaction?.approval).toMatchObject({
      kind: "tool",
      summary: "Call create_ticket on the MCP server tracker",
      details: { title: "Needs approval" }
    });
    expect(interaction.approval.scopes.map((s: any) => s.key)).toEqual(["tool:mcp__tracker__create_ticket"]);

    await json(`/v1/tasks/${body.taskId}/interactions/${interaction.interactionId}/respond`, "POST", { response: { type: "APPROVE" } });
    await collecting;
    expect(String(model.requests[1].messages.find(m => m.role === "tool")?.content)).toContain("created ticket");
  }, 60000);

  it("offers a read-only task only the tools its server marks read-only", async () => {
    await connectFixture();
    model = new ScriptedModel([{ text: "Nothing to do." }]);
    const { body } = await start("ASK", "readonly");
    await collectTaskEvents(baseUrl, body.taskId, {}, 30000);
    const offered = model.requests[0].tools.filter(n => n.startsWith("mcp__"));
    expect(offered).toContain("mcp__tracker__echo");
    expect(offered).not.toContain("mcp__tracker__create_ticket");
    expect(offered).not.toContain("mcp__tracker__delete_everything");
  }, 60000);

  it("offers no MCP tools when no server is connected", async () => {
    model = new ScriptedModel([{ text: "ok" }]);
    const first = await start("ASK", "readonly");
    await collectTaskEvents(baseUrl, first.body.taskId, {}, 30000);
    expect(model.requests.some(r => r.tools.some(n => n.startsWith("mcp__")))).toBe(false);
  }, 60000);
});
