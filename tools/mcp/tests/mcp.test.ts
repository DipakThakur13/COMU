import { describe, it, expect, afterEach, beforeAll, afterAll } from "vitest";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { ToolContext } from "@comu/tool-core";
import { McpManager } from "../src/manager.js";
import { mcpToolName, MAX_TOOL_NAME } from "../src/naming.js";
import { interpretResult, resultText, MAX_RESULT_CHARS } from "../src/result.js";
// @ts-expect-error a plain .mjs fixture without types
import { buildServer } from "./fixtures/fixture_server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, "fixtures", "fixture_server.mjs");
const stdio = (over: Record<string, unknown> = {}) => ({ name: "fixture", type: "stdio" as const, command: process.execPath, args: [FIXTURE], ...over });
const ctx = (signal?: AbortSignal): ToolContext => ({
  taskId: "t",
  workspace: { rootPath: here },
  limits: {},
  abortSignal: signal ?? new AbortController().signal
});

describe("naming", () => {
  it("namespaces a tool by its server, in the alphabet providers accept", () => {
    expect(mcpToolName("github", "create_issue")).toBe("mcp__github__create_issue");
    expect(mcpToolName("my server", "do.thing/now")).toBe("mcp__my_server__do_thing_now");
  });

  it("keeps long names within the limit and distinct", () => {
    const a = mcpToolName("a-very-long-server-name-indeed", "an_extremely_long_tool_name_that_goes_on_and_on_1");
    const b = mcpToolName("a-very-long-server-name-indeed", "an_extremely_long_tool_name_that_goes_on_and_on_2");
    expect(a.length).toBeLessThanOrEqual(MAX_TOOL_NAME);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[a-zA-Z0-9_-]+$/);
  });
});

describe("results", () => {
  it("keeps text, names what it cannot show, and bounds the whole", () => {
    expect(
      resultText({
        content: [
          { type: "text", text: "first" },
          { type: "image", mimeType: "image/png", data: "AAAA" },
          { type: "resource_link", uri: "file:///x", name: "x" }
        ]
      })
    ).toBe("first\n\n[image (image/png) returned by the tool, not shown]\n\n[link to x: file:///x]");
    expect(resultText({ content: [{ type: "text", text: "y".repeat(MAX_RESULT_CHARS + 10) }] })).toMatch(/10 more characters not shown/);
  });

  it("reads structured content when there is no text", () => {
    expect(resultText({ content: [], structuredContent: { ok: true } })).toBe('{\n  "ok": true\n}');
  });

  it("turns a server-reported failure into a tool error", () => {
    expect(() => interpretResult({ isError: true, content: [{ type: "text", text: "down" }] })).toThrow("down");
  });
});

describe("McpManager over stdio, against a real server", () => {
  let manager: McpManager;
  afterEach(async () => {
    await manager?.closeAll();
    delete process.env.COMU_TEST_SECRET;
  });

  it("connects, lists the tools, and offers them as COMU tools with their origin", async () => {
    manager = new McpManager();
    const [status] = await manager.configure([stdio()]);
    expect(status).toMatchObject({ name: "fixture", status: "connected" });
    expect(status.tools.map(t => t.name).sort()).toEqual(["add_tool", "create_ticket", "delete_everything", "echo", "env", "fail", "pid", "slow"]);

    const byName = new Map(manager.tools().map(t => [t.name, t]));
    const echo = byName.get("mcp__fixture__echo")!;
    expect(echo.origin).toEqual({ kind: "mcp", server: "fixture", tool: "echo" });
    expect(echo.description).toBe('(From the MCP server "fixture".) Echoes the message back.');
    expect(echo.inputSchema).toMatchObject({ type: "object", properties: { message: { type: "string" } } });
    expect(await echo.execute({ message: "hi" }, ctx())).toBe("echo: hi");
  });

  it("maps what a server says about a tool onto COMU's governance", async () => {
    manager = new McpManager();
    await manager.configure([stdio()]);
    const byName = new Map(manager.tools().map(t => [t.name, t]));
    // Read-only: usable on read-only tasks, no approval.
    expect(byName.get("mcp__fixture__echo")).toMatchObject({ capabilities: ["read"] });
    expect(byName.get("mcp__fixture__echo")!.requiresApproval).toBeUndefined();
    // Anything else acts on the world: asked about under "ask before edits".
    expect(byName.get("mcp__fixture__create_ticket")).toMatchObject({ capabilities: ["execute"] });
    // Destructive: asked about every time, in every autonomy.
    expect(byName.get("mcp__fixture__delete_everything")).toMatchObject({ capabilities: ["execute"], requiresApproval: "always" });
  });

  it("reports a failed call as a failure", async () => {
    manager = new McpManager();
    await manager.configure([stdio()]);
    const fail = manager.tools().find(t => t.name === "mcp__fixture__fail")!;
    await expect(fail.execute({}, ctx())).rejects.toThrow("the ticket system is down");
  });

  it("starts the server without the runtime's environment, with only what its definition sets", async () => {
    process.env.COMU_TEST_SECRET = "should-not-leak";
    manager = new McpManager();
    await manager.configure([stdio({ env: { GIVEN_BY_CONFIG: "1" } })]);
    const env = manager.tools().find(t => t.name === "mcp__fixture__env")!;
    expect(await env.execute({ name: "COMU_TEST_SECRET" }, ctx())).toBe("unset");
    expect(await env.execute({ name: "GIVEN_BY_CONFIG" }, ctx())).toBe("set");
  });

  it("stops a call when the task is cancelled, and refuses one already cancelled", async () => {
    manager = new McpManager();
    await manager.configure([stdio()]);
    const slow = manager.tools().find(t => t.name === "mcp__fixture__slow")!;
    const controller = new AbortController();
    const call = slow.execute({}, ctx(controller.signal));
    setTimeout(() => controller.abort(), 100);
    const started = Date.now();
    await expect(call).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5000);
    await expect(slow.execute({}, ctx(controller.signal))).rejects.toThrow();
  });

  it("follows the server's tool list as it changes", async () => {
    manager = new McpManager();
    await manager.configure([stdio()]);
    await manager.tools().find(t => t.name === "mcp__fixture__add_tool")!.execute({}, ctx());
    for (let i = 0; i < 50 && !manager.tools().some(t => t.name === "mcp__fixture__late"); i++) await new Promise(r => setTimeout(r, 20));
    expect(manager.tools().some(t => t.name === "mcp__fixture__late")).toBe(true);
  });

  it("says why a server could not start, and offers none of its tools", async () => {
    manager = new McpManager({ connectTimeoutMs: 3000 });
    const [status] = await manager.configure([{ name: "broken", type: "stdio", command: process.execPath, args: ["-e", "console.error('missing API key'); process.exit(3)"] }]);
    expect(status.status).toBe("failed");
    expect(status.error).toBeTruthy();
    expect(manager.tools()).toEqual([]);
  });

  it("restarts only a server whose definition changed, and stops one no longer listed", async () => {
    manager = new McpManager();
    const pid = async () => manager.tools().find(t => t.name === "mcp__fixture__pid")!.execute({}, ctx());
    await manager.configure([stdio()]);
    const first = await pid();
    await manager.configure([stdio()]);
    expect(await pid()).toBe(first); // same definition: the same process
    await manager.configure([stdio({ env: { CHANGED: "1" } })]);
    expect(await pid()).not.toBe(first); // a changed definition: a new one
    await manager.configure([]);
    expect(manager.status()).toEqual([]);
    expect(manager.tools()).toEqual([]);
  });
});

describe("McpManager over streamable HTTP, against a real server", () => {
  let httpServer: http.Server;
  let url: string;
  let seenAuth: string | undefined;

  beforeAll(async () => {
    httpServer = http.createServer(async (req, res) => {
      seenAuth = req.headers.authorization;
      let raw = "";
      for await (const chunk of req) raw += chunk;
      // Stateless: a fresh server and transport per request, as the SDK's examples do.
      const server = buildServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, raw ? JSON.parse(raw) : undefined);
    });
    await new Promise<void>(resolve => httpServer.listen(0, "127.0.0.1", () => resolve()));
    url = `http://127.0.0.1:${(httpServer.address() as any).port}/mcp`;
  });
  afterAll(() => new Promise<void>(resolve => httpServer.close(() => resolve())));

  it("connects with the configured headers and calls a tool", async () => {
    const manager = new McpManager();
    try {
      const [status] = await manager.configure([{ name: "remote", type: "http", url, headers: { Authorization: "Bearer test-token" } }]);
      expect(status.status).toBe("connected");
      expect(seenAuth).toBe("Bearer test-token");
      const echo = manager.tools().find(t => t.name === "mcp__remote__echo")!;
      expect(await echo.execute({ message: "over http" }, ctx())).toBe("echo: over http");
    } finally {
      await manager.closeAll();
    }
  });
});
