import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { Server } from "http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { createRuntimeApp, resolveRepoMapTokens, DEFAULT_REPO_MAP_TOKENS } from "../src/server";
import { collectTaskEvents } from "./helpers/sse";

class RecordingModel implements ModelProvider {
  id = "rec";
  name = "Recording";
  public systemPrompts: string[] = [];
  getCapabilities() {
    return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 128000 };
  }
  async generate(req: ModelRequest): Promise<ModelResponse> {
    this.systemPrompts.push(req.systemPrompt ?? "");
    return { text: "Here is what I found." };
  }
}

describe("the repository map through the runtime", () => {
  let server: Server;
  let baseUrl: string;
  let root: string;
  let sessionDir: string;
  const model = new RecordingModel();

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-rt-map-")));
    fs.mkdirSync(path.join(root, "src"));
    fs.writeFileSync(path.join(root, "src/ledger.ts"), "export class Ledger {\n  post(amount: number) {}\n}\n");
    fs.writeFileSync(path.join(root, "src/report.ts"), "import { Ledger } from './ledger';\nexport function monthlyReport(l: Ledger) { l.post(0); }\n");
    model.systemPrompts = [];
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  beforeAll(async () => {
    sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-rt-map-sessions-"));
    const app = createRuntimeApp({ providerFactory: () => model, sessionStoreDir: sessionDir });
    await new Promise<void>(resolve => {
      server = app.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
        resolve();
      });
    });
    await fetch(`${baseUrl}/v1/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: { "rec-model": { apiKey: "test-only" } } })
    });
  });
  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(sessionDir, { recursive: true, force: true });
  });

  const start = (body: Record<string, unknown>) =>
    fetch(`${baseUrl}/v1/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelId: "rec-model", mode: "ASK", prompt: "how are reports made?", workspace: { rootPath: root }, ...body })
    });

  it("maps the repository by default, focused on the editor's file, cached beside the sessions", async () => {
    const res = await start({ editor: { activeFile: path.join(root, "src/report.ts"), openFiles: [42, path.join(root, "src/ledger.ts")] } });
    expect(res.status).toBe(201);
    const events = await collectTaskEvents(baseUrl, ((await res.json()) as any).taskId);
    const mapped = events.find(e => e.type === "context.repo_mapped") as any;
    expect(mapped).toMatchObject({ budgetTokens: DEFAULT_REPO_MAP_TOKENS, filesIndexed: 2, focusFiles: ["src/ledger.ts", "src/report.ts"] });
    expect(model.systemPrompts[0]).toContain("src/report.ts:\n  2: export function monthlyReport(l: Ledger)");
    // The cache is the runtime's, not the workspace's.
    expect(fs.existsSync(path.join(sessionDir, ".repo-map-cache"))).toBe(true);
    expect(fs.readdirSync(root).sort()).toEqual(["src"]);
  }, 30000);

  it("builds no map when the request turns it off", async () => {
    const res = await start({ repoMap: { maxTokens: 0 } });
    const events = await collectTaskEvents(baseUrl, ((await res.json()) as any).taskId);
    expect(events.some(e => e.type === "context.repo_mapped")).toBe(false);
    expect(model.systemPrompts[0]).not.toContain("## Repository map");
  }, 30000);

  it("refuses a budget it cannot honour, saying what it accepts", async () => {
    for (const maxTokens of [-1, 1.5, "big", 100000]) {
      const res = await start({ repoMap: { maxTokens } });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "INVALID_REPO_MAP" });
    }
    expect(resolveRepoMapTokens(undefined)).toEqual({ ok: true, maxTokens: DEFAULT_REPO_MAP_TOKENS });
    expect(resolveRepoMapTokens({ maxTokens: 512 })).toEqual({ ok: true, maxTokens: 512 });
  });
});
