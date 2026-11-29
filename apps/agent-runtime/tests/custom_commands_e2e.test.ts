import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Server } from "http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { loadSession } from "@comu/session-store";
import { createRuntimeApp, editorAttachment } from "../src/server";
import { collectTaskEvents } from "./helpers/sse";

/** A custom slash command over HTTP: listed for the surfaces, expanded for the model, kept as typed. */
class QueueModel implements ModelProvider {
  id = "queue";
  name = "Queue";
  public requests: ModelRequest[] = [];
  getCapabilities() {
    return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 8000 };
  }
  async generate(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push(req);
    return { text: "Reviewed." };
  }
}

async function json(baseUrl: string, route: string, method = "GET", body?: unknown) {
  const res = await fetch(`${baseUrl}${route}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

describe("custom slash commands in the runtime", () => {
  let server: Server;
  let baseUrl: string;
  let root: string;
  let home: string;
  let store: string;
  const model = new QueueModel();
  const saved = process.env.OPENAI_API_KEY;

  beforeAll(async () => {
    process.env.OPENAI_API_KEY = "test-only";
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-cmd-ws-")));
    home = fs.mkdtempSync(path.join(os.tmpdir(), "comu-cmd-home-"));
    store = fs.mkdtempSync(path.join(os.tmpdir(), "comu-cmd-store-"));
    fs.mkdirSync(path.join(root, ".comu/commands"), { recursive: true });
    fs.writeFileSync(path.join(root, ".comu/commands/review.md"), "---\ndescription: Review a file for bugs\nargument-hint: <file>\nmode: ask\n---\nReview $ARGUMENTS for off-by-one errors and missing null checks.\n");
    fs.mkdirSync(path.join(home, ".claude/commands"), { recursive: true });
    fs.writeFileSync(path.join(home, ".claude/commands/standup.md"), "Summarise yesterday's commits.");
    const app = createRuntimeApp({ providerFactory: () => model, sessionStoreDir: store, commandsHome: home });
    await new Promise<void>(resolve => {
      server = app.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (saved === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = saved;
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const dir of [root, home, store]) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("lists the project's and the person's commands for the surfaces", async () => {
    const listed = await json(baseUrl, "/v1/commands/list", "POST", { workspace: { rootPath: root } });
    expect(listed.body.commands.map((c: any) => [c.name, c.source, c.description ?? null, c.argumentHint ?? null])).toEqual([
      ["review", "project", "Review a file for bugs", "<file>"],
      ["standup", "user", null, null]
    ]);
  });

  it("gives the model the command's prompt, in the command's mode, and keeps the message as typed", async () => {
    const created = await json(baseUrl, "/v1/tasks", "POST", { prompt: "/review src/order.ts", modelId: "gpt-4o", workspace: { rootPath: root } });
    expect(created.status).toBe(201);
    const events = await collectTaskEvents(baseUrl, created.body.taskId);
    const asked = JSON.stringify(model.requests.at(-1));
    expect(asked).toContain("Review src/order.ts for off-by-one errors and missing null checks.");
    // The command's mode (ask) applied, since the message chose none.
    expect(events.find(e => e.type === "task.mode_resolved")).toMatchObject({ mode: "ASK", source: "explicit" });
    expect(events.find(e => e.type === "turn.started")).toMatchObject({ prompt: "/review src/order.ts" });
    expect(loadSession(root, { baseDir: store }).turns.at(-1)?.userMessage).toBe("/review src/order.ts");
  }, 60000);

  it("passes a message that only looks like a command through unchanged", async () => {
    const created = await json(baseUrl, "/v1/tasks", "POST", { prompt: "/nonexistent do the thing", modelId: "gpt-4o", mode: "ASK", workspace: { rootPath: root } });
    await collectTaskEvents(baseUrl, created.body.taskId);
    expect(JSON.stringify(model.requests.at(-1))).toContain("/nonexistent do the thing");
  }, 60000);
});

describe("what the editor sends with a message", () => {
  const root = path.resolve("/work/shop");

  it("says nothing unless the prompt box's file chip was on", () => {
    expect(editorAttachment({ activeFile: path.join(root, "src/order.ts") }, root)).toBeUndefined();
    expect(editorAttachment(undefined, root)).toBeUndefined();
    expect(editorAttachment({ attached: true }, root)).toBeUndefined();
  });

  it("names the open file relative to the workspace", () => {
    expect(editorAttachment({ attached: true, activeFile: path.join(root, "src", "order.ts") }, root)).toBe("[From the editor: src/order.ts is open.]");
  });

  it("gives the selected lines in a fence the text cannot close", () => {
    const text = "const a = 1;\n```\nnot the end";
    const out = editorAttachment(
      { attached: true, activeFile: path.join(root, "src/order.ts"), selection: { filePath: "x", startLine: 5, endLine: 7, startCharacter: 0, endCharacter: 3, text } },
      root
    )!;
    expect(out.startsWith("[From the editor: lines 5-7 of src/order.ts are selected.]\n````\n")).toBe(true);
    expect(out.endsWith("\n````")).toBe(true);
    expect(out).toContain(text);
  });
});

describe("a message sent with the editor's selection", () => {
  let server: Server;
  let baseUrl: string;
  let root: string;
  let store: string;
  const model = new QueueModel();
  const saved = process.env.OPENAI_API_KEY;

  beforeAll(async () => {
    process.env.OPENAI_API_KEY = "test-only";
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-editor-ws-")));
    store = fs.mkdtempSync(path.join(os.tmpdir(), "comu-editor-store-"));
    const app = createRuntimeApp({ providerFactory: () => model, sessionStoreDir: store, commandsHome: store });
    await new Promise<void>(resolve => {
      server = app.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    if (saved === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = saved;
    await new Promise<void>(resolve => server.close(() => resolve()));
    for (const dir of [root, store]) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("shows the model the selected lines and keeps the message as typed", async () => {
    const created = await json(baseUrl, "/v1/tasks", "POST", {
      prompt: "What does this do?",
      modelId: "gpt-4o",
      mode: "ASK",
      workspace: { rootPath: root },
      editor: {
        attached: true,
        activeFile: path.join(root, "src/order.ts"),
        selection: { filePath: path.join(root, "src/order.ts"), startLine: 3, endLine: 4, startCharacter: 0, endCharacter: 0, text: "total += item.price * item.qty;" }
      }
    });
    expect(created.status).toBe(201);
    const events = await collectTaskEvents(baseUrl, created.body.taskId);
    const asked = JSON.stringify(model.requests.at(-1));
    expect(asked).toContain("lines 3-4 of src/order.ts are selected");
    expect(asked).toContain("total += item.price * item.qty;");
    expect(events.find(e => e.type === "turn.started")).toMatchObject({ prompt: "What does this do?" });
  }, 60000);
});
