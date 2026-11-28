import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Server } from "http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectSandbox } from "@comu/sandbox";
import { createRuntimeApp } from "../src/server";

/** The MCP route with sandbox settings: a stdio server confined by default, bad settings refused. */
const PROBE = path.resolve(__dirname, "../../../tools/mcp/tests/fixtures/probe_server.mjs");
const sandboxed = (await detectSandbox()).available && process.platform === "linux";

describe("MCP servers and the sandbox, through the runtime", () => {
  let server: Server;
  let baseUrl: string;
  let sessionDir: string;
  let app: ReturnType<typeof createRuntimeApp>;

  beforeAll(async () => {
    sessionDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-rt-mcp-sb-"));
    app = createRuntimeApp({ sessionStoreDir: sessionDir });
    await new Promise<void>(resolve => {
      server = app.listen(0, "127.0.0.1", () => {
        baseUrl = `http://127.0.0.1:${(server.address() as any).port}`;
        resolve();
      });
    });
  });
  afterAll(async () => {
    await (app.locals.mcp as any)?.closeAll();
    await new Promise<void>(resolve => server.close(() => resolve()));
    fs.rmSync(sessionDir, { recursive: true, force: true });
  });

  const configure = (body: Record<string, unknown>) =>
    fetch(`${baseUrl}/v1/config/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const probe = { name: "probe", type: "stdio", command: process.execPath, args: [PROBE], scope: "workspace" };

  it.skipIf(!sandboxed)("starts a stdio server in the sandbox by default, and says so", async () => {
    const res = await configure({ servers: [probe], workspaceRoots: [sessionDir] });
    const { servers } = (await res.json()) as any;
    expect(servers[0]).toMatchObject({ name: "probe", status: "connected", sandbox: "bubblewrap" });
    const off = (await (await configure({ servers: [probe], sandbox: { mode: "off" } })).json()) as any;
    expect(off.servers[0]).toMatchObject({ status: "connected", unconfined: "The sandbox is turned off in settings." });
  }, 30000);

  it("refuses settings it does not understand", async () => {
    for (const body of [
      { servers: [probe], sandbox: { mode: "strict" } },
      { servers: [{ ...probe, scope: "everyone" }] },
      { servers: [{ ...probe, sandbox: "no" }] }
    ]) {
      const res = await configure(body);
      expect(res.status).toBe(400);
    }
  });
});
