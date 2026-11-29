import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Server } from "http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { createRuntimeApp } from "../src/server";
import { collectTaskEvents } from "./helpers/sse";

/** A folder's conversations over HTTP: a new one starts clean, an earlier one resumes with its history. */
class QueueModel implements ModelProvider {
  id = "queue";
  name = "Queue";
  public requests: ModelRequest[] = [];
  public gate?: Promise<void>;
  getCapabilities() {
    return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 8000 };
  }
  async generate(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push(req);
    if (this.gate) await this.gate;
    return { text: "Done." };
  }
}

async function json(baseUrl: string, route: string, method = "GET", body?: unknown) {
  const res = await fetch(`${baseUrl}${route}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

describe("conversations", () => {
  let server: Server;
  let baseUrl: string;
  let root: string;
  let store: string;
  const model = new QueueModel();
  const saved = process.env.OPENAI_API_KEY;

  beforeAll(async () => {
    process.env.OPENAI_API_KEY = "test-only";
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-conv-ws-")));
    store = fs.mkdtempSync(path.join(os.tmpdir(), "comu-conv-store-"));
    const app = createRuntimeApp({ providerFactory: () => model, sessionStoreDir: store });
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
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  });

  const workspace = () => ({ rootPath: root });
  const ask = async (prompt: string, sessionId?: string) => {
    const created = await json(baseUrl, "/v1/tasks", "POST", { prompt, modelId: "gpt-4o", mode: "ASK", workspace: workspace(), ...(sessionId ? { sessionId } : {}) });
    expect(created.status).toBe(201);
    await collectTaskEvents(baseUrl, created.body.taskId);
    return created.body as { taskId: string; sessionId: string };
  };
  /** What the model was shown as earlier conversation, for the last request. */
  const history = () => JSON.stringify(model.requests.at(-1)?.messages ?? []);

  it("starts a new conversation that knows nothing of the last, and resumes the last with all of it", async () => {
    const crm = await ask("build a CRM for a furniture business");
    expect(crm.sessionId).toMatch(/^session-/);

    const fresh = await json(baseUrl, "/v1/sessions/new", "POST", { workspace: workspace() });
    expect(fresh.status).toBe(200);
    expect(fresh.body.sessionId).not.toBe(crm.sessionId);

    const docs = await ask("write a README for the scripts folder");
    expect(docs.sessionId).toBe(fresh.body.sessionId);
    expect(history()).not.toContain("furniture");

    const listed = await json(baseUrl, "/v1/sessions/list", "POST", { workspace: workspace() });
    expect(listed.body.conversations.map((c: any) => [c.title, c.current, c.turns])).toEqual([
      ["write a README for the scripts folder", true, 1],
      ["build a CRM for a furniture business", false, 1]
    ]);

    // A message that names the earlier conversation continues it, with its history.
    const more = await ask("now add orders", crm.sessionId);
    expect(more.sessionId).toBe(crm.sessionId);
    expect(history()).toContain("build a CRM for a furniture business");
    expect(history()).not.toContain("README");

    const after = await json(baseUrl, "/v1/sessions/list", "POST", { workspace: workspace() });
    expect(after.body.conversations.find((c: any) => c.current)).toMatchObject({ sessionId: crm.sessionId, turns: 2 });

    const back = await json(baseUrl, "/v1/sessions/resume", "POST", { workspace: workspace(), sessionId: fresh.body.sessionId });
    expect(back.body).toMatchObject({ ok: true, sessionId: fresh.body.sessionId, turns: 1 });
  }, 60000);

  it("refuses a conversation it does not have, and switching while a task runs", async () => {
    const missing = await json(baseUrl, "/v1/sessions/resume", "POST", { workspace: workspace(), sessionId: "session-1-abcdef" });
    expect(missing.status).toBe(404);
    expect((await json(baseUrl, "/v1/tasks", "POST", { prompt: "hi", modelId: "gpt-4o", mode: "ASK", workspace: workspace(), sessionId: "session-1-abcdef" })).status).toBe(404);

    let release!: () => void;
    model.gate = new Promise(resolve => (release = resolve));
    const running = await json(baseUrl, "/v1/tasks", "POST", { prompt: "slow", modelId: "gpt-4o", mode: "ASK", workspace: workspace() });
    const listed = await json(baseUrl, "/v1/sessions/list", "POST", { workspace: workspace() });
    const other = listed.body.conversations.find((c: any) => !c.current).sessionId;
    expect((await json(baseUrl, "/v1/sessions/new", "POST", { workspace: workspace() })).status).toBe(409);
    expect((await json(baseUrl, "/v1/sessions/resume", "POST", { workspace: workspace(), sessionId: other })).status).toBe(409);
    expect((await json(baseUrl, "/v1/tasks", "POST", { prompt: "x", modelId: "gpt-4o", mode: "ASK", workspace: workspace(), sessionId: other })).body.code).toBe("CONVERSATION_BUSY");
    release();
    model.gate = undefined;
    await collectTaskEvents(baseUrl, running.body.taskId);
  }, 60000);
});
