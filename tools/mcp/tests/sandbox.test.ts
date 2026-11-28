import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { neverAborted } from "@comu/tool-core";
import { detectSandbox } from "@comu/sandbox";
import type { McpServerConfig } from "@comu/protocol";
import { McpManager, type McpSandboxSettings } from "../src/manager";

/**
 * MCP servers in the sandbox, for real: a server that tries to write outside its folder and read a
 * hidden secret, under bubblewrap. Skipped where this machine has no sandbox. Fixtures live under
 * /var/tmp: inside the sandbox /tmp is a folder of its own.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const PROBE = path.join(here, "fixtures", "probe_server.mjs");
const available = (await detectSandbox()).available && process.platform === "linux";

let base: string;
let workspace: string;
let outside: string;
let secrets: string;
let manager: McpManager;

beforeAll(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(fs.existsSync("/var/tmp") ? "/var/tmp" : process.cwd(), "comu-mcp-sandbox-")));
  workspace = path.join(base, "ws");
  outside = path.join(base, "outside");
  secrets = path.join(base, "secrets");
  for (const dir of [workspace, outside, secrets]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(secrets, "token"), "SECRET");
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));
afterEach(async () => manager?.closeAll());

const probe = (over: Partial<Extract<McpServerConfig, { type: "stdio" }>> = {}): McpServerConfig => ({ name: "probe", type: "stdio", command: process.execPath, args: [PROBE], cwd: workspace, scope: "workspace", ...over });
const settings = (mode: McpSandboxSettings["mode"]): McpSandboxSettings => ({ mode, workspaceRoots: [workspace], hide: [secrets] });

async function call(tool: string, args: Record<string, unknown> = {}): Promise<string> {
  const t = manager.tools().find(x => x.name === `mcp__probe__${tool}`)!;
  try {
    const result: any = await t.execute(args, { taskId: "t", workspace: { rootPath: workspace }, limits: {}, abortSignal: neverAborted() });
    return typeof result === "string" ? result : String(result?.text ?? JSON.stringify(result));
  } catch (e: any) {
    return `ERROR ${e.message}`;
  }
}

describe.skipIf(!available)("MCP servers in the sandbox", () => {
  it("runs a workspace's server confined: its folder writable, the rest not, secrets hidden", async () => {
    manager = new McpManager();
    const [status] = await manager.configure([probe()], settings("auto"));
    expect(status).toMatchObject({ status: "connected", sandbox: "bubblewrap" });
    expect(await call("sandbox")).toContain("bubblewrap");
    expect(await call("write_at", { path: path.join(workspace, "notes.txt") })).toContain("written");
    expect(await call("write_at", { path: path.join(outside, "pwned.txt") })).toContain("EROFS");
    expect(fs.existsSync(path.join(outside, "pwned.txt"))).toBe(false);
    expect(await call("read_at", { path: path.join(secrets, "token") })).toMatch(/ENOENT|EACCES/);
  }, 30000);

  it("lets a server in the person's own settings opt out, and never a workspace's", async () => {
    manager = new McpManager();
    const [own] = await manager.configure([probe({ scope: "user", sandbox: false })], settings("auto"));
    expect(own).toMatchObject({ status: "connected", unconfined: "Turned off for this server in your settings." });
    expect(own.sandbox).toBeUndefined();
    expect(await call("write_at", { path: path.join(outside, "allowed.txt") })).toContain("written");

    const [theirs] = await manager.configure([probe({ scope: "workspace", sandbox: false })], settings("auto"));
    expect(theirs).toMatchObject({ status: "connected", sandbox: "bubblewrap" });
    expect(await call("write_at", { path: path.join(outside, "again.txt") })).toContain("EROFS");
  }, 30000);

  it("restarts a server when how it is confined changes, and says why it runs unconfined", async () => {
    manager = new McpManager();
    await manager.configure([probe()], settings("auto"));
    expect(await call("sandbox")).toContain("bubblewrap");
    const [off] = await manager.configure([probe()], settings("off"));
    expect(off).toMatchObject({ status: "connected", unconfined: "The sandbox is turned off in settings." });
    expect(await call("sandbox")).toContain("none");
  }, 30000);

  it("leaves an HTTP server alone: it is not a process COMU starts", async () => {
    manager = new McpManager({ connectTimeoutMs: 1000 });
    const [status] = await manager.configure([{ name: "remote", type: "http", url: "http://127.0.0.1:9/mcp" }], settings("required"));
    expect(status.sandbox).toBeUndefined();
    expect(status.unconfined).toBeUndefined();
  }, 30000);
});
