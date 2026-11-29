import { describe, it, expect, beforeEach, afterEach, beforeAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { client, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import Ajv2020 from "ajv/dist/2020";
import { ModelProvider, ModelRequest, ModelRequestContext, ModelResponse } from "@comu/model-core";
import { createRuntimeApp } from "@comu/agent-runtime";
import { Paint } from "../src/render";
import type { CliDeps } from "../src/run";
import { connectAcp } from "../src/acp/stdio";

/**
 * `comu acp` end to end, with the editor played by the protocol's own TypeScript client
 * (@agentclientprotocol/sdk): if COMU sends something the protocol does not allow, the client
 * that editors build on is the one that says so. Every message COMU sends is also checked against
 * the published v1 schema, method by method. Only the model is scripted.
 */
class ScriptedModel implements ModelProvider {
  id = "scripted";
  name = "Scripted";
  gate?: Promise<void>;
  calls = 0;
  /** When set, each reply is streamed: this reasoning first, then the text in pieces. */
  stream?: { reasoning: string };
  constructor(private script: ModelResponse[]) {}
  getCapabilities() {
    return { toolCalling: true, streaming: !!this.stream, reasoning: !!this.stream, vision: false, structuredOutput: true, maxContextTokens: 128000 };
  }
  /** Everything the last request carried, to see what history it was given. */
  lastPrompt = "";
  async generate(req: ModelRequest, context?: ModelRequestContext): Promise<ModelResponse> {
    this.calls++;
    this.lastPrompt = JSON.stringify(req);
    if (this.gate) await this.gate;
    const reply = this.script.shift() ?? { text: "Done." };
    if (this.stream && context?.onDelta) {
      context.onDelta({ kind: "reasoning", text: this.stream.reasoning });
      for (const piece of (reply.text ?? "").match(/.{1,6}/gs) ?? []) context.onDelta({ kind: "text", text: piece });
    }
    return reply;
  }
}

const schema = JSON.parse(fs.readFileSync(require.resolve("@agentclientprotocol/sdk/schema/v1/schema.json", { paths: [__dirname] }), "utf8"));
const ajv = new Ajv2020({ strict: false, allErrors: true, validateFormats: false });
ajv.addSchema(schema, "acp");
const check = (def: string) => ajv.compile({ $ref: `acp#/$defs/${def}` });
const RESPONSES: Record<string, string> = {
  initialize: "InitializeResponse",
  "session/new": "NewSessionResponse",
  "session/load": "LoadSessionResponse",
  "session/prompt": "PromptResponse",
  "session/set_mode": "SetSessionModeResponse",
  "session/set_config_option": "SetSessionConfigOptionResponse",
  "session/list": "ListSessionsResponse"
};
let validators: Record<string, ReturnType<typeof check>>;
beforeAll(() => {
  validators = Object.fromEntries(
    ["SessionNotification", "RequestPermissionRequest", "Error", ...Object.values(RESPONSES)].map(name => [name, check(name)])
  );
});

let workspace: string;
let home: string;
let sessionDir: string;
let dataDir: string;
let model: ScriptedModel;
const savedKey = process.env.OPENAI_API_KEY;

function deps(): CliDeps {
  return {
    sink: { out: () => {}, err: () => {} },
    paint: new Paint(false),
    interactive: false,
    ask: async () => "",
    env: { HOME: home, XDG_CONFIG_HOME: path.join(home, ".config") },
    cwd: workspace,
    dataDir,
    sessionStoreDir: sessionDir,
    createApp: token => createRuntimeApp({ authToken: token, providerFactory: () => model, sessionStoreDir: sessionDir, commandsHome: home })
  };
}

type Permission = (params: any) => { outcome: { outcome: "selected"; optionId: string } | { outcome: "cancelled" } };

/** An editor connected to `comu acp`: the official client on one side, COMU on the other. */
function editor(permission: Permission = () => ({ outcome: { outcome: "selected", optionId: "approve" } })) {
  const updates: any[] = [];
  const permissions: any[] = [];
  const problems: string[] = [];
  const sentByClient = new Map<unknown, string>();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let toClient!: ReadableStreamDefaultController<Uint8Array>;
  const fromAgent = new ReadableStream<Uint8Array>({ start: c => void (toClient = c) });

  const comu = connectAcp({ model: "gpt-4o", noMcp: true, version: "0.3.1-test" }, deps(), line => {
    // Every message COMU sends, against the schema for its method.
    const message = JSON.parse(line);
    const fail = (what: string, v: any) => problems.push(`${what}: ${ajv.errorsText(v.errors)} in ${line.slice(0, 300)}`);
    if (message.method === "session/update" && !validators.SessionNotification(message.params)) fail("session/update", validators.SessionNotification);
    if (message.method === "session/request_permission" && !validators.RequestPermissionRequest(message.params)) fail("session/request_permission", validators.RequestPermissionRequest);
    if (!message.method && "result" in message) {
      const def = RESPONSES[sentByClient.get(message.id) ?? ""];
      if (def && !validators[def](message.result)) fail(def, validators[def]);
    }
    if (!message.method && message.error && !validators.Error(message.error)) fail("error", validators.Error);
    toClient.enqueue(encoder.encode(line));
  });
  const toAgent = new WritableStream<Uint8Array>({
    write: chunk => {
      const text = decoder.decode(chunk);
      for (const line of text.split("\n").filter(Boolean)) {
        const m = JSON.parse(line);
        if (m.method && "id" in m) sentByClient.set(m.id, m.method);
      }
      comu.receive(text);
    }
  });

  const connection = client()
    .onNotification("session/update", ({ params }) => void updates.push(params.update))
    .onRequest("session/request_permission", ({ params }) => {
      permissions.push(params);
      return permission(params) as any;
    })
    .connect(ndJsonStream(toAgent, fromAgent));

  return {
    agent: connection.agent,
    updates,
    permissions,
    problems,
    close: async () => {
      connection.close();
      await comu.end();
    }
  };
}

const write = (file: string, content: string): ModelResponse => ({ text: "", toolCalls: [{ id: `w-${Math.random().toString(36).slice(2, 8)}`, name: "write_file", arguments: { path: file, content } }] });
const text = (updates: any[]) => updates.filter(u => u.sessionUpdate === "agent_message_chunk").map(u => u.content.text).join("");

beforeEach(() => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-acp-ws-")));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "comu-acp-home-"));
  sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-acp-store-"));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-acp-data-"));
  fs.writeFileSync(path.join(workspace, "notes.txt"), "original\n");
  process.env.OPENAI_API_KEY = "test-only";
});

afterEach(() => {
  if (savedKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = savedKey;
  for (const dir of [workspace, home, sessionDir, dataDir]) fs.rmSync(dir, { recursive: true, force: true });
});

describe("comu acp", () => {
  it("introduces itself, opens the folder's session with its modes and model, and answers a prompt", async () => {
    model = new ScriptedModel([{ text: "It is a fixture with one note." }]);
    const ed = editor();
    const init = await ed.agent.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
    expect(init).toMatchObject({
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, promptCapabilities: { image: false, audio: false, embeddedContext: true }, sessionCapabilities: { list: {} } },
      agentInfo: { name: "comu", title: "COMU" }
    });

    const session = await ed.agent.request("session/new", { cwd: workspace, mcpServers: [] });
    expect(session.sessionId).toMatch(/^session-/);
    expect(session.modes?.currentModeId).toBe("ask");
    expect(session.modes?.availableModes.map(m => m.id)).toEqual(["ask", "auto", "plan", "read"]);
    expect((session as any).configOptions?.[0]).toMatchObject({ id: "model", category: "model", type: "select", currentValue: "gpt-4o" });

    await ed.agent.request("session/set_mode", { sessionId: session.sessionId, modeId: "read" });
    const result = await ed.agent.request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: "what does this repository do?" }] });
    expect(result.stopReason).toBe("end_turn");
    expect(text(ed.updates)).toContain("It is a fixture with one note.");
    expect(ed.updates.some(u => u.sessionUpdate === "available_commands_update" && u.availableCommands[0].name === "undo")).toBe(true);
    expect(ed.problems).toEqual([]);
    await ed.close();
  }, 60000);

  it("streams the model's thinking and its reply as they come, and does not send the reply twice", async () => {
    model = new ScriptedModel([{ text: "The notes hold one line." }]);
    model.stream = { reasoning: "Looking at notes.txt." };
    const ed = editor();
    await ed.agent.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await ed.agent.request("session/new", { cwd: workspace, mcpServers: [] });
    await ed.agent.request("session/set_mode", { sessionId, modeId: "read" });
    const result = await ed.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "what is in the notes?" }] });
    expect(result.stopReason).toBe("end_turn");
    const thoughts = ed.updates.filter(u => u.sessionUpdate === "agent_thought_chunk").map(u => u.content.text).join("");
    expect(thoughts).toContain("Looking at notes.txt.");
    const chunks = ed.updates.filter(u => u.sessionUpdate === "agent_message_chunk");
    expect(chunks.length).toBeGreaterThan(1);
    expect(text(ed.updates).split("The notes hold one line.").length - 1).toBe(1);
    expect(ed.problems).toEqual([]);
    await ed.close();
  }, 60000);

  it("asks the editor before a change, showing the file before and after, and makes it when allowed", async () => {
    model = new ScriptedModel([write("notes.txt", "original\nsecond\n"), { text: "Added a line." }]);
    const ed = editor();
    await ed.agent.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await ed.agent.request("session/new", { cwd: workspace, mcpServers: [] });
    const result = await ed.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "add a second line to notes.txt" }] });
    expect(result.stopReason).toBe("end_turn");

    const abs = path.join(workspace, "notes.txt");
    const call = ed.updates.find(u => u.sessionUpdate === "tool_call" && u.kind === "edit");
    expect(call).toMatchObject({ title: "Write notes.txt", status: "in_progress", locations: [{ path: abs }] });
    expect(ed.permissions).toHaveLength(1);
    const asked = ed.permissions[0];
    // The same call the editor is already showing, with the change it would make.
    expect(asked.toolCall).toMatchObject({ toolCallId: call.toolCallId, status: "pending", locations: [{ path: abs }] });
    expect(asked.toolCall.content).toEqual([{ type: "diff", path: abs, oldText: "original\n", newText: "original\nsecond\n" }]);
    expect(asked.options.map((o: any) => [o.optionId, o.kind])).toEqual([
      ["approve", "allow_once"],
      ["scope:file:notes.txt", "allow_always"],
      ["deny", "reject_once"]
    ]);
    expect(fs.readFileSync(abs, "utf8")).toBe("original\nsecond\n");
    const done = ed.updates.filter(u => u.sessionUpdate === "tool_call_update" && u.toolCallId === call.toolCallId);
    expect(done.some(u => u.content?.[0]?.type === "diff" && u.content[0].newText === "original\nsecond\n")).toBe(true);
    expect(done.at(-1).status).toBe("completed");
    // Every reply, also the ones before the last (this model does not stream), and the last once.
    expect(text(ed.updates)).toContain("Added a line.");
    expect(text(ed.updates).split("Done.").length - 1).toBe(1);
    expect(ed.problems).toEqual([]);
    await ed.close();
  }, 60000);

  it("changes nothing when the editor says no, or cancels the prompt", async () => {
    model = new ScriptedModel([write("notes.txt", "changed\n"), { text: "It was refused." }]);
    const ed = editor(() => ({ outcome: { outcome: "selected", optionId: "deny" } }));
    await ed.agent.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await ed.agent.request("session/new", { cwd: workspace, mcpServers: [] });
    await ed.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "change notes.txt" }] });
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("original\n");
    const failed = ed.updates.find(u => u.sessionUpdate === "tool_call_update" && u.status === "failed");
    expect(failed?.content?.[0]?.content?.text).toMatch(/Denied|APPROVAL_DENIED/);
    expect(ed.problems).toEqual([]);
    await ed.close();
  }, 60000);

  it("stops the running prompt on session/cancel and says it was cancelled", async () => {
    model = new ScriptedModel([{ text: "never seen" }]);
    let release!: () => void;
    model.gate = new Promise(resolve => (release = resolve));
    const ed = editor();
    await ed.agent.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await ed.agent.request("session/new", { cwd: workspace, mcpServers: [] });
    const prompt = ed.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "think for a long time" }] });
    for (let i = 0; i < 400 && model.calls === 0; i++) await new Promise(r => setTimeout(r, 10));
    await ed.agent.notify("session/cancel", { sessionId });
    expect((await prompt).stopReason).toBe("cancelled");
    release();
    expect(text(ed.updates)).not.toContain("never seen");
    await ed.close();
  }, 60000);

  it("replays the folder's session on session/load, and refuses a session that is not this folder's", async () => {
    model = new ScriptedModel([{ text: "First answer." }]);
    const first = editor();
    await first.agent.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await first.agent.request("session/new", { cwd: workspace, mcpServers: [] });
    await first.agent.request("session/set_mode", { sessionId, modeId: "read" });
    await first.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "the first question" }] });
    await first.close();

    model = new ScriptedModel([]);
    const second = editor();
    await second.agent.request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } } });
    const loaded = await second.agent.request("session/load", { sessionId, cwd: workspace, mcpServers: [] });
    expect(loaded.modes?.currentModeId).toBe("ask");
    const replay = second.updates.filter(u => u.sessionUpdate === "user_message_chunk" || u.sessionUpdate === "agent_message_chunk").map(u => [u.sessionUpdate, u.content.text]);
    expect(replay).toEqual([
      ["user_message_chunk", "the first question"],
      ["agent_message_chunk", "First answer."]
    ]);
    await expect(second.agent.request("session/load", { sessionId: "comu-not-this-one", cwd: workspace, mcpServers: [] })).rejects.toMatchObject({ code: -32002 });
    expect(second.problems).toEqual([]);
    await second.close();
  }, 60000);

  it("makes each new thread its own conversation, lists them, and loads either", async () => {
    model = new ScriptedModel([{ text: "Furniture CRM planned." }, { text: "README drafted." }]);
    const ed = editor();
    await ed.agent.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const crm = await ed.agent.request("session/new", { cwd: workspace, mcpServers: [] });
    const docs = await ed.agent.request("session/new", { cwd: workspace, mcpServers: [] });
    expect(docs.sessionId).not.toBe(crm.sessionId);
    for (const [s, prompt] of [[crm, "plan a CRM for furniture"], [docs, "draft the README"]] as const) {
      await ed.agent.request("session/set_mode", { sessionId: s.sessionId, modeId: "read" });
      await ed.agent.request("session/prompt", { sessionId: s.sessionId, prompt: [{ type: "text", text: prompt }] });
    }
    // The second thread's model saw nothing of the first.
    expect(model.lastPrompt).not.toContain("furniture");

    const listed = await ed.agent.request("session/list", { cwd: workspace });
    expect(listed.sessions.map(x => [x.sessionId, x.title])).toEqual([
      [docs.sessionId, "draft the README"],
      [crm.sessionId, "plan a CRM for furniture"]
    ]);
    expect(listed.sessions.every(x => x.cwd === workspace)).toBe(true);

    const other = editor();
    await other.agent.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    await other.agent.request("session/load", { sessionId: crm.sessionId, cwd: workspace, mcpServers: [] });
    expect(other.updates.filter(u => u.sessionUpdate === "user_message_chunk").map(u => u.content.text)).toEqual(["plan a CRM for furniture"]);
    expect(ed.problems).toEqual([]);
    expect(other.problems).toEqual([]);
    await other.close();
    await ed.close();
  }, 60000);

  it("offers the project's commands to the editor, and runs one sent as the prompt", async () => {
    fs.mkdirSync(path.join(workspace, ".comu/commands"), { recursive: true });
    fs.writeFileSync(path.join(workspace, ".comu/commands/review.md"), "---\ndescription: Review a file for bugs\nargument-hint: <file>\n---\nReview $ARGUMENTS for off-by-one errors.\n");
    model = new ScriptedModel([{ text: "Reviewed." }]);
    const ed = editor();
    await ed.agent.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await ed.agent.request("session/new", { cwd: workspace, mcpServers: [] });
    const offered = ed.updates.find(u => u.sessionUpdate === "available_commands_update");
    expect(offered.availableCommands).toEqual([
      { name: "undo", description: "Put back every file the last turn changed, after showing which" },
      { name: "review", description: "Review a file for bugs", input: { hint: "<file>" } }
    ]);
    await ed.agent.request("session/set_mode", { sessionId, modeId: "read" });
    await ed.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "/review notes.txt" }] });
    expect(model.lastPrompt).toContain("Review notes.txt for off-by-one errors.");
    expect(ed.problems).toEqual([]);
    await ed.close();
  }, 60000);

  it("puts the last turn back on /undo, after the editor's own prompt says which files", async () => {
    model = new ScriptedModel([write("notes.txt", "rewritten\n"), { text: "Rewrote it." }]);
    const ed = editor(params => ({ outcome: { outcome: "selected", optionId: params.options[0].optionId } }));
    await ed.agent.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await ed.agent.request("session/new", { cwd: workspace, mcpServers: [] });
    await ed.agent.request("session/set_mode", { sessionId, modeId: "auto" });
    await ed.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "rewrite notes.txt" }] });
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("rewritten\n");
    // Edit automatically: nothing was asked.
    expect(ed.permissions).toHaveLength(0);

    const result = await ed.agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "/undo" }] });
    expect(result.stopReason).toBe("end_turn");
    expect(ed.permissions[0].toolCall).toMatchObject({ title: 'Undo "rewrite notes.txt"', kind: "edit" });
    expect(ed.permissions[0].toolCall.content[0].content.text).toBe("Restore notes.txt");
    expect(ed.permissions[0].options[0]).toMatchObject({ optionId: "undo", name: "Yes, put these files back" });
    expect(fs.readFileSync(path.join(workspace, "notes.txt"), "utf8")).toBe("original\n");
    expect(text(ed.updates)).toContain("Undone: 1 file back as before.");
    expect(ed.problems).toEqual([]);
    await ed.close();
  }, 60000);

  it("refuses what it cannot do with the protocol's errors", async () => {
    model = new ScriptedModel([]);
    const ed = editor();
    await ed.agent.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const { sessionId } = await ed.agent.request("session/new", { cwd: workspace, mcpServers: [] });
    await expect(ed.agent.request("session/set_mode", { sessionId, modeId: "yolo" })).rejects.toMatchObject({ code: -32602 });
    await expect(ed.agent.request("session/set_config_option", { sessionId, configId: "model", value: "nonexistent" })).rejects.toMatchObject({ code: -32602 });
    await expect(ed.agent.request("session/prompt", { sessionId: "missing", prompt: [{ type: "text", text: "hi" }] })).rejects.toMatchObject({ code: -32002 });
    await expect(ed.agent.request("session/new", { cwd: "relative/path", mcpServers: [] })).rejects.toMatchObject({ code: -32602 });
    expect(ed.problems).toEqual([]);
    await ed.close();
  }, 60000);
});
