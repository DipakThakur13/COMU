import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Server } from "http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { ModelMessage, ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { createRuntimeApp } from "../src/server";
import { collectTaskEvents } from "./helpers/sse";

/**
 * Block 7: the editor's diagnostics reach the model after each write.
 *
 * The test plays the extension's part over the real HTTP surface: it says it is there, watches the
 * task's events, and when a change.created arrives it reports diagnostics for exactly the content
 * that change produced (its hash). The model is real enough to show what it was told.
 */
class EditingModel implements ModelProvider {
  id = "scripted";
  name = "Scripted";
  requests: ModelMessage[][] = [];
  getCapabilities() {
    return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 128000 };
  }
  async generate(req: ModelRequest): Promise<ModelResponse> {
    this.requests.push(structuredClone(req.messages ?? []));
    if (this.requests.length === 1) {
      return {
        text: "",
        toolCalls: [{ id: "e1", name: "edit_file", arguments: { path: "src/a.ts", edits: [{ oldText: "return 1;", newText: "return foo;" }] } }]
      };
    }
    return { text: "Done." };
  }
}

describe("diagnostics after an edit", () => {
  let workspace: string;
  let sessionDir: string;
  let server: Server | undefined;
  let baseUrl: string;
  let model: EditingModel;

  beforeEach(async () => {
    workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-diag-ws-")));
    sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-diag-store-"));
    fs.mkdirSync(path.join(workspace, "src"));
    fs.writeFileSync(path.join(workspace, "src/a.ts"), "export function f() {\n  return 1;\n}\n");
    model = new EditingModel();
    const app = createRuntimeApp({
      providerFactory: () => model,
      sessionStoreDir: sessionDir,
      diagnostics: { firstReportTimeoutMs: 3000, settleMs: 50 }
    });
    await new Promise<void>(resolve => {
      server = app.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${(server!.address() as any).port}`;
        resolve();
      });
    });
    await fetch(`${baseUrl}/v1/config`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config: { "scripted-model": { apiKey: "test-only" } } })
    });
  });

  afterEach(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(sessionDir, { recursive: true, force: true });
  });

  const report = (files: unknown[]) =>
    fetch(`${baseUrl}/v1/workspace/diagnostics`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspace: { rootPath: workspace }, files })
    });

  async function runEdit(onChange?: (hash: string) => Promise<unknown>) {
    const res = await fetch(`${baseUrl}/v1/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelId: "scripted-model", prompt: "make f return foo", mode: "AGENT", autonomy: "auto", workspace: { rootPath: workspace } })
    });
    const { taskId } = (await res.json()) as { taskId: string };
    const started = Date.now();
    const events = await collectTaskEvents(baseUrl, taskId, {}, 30000, event => {
      if (event.type === "change.created" && onChange) void onChange((event as any).hash);
    });
    const toolText = String(model.requests[1]?.find(m => m.role === "tool")?.content ?? "");
    return { events, toolText, ms: Date.now() - started };
  }

  it("tells the model what the editor found in the content it just wrote", async () => {
    expect((await report([])).status).toBe(204); // the extension says it is there

    const { events, toolText } = await runEdit(hash =>
      report([
        {
          path: "src/a.ts",
          contentHash: hash,
          diagnostics: [{ severity: "error", message: "Cannot find name 'foo'.", line: 2, column: 10, source: "ts", code: "2304" }]
        }
      ])
    );

    expect(toolText).toContain("VS Code reports 1 error in src/a.ts after this change:");
    expect(toolText).toContain("- error, line 2:10, ts(2304): Cannot find name 'foo'.");
    const reported = events.find(e => e.type === "diagnostics.reported") as any;
    expect(reported).toMatchObject({ path: "src/a.ts", errors: 1, introduced: 1 });
  }, 60000);

  it("ignores diagnostics about any other content of the file", async () => {
    await report([]);
    const { toolText } = await runEdit(() =>
      report([{ path: "src/a.ts", contentHash: "not-what-was-written", diagnostics: [{ severity: "error", message: "stale", line: 1, column: 1 }] }])
    );
    expect(toolText).not.toContain("stale");
  }, 60000);

  it("waits for nothing in a workspace no editor reports for", async () => {
    const { toolText, events, ms } = await runEdit();
    expect(toolText).not.toContain("VS Code");
    expect(events.some(e => e.type === "diagnostics.reported")).toBe(false);
    // Well under the 3s it would have waited for an editor.
    expect(ms).toBeLessThan(2500);
  }, 60000);

  it("refuses a report that is not one", async () => {
    const res = await fetch(`${baseUrl}/v1/workspace/diagnostics`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspace: { rootPath: workspace }, files: "nope" })
    });
    expect(res.status).toBe(400);
  });
});
