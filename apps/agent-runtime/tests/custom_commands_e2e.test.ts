import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Server } from "http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { loadSession } from "@comu/session-store";
import { createRuntimeApp } from "../src/server";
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
