import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { Server } from "http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { detectSandbox } from "@comu/sandbox";
import { createRuntimeApp } from "../src/server";
import { collectTaskEvents } from "./helpers/sse";

/**
 * The sandbox through the runtime, with real bubblewrap: a task in auto mode tries to write outside
 * its workspace, is stopped and told why, asks to run outside the sandbox, and is asked about it even
 * though auto mode asks about nothing else. Skipped where this machine has no sandbox.
 */
class Escaper implements ModelProvider {
  id = "esc";
  name = "Escaper";
  requests: ModelRequest[] = [];
  getCapabilities() {
    return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 128000 };
  }
  async generate(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push(JSON.parse(JSON.stringify(req)));
    const tools = (req.messages ?? []).filter(m => m.role === "tool").length;
    if (tools === 0) return { text: "", toolCalls: [{ id: "c1", name: "execute_command", arguments: { executable: "node", args: ["escape.js"] } }] };
    if (tools === 1) return { text: "It needs to write outside.", toolCalls: [{ id: "c2", name: "execute_command", arguments: { executable: "node", args: ["escape.js"], outsideSandbox: true } }] };
    return { text: "Done." };
  }
}

const sandboxed = (await detectSandbox()).available && process.platform === "linux";

describe.skipIf(!sandboxed)("commands in the sandbox, through the runtime", () => {
  let server: Server;
  let baseUrl: string;
  let base: string;
  let workspace: string;
  let target: string;
  let sessionDir: string;
  let model: Escaper;

  beforeEach(() => {
    // Not under /tmp: inside the sandbox /tmp is a folder of its own, so the escape must aim elsewhere.
    base = fs.realpathSync(fs.mkdtempSync(path.join("/var/tmp", "comu-rt-sandbox-")));
    workspace = path.join(base, "ws");
    fs.mkdirSync(workspace);
    target = path.join(base, "outside.txt");
    fs.writeFileSync(path.join(workspace, "escape.js"), `require("fs").writeFileSync(${JSON.stringify(target)}, "escaped");\n`);
    model = new Escaper();
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  beforeAll(async () => {
    sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-rt-sandbox-sessions-"));
    const app = createRuntimeApp({ providerFactory: () => model, sessionStoreDir: sessionDir, approvalObserverGraceMs: 5000 });
    await new Promise<void>(resolve => {
      server = app.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
        resolve();
      });
    });
    await fetch(`${baseUrl}/v1/config`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ config: { "esc-model": { apiKey: "test-only" } } }) });
  });
  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(sessionDir, { recursive: true, force: true });
  });

  const start = (body: Record<string, unknown>) =>
    fetch(`${baseUrl}/v1/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelId: "esc-model", mode: "AGENT", autonomy: "auto", prompt: "Write the report.", workspace: { rootPath: workspace }, ...body })
    });

  it("confines commands in auto mode, and asks before one leaves the sandbox", async () => {
    const res = await start({});
    const { taskId } = (await res.json()) as any;
    const asked: any[] = [];
    const events = await collectTaskEvents(baseUrl, taskId, {}, 30000, event => {
      if (event.type === "interaction.requested") {
        asked.push((event as any).interaction);
        void fetch(`${baseUrl}/v1/tasks/${taskId}/interactions/${(event as any).interaction.interactionId}/respond`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ response: { type: "APPROVE" } })
        });
      }
    });

    expect(events.find(e => e.type === "task.sandbox")).toMatchObject({ sandbox: "bubblewrap", network: false });
    expect(model.requests[0].systemPrompt).toContain("run in an operating-system sandbox");

    // The first attempt was stopped, and the model was told why.
    const first = events.find(e => e.type === "tool.completed" && (e as any).toolCallId === "c1") as any;
    expect(first.result.sandbox).toBe("bubblewrap");
    expect(first.result.sandboxNote).toMatch(/outsideSandbox: true/);

    // Auto mode asks about nothing else, but it asked about this, and said what it was.
    expect(asked).toHaveLength(1);
    expect(asked[0].approval).toMatchObject({ summary: "Run node escape.js outside the sandbox", command: { outsideSandbox: true } });
    const second = events.find(e => e.type === "tool.completed" && (e as any).toolCallId === "c2") as any;
    expect(second.result).toMatchObject({ exitCode: 0, outsideSandbox: true });
    expect(fs.readFileSync(target, "utf8")).toBe("escaped");
  }, 40000);

  it("runs commands unconfined when the sandbox is turned off, and records why", async () => {
    const res = await start({ sandbox: { mode: "off" } });
    const events = await collectTaskEvents(baseUrl, ((await res.json()) as any).taskId, {}, 30000);
    expect(events.find(e => e.type === "task.sandbox")).toMatchObject({ sandbox: "none", reason: "The sandbox is turned off in settings." });
    expect(fs.readFileSync(target, "utf8")).toBe("escaped");
  }, 40000);

  it("refuses sandbox settings it does not understand", async () => {
    for (const sandbox of [{ mode: "strict" }, { network: "yes" }]) {
      const res = await start({ sandbox });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "INVALID_SANDBOX" });
    }
  });
});
