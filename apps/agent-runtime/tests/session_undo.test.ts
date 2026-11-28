import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Server } from "http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { ModelProvider, ModelRequest, ModelResponse } from "@comu/model-core";
import { loadSession } from "@comu/session-store";
import { createRuntimeApp } from "../src/server";
import { collectTaskEvents } from "./helpers/sse";

/**
 * Block 6: undo a turn.
 *
 * A real task, through the real tools, changes the workspace four ways: an edit, a whole-file
 * rewrite of a CRLF file, a file created with create_file, and a new file written with write_file
 * (which the change set records as MODIFY with no original, so only the checkpoint knows it is new).
 * Undo must put the workspace back byte for byte, and must refuse, changing nothing, whenever it
 * cannot prove a file is safe to put back.
 */

class ScriptedModel implements ModelProvider {
  id = "scripted";
  name = "Scripted";
  private queue: ModelResponse[] = [];
  gate?: Promise<void>;
  script(...responses: ModelResponse[]) {
    this.queue = [...responses];
  }
  getCapabilities() {
    return { toolCalling: true, streaming: false, reasoning: false, vision: false, structuredOutput: true, maxContextTokens: 128000 };
  }
  async generate(_req: ModelRequest): Promise<ModelResponse> {
    if (this.gate) await this.gate;
    return this.queue.shift() ?? { text: "Done." };
  }
}

const call = (id: string, name: string, args: Record<string, unknown>): ModelResponse => ({
  text: "",
  toolCalls: [{ id, name, arguments: args }]
});

const ORIGINAL: Record<string, string> = {
  "README.md": "# fixture\n",
  "src/a.ts": "export function greet(name: string) {\n  return `Hello, ${name}`;\n}\n",
  "src/b.txt": "line one\r\nline two\r\nline three\r\n"
};

describe("undoing a turn", () => {
  let workspace: string;
  let sessionDir: string;
  let server: Server | undefined;
  let baseUrl: string;
  let model: ScriptedModel;

  const snapshot = () => {
    const out: Record<string, string> = {};
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else out[path.relative(workspace, full).split(path.sep).join("/")] = fs.readFileSync(full, "utf8");
      }
    };
    walk(workspace);
    return out;
  };

  const undo = async (body: Record<string, unknown> = {}) => {
    const res = await fetch(`${baseUrl}/v1/session/undo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspace: { rootPath: workspace }, ...body })
    });
    return { status: res.status, body: (await res.json()) as any };
  };

  async function runTurn(prompt: string, ...responses: ModelResponse[]) {
    model.script(...responses);
    const res = await fetch(`${baseUrl}/v1/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelId: "scripted-model", prompt, mode: "AGENT", autonomy: "auto", workspace: { rootPath: workspace } })
    });
    expect(res.status).toBe(201);
    const { taskId } = (await res.json()) as { taskId: string };
    await collectTaskEvents(baseUrl, taskId, {}, 30000);
    return taskId;
  }

  /** The turn that makes all four kinds of change. */
  const fourChanges = () =>
    runTurn(
      "make four changes",
      call("c1", "edit_file", { path: "src/a.ts", edits: [{ oldText: "return `Hello, ${name}`;", newText: "return `Hi, ${name}!`;" }] }),
      call("c2", "write_file", { path: "src/b.txt", content: "rewritten\r\nentirely\r\n" }),
      call("c3", "create_file", { path: "src/new.ts", content: "export const created = true;\n" }),
      call("c4", "write_file", { path: "src/also-new.ts", content: "export const alsoNew = 1;\n" }),
      { text: "Made four changes." }
    );

  beforeEach(async () => {
    workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-undo-ws-")));
    sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-undo-store-"));
    for (const [rel, content] of Object.entries(ORIGINAL)) {
      fs.mkdirSync(path.dirname(path.join(workspace, rel)), { recursive: true });
      fs.writeFileSync(path.join(workspace, rel), content, "utf8");
    }
    model = new ScriptedModel();
    const app = createRuntimeApp({ providerFactory: () => model, sessionStoreDir: sessionDir });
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
    server = undefined;
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(sessionDir, { recursive: true, force: true });
  });

  it("puts the workspace back byte for byte, and deletes only what the turn created", async () => {
    const taskId = await fourChanges();
    const changed = snapshot();
    expect(changed["src/a.ts"]).toContain("Hi, ${name}!");
    expect(changed["src/new.ts"]).toBeDefined();
    expect(changed["src/also-new.ts"]).toBeDefined();

    const preview = await undo({ dryRun: true });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ ok: true, dryRun: true, taskId, userMessage: "make four changes" });
    expect(Object.fromEntries(preview.body.files.map((f: any) => [f.path, f.action]))).toEqual({
      "src/a.ts": "restore",
      "src/b.txt": "restore",
      "src/new.ts": "delete",
      // write_file to a new path is recorded as MODIFY; the checkpoint is what says it was new.
      "src/also-new.ts": "delete"
    });
    expect(snapshot()).toEqual(changed); // a dry run changes nothing

    const done = await undo();
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ ok: true, taskId, recorded: true });
    expect(snapshot()).toEqual(ORIGINAL);

    const session = loadSession(workspace, { baseDir: sessionDir });
    expect(session.turns.find(t => t.taskId === taskId)?.undone?.files.map(f => f.action).sort()).toEqual([
      "deleted",
      "deleted",
      "restored",
      "restored"
    ]);
    expect(Object.keys(session.changeSet)).toEqual([]);

    const again = await undo();
    expect(again.status).toBe(404);
    expect(again.body.code).toBe("NOTHING_TO_UNDO");
  }, 60000);

  it("refuses, changing nothing, when a file was edited after the turn", async () => {
    await fourChanges();
    fs.appendFileSync(path.join(workspace, "src/a.ts"), "// my own edit\n");
    const before = snapshot();

    const res = await undo();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("NOT_RESTORABLE");
    expect(res.body.message).toMatch(/src\/a\.ts: it has changed since the turn/);
    expect(res.body.message).toMatch(/Nothing was changed/);
    expect(res.body.files.find((f: any) => f.path === "src/b.txt").ok).toBe(true);
    // All or nothing: the restorable files were not restored either.
    expect(snapshot()).toEqual(before);
  }, 60000);

  it("undoes turns newest first, and says so when asked out of order", async () => {
    const first = await runTurn("first edit", call("c1", "edit_file", { path: "src/a.ts", edits: [{ oldText: "Hello", newText: "Hey" }] }), { text: "ok" });
    const second = await runTurn("second edit", call("c1", "edit_file", { path: "src/a.ts", edits: [{ oldText: "Hey", newText: "Howdy" }] }), { text: "ok" });

    const early = await undo({ taskId: first });
    expect(early.status).toBe(409);
    expect(early.body.message).toMatch(/a later request changed it again \("second edit"\); undo that one first/);

    expect((await undo({ taskId: second })).status).toBe(200);
    expect(fs.readFileSync(path.join(workspace, "src/a.ts"), "utf8")).toContain("Hey");
    expect((await undo({ taskId: first })).status).toBe(200);
    expect(snapshot()).toEqual(ORIGINAL);
  }, 60000);

  it("refuses while a task is running in the workspace", async () => {
    let release!: () => void;
    model.gate = new Promise<void>(resolve => (release = resolve));
    model.script({ text: "thinking" });
    const res = await fetch(`${baseUrl}/v1/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelId: "scripted-model", prompt: "slow", mode: "AGENT", autonomy: "auto", workspace: { rootPath: workspace } })
    });
    const { taskId } = (await res.json()) as { taskId: string };

    const blocked = await undo();
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe("TASK_RUNNING");

    model.gate = undefined;
    release();
    await collectTaskEvents(baseUrl, taskId, {}, 30000);
  }, 60000);

  it("answers a bad workspace and an unknown turn plainly", async () => {
    const bad = await fetch(`${baseUrl}/v1/session/undo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ workspace: { rootPath: "relative/path" } })
    });
    expect(bad.status).toBe(400);
    const unknown = await undo({ taskId: "task-that-never-ran" });
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("UNKNOWN_TURN");
  }, 60000);
});
