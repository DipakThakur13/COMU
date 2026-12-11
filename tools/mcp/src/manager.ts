import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildConfinement, confineCommand, detectSandbox } from "@comu/sandbox";
import type { CommandConfinement } from "@comu/tool-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { McpServerConfig, McpServerStatus } from "@comu/protocol";
import { AgentTool, throwIfAborted } from "@comu/tool-core";
import { displayName, mcpToolName } from "./naming.js";
import { interpretResult, McpCallResult } from "./result.js";

/**
 * The MCP servers COMU is connected to, and their tools as COMU tools.
 *
 * Only servers the person trusted reach here; the extension decides which (a workspace's own
 * declarations need approving once, and never run in a workspace VS Code does not trust). This
 * connects to them, keeps their tool lists current, and offers each tool to the agent through the
 * same contract, approval gate and journal as COMU's own tools.
 *
 * A stdio server is started with a minimal environment (the SDK's safe list: PATH, HOME and the
 * like) plus what its definition sets, never the runtime's own: the runtime holds the session token,
 * and no credential reaches a process COMU starts unless the person put it in that server's env.
 *
 * And in the operating system's sandbox, as commands are (decision 0021): a server is a program
 * that keeps running, often fetched by `npx -y` from a definition a repository wrote. It can read the
 * file system but not the person's credentials or agent sockets, and write only its own folder, the
 * workspace folders, caches and a private /tmp. It keeps the network unless its definition says
 * otherwise, since most servers exist to reach one. A server in the person's own settings may opt out
 * (`"sandbox": false`); a server a workspace declares cannot.
 */

/** How stdio servers are confined; the same modes as a task's commands. */
export interface McpSandboxSettings {
  mode: "auto" | "required" | "off";
  /** The workspace folders, writable for servers besides their own folder. */
  workspaceRoots?: string[];
  /** Hidden from servers besides credentials: COMU's own data. */
  hide?: string[];
}

export interface McpManagerOptions {
  /** How long a server may take to start and answer initialize. */
  connectTimeoutMs?: number;
  /** How long one tool call may take. */
  callTimeoutMs?: number;
  clientName?: string;
  clientVersion?: string;
}

interface McpToolInfo {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: { type?: string; [key: string]: unknown };
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean };
}

interface Connection {
  config: McpServerConfig;
  key: string;
  status: McpServerStatus["status"];
  error?: string;
  client?: Client;
  transport?: Transport;
  tools: McpToolInfo[];
  stderrTail: string;
  closing: boolean;
  confinement?: CommandConfinement;
  /** A private temporary folder, for a sandbox that does not make its own. */
  tmpDir?: string;
}

/** Descriptions are the server's words in the model's prompt: bounded, and marked as the server's. */
const MAX_DESCRIPTION_CHARS = 1024;
const MAX_STDERR_TAIL = 2000;

/** A server's identity: its definition, and for a stdio server how it is confined (a change restarts it). */
const keyOf = (config: McpServerConfig, sandbox?: McpSandboxSettings) =>
  createHash("sha256").update(JSON.stringify({ config, sandbox: config.type === "stdio" ? sandbox : undefined })).digest("hex");

export class McpManager {
  private readonly connections = new Map<string, Connection>();
  private readonly connectTimeoutMs: number;
  private readonly callTimeoutMs: number;
  private readonly clientInfo: { name: string; version: string };
  private sandbox?: McpSandboxSettings;

  constructor(options: McpManagerOptions = {}) {
    this.connectTimeoutMs = options.connectTimeoutMs ?? 15_000;
    this.callTimeoutMs = options.callTimeoutMs ?? 120_000;
    this.clientInfo = { name: options.clientName ?? "comu", version: options.clientVersion ?? "0.4.0" };
  }

  /**
   * Makes the connected set match `configs`: servers no longer listed, or whose definition changed,
   * are stopped; new ones are started. Resolves once every new server has connected or failed.
   */
  async configure(configs: McpServerConfig[], sandbox?: McpSandboxSettings): Promise<McpServerStatus[]> {
    this.sandbox = sandbox;
    const wanted = new Map<string, McpServerConfig>();
    for (const config of configs) {
      const name = displayName(config.name);
      if (name && !wanted.has(name)) wanted.set(name, { ...config, name });
    }

    for (const [name, connection] of this.connections) {
      const next = wanted.get(name);
      if (!next || keyOf(next, this.sandbox) !== connection.key) {
        await this.close(connection);
        this.connections.delete(name);
      }
    }

    const starting: Array<Promise<void>> = [];
    for (const [name, config] of wanted) {
      if (this.connections.has(name)) continue;
      const connection: Connection = { config, key: keyOf(config, this.sandbox), status: "connecting", tools: [], stderrTail: "", closing: false };
      this.connections.set(name, connection);
      starting.push(this.connect(connection));
    }
    await Promise.all(starting);
    return this.status();
  }

  status(): McpServerStatus[] {
    return [...this.connections.values()].map(c => ({
      name: c.config.name,
      type: c.config.type,
      status: c.status,
      ...(c.error ? { error: c.error } : {}),
      tools: c.tools.map(t => ({ name: t.name, ...(t.title ? { title: t.title } : {}), readOnly: t.annotations?.readOnlyHint === true })),
      ...(c.confinement?.kind === "bubblewrap" || c.confinement?.kind === "seatbelt" ? { sandbox: c.confinement.kind } : {}),
      ...(c.confinement?.kind === "none" ? { unconfined: c.confinement.reason } : {})
    }));
  }

  /** Every connected server's tools, as COMU tools. Built fresh for each task. */
  tools(): AgentTool[] {
    const out: AgentTool[] = [];
    const used = new Set<string>();
    for (const connection of this.connections.values()) {
      if (connection.status !== "connected" || !connection.client) continue;
      for (const tool of connection.tools) {
        let name = mcpToolName(connection.config.name, tool.name);
        for (let i = 2; used.has(name); i++) name = `${mcpToolName(connection.config.name, tool.name).slice(0, 60)}_${i}`;
        used.add(name);
        out.push(this.adapt(connection, tool, name));
      }
    }
    return out;
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.connections.values()].map(c => this.close(c)));
    this.connections.clear();
  }

  private adapt(connection: Connection, tool: McpToolInfo, name: string): AgentTool {
    const server = connection.config.name;
    const readOnly = tool.annotations?.readOnlyHint === true;
    const said = (tool.description || tool.annotations?.title || tool.title || tool.name).trim();
    const description = `(From the MCP server "${server}".) ${said.length > MAX_DESCRIPTION_CHARS ? `${said.slice(0, MAX_DESCRIPTION_CHARS)}...` : said}`;
    const inputSchema = tool.inputSchema && typeof tool.inputSchema === "object" ? { type: "object", ...tool.inputSchema } : { type: "object", properties: {} };
    const callTimeoutMs = this.callTimeoutMs;

    return {
      name,
      description,
      // A server's own claim, which is all there is: read-only tools may be used on read-only tasks
      // and run without approval; anything else is treated as acting on the world.
      capabilities: readOnly ? ["read"] : ["execute"],
      // A tool its server marks destructive asks a person every time, whatever the autonomy.
      ...(!readOnly && tool.annotations?.destructiveHint === true ? { requiresApproval: "always" as const } : {}),
      inputSchema,
      origin: { kind: "mcp", server, tool: tool.name },
      execute: async (args: unknown, context) => {
        throwIfAborted(context.abortSignal, name);
        const client = connection.client;
        if (connection.status !== "connected" || !client) {
          throw new Error(`The MCP server "${server}" is not connected${connection.error ? `: ${connection.error}` : ""}.`);
        }
        const result = (await client.callTool(
          { name: tool.name, arguments: (args && typeof args === "object" ? args : {}) as Record<string, unknown> },
          undefined,
          { signal: context.abortSignal, timeout: callTimeoutMs }
        )) as McpCallResult;
        return interpretResult(result);
      }
    };
  }

  private async connect(connection: Connection): Promise<void> {
    try {
      connection.confinement = await this.confine(connection);
      if (connection.confinement?.kind === "refuse") {
        connection.status = "failed";
        connection.error = `Not started: it must run in a sandbox, and ${connection.confinement.reason.charAt(0).toLowerCase()}${connection.confinement.reason.slice(1)}`;
        return;
      }
      const transport = this.transportFor(connection);
      connection.transport = transport;
      const client = new Client(this.clientInfo, { capabilities: {} });
      connection.client = client;
      client.onclose = () => {
        if (connection.closing) return;
        connection.status = "failed";
        connection.error = this.describeExit(connection);
      };
      client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
        await this.refreshTools(connection).catch(() => undefined);
      });
      await client.connect(transport, { timeout: this.connectTimeoutMs });
      await this.refreshTools(connection);
      connection.status = "connected";
    } catch (e: any) {
      connection.status = "failed";
      connection.error = `${e?.message || String(e)}${connection.stderrTail ? ` (stderr: ${connection.stderrTail.trim().slice(-300)})` : ""}`;
      await this.close(connection).catch(() => undefined);
      connection.closing = false;
    }
  }

  /** How a stdio server is confined, or why it is not; undefined for an HTTP server. */
  private async confine(connection: Connection): Promise<CommandConfinement | undefined> {
    const { config } = connection;
    const settings = this.sandbox;
    if (config.type !== "stdio" || !settings) return undefined;
    if (settings.mode === "off") return { kind: "none", reason: "The sandbox is turned off in settings." };
    if (config.sandbox === false && config.scope === "user") return { kind: "none", reason: "Turned off for this server in your settings." };
    const availability = await detectSandbox();
    if (!availability.available) return settings.mode === "required" ? { kind: "refuse", reason: availability.reason } : { kind: "none", reason: availability.reason };
    if (availability.kind === "seatbelt" || !(config.cwd ?? settings.workspaceRoots?.[0])) {
      connection.tmpDir = mkdtempSync(path.join(os.tmpdir(), "comu-mcp-"));
    }
    const [dataDir, ...extraHidden] = settings.hide ?? [];
    return buildConfinement(availability, {
      workspaceRoot: config.cwd ?? settings.workspaceRoots?.[0] ?? connection.tmpDir!,
      extraWritable: settings.workspaceRoots ?? [],
      network: config.network !== false,
      ...(dataDir ? { dataDir } : {}),
      extraHidden,
      ...(availability.kind === "seatbelt" && connection.tmpDir ? { tmpDir: connection.tmpDir } : {})
    });
  }

  private transportFor(connection: Connection): Transport {
    const { config } = connection;
    if (config.type === "stdio") {
      let command = config.command;
      let args = config.args ?? [];
      const env: Record<string, string> = { ...getDefaultEnvironment(), ...(config.env ?? {}) };
      const sandbox = connection.confinement;
      if (sandbox && (sandbox.kind === "bubblewrap" || sandbox.kind === "seatbelt")) {
        const wrapped = confineCommand(sandbox, command, args, config.cwd ?? process.cwd());
        command = wrapped.command;
        args = wrapped.args;
        Object.assign(env, wrapped.env);
        for (const name of wrapped.unset) delete env[name];
      }
      const transport = new StdioClientTransport({
        command,
        args,
        env,
        ...(config.cwd ? { cwd: config.cwd } : {}),
        stderr: "pipe"
      });
      transport.stderr?.on("data", (chunk: Buffer) => {
        connection.stderrTail = (connection.stderrTail + chunk.toString("utf8")).slice(-MAX_STDERR_TAIL);
      });
      return transport;
    }
    return new StreamableHTTPClientTransport(new URL(config.url), config.headers ? { requestInit: { headers: config.headers } } : undefined);
  }

  private async refreshTools(connection: Connection): Promise<void> {
    const client = connection.client;
    if (!client) return;
    const tools: McpToolInfo[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const listed = await client.listTools(cursor ? { cursor } : undefined, { timeout: this.connectTimeoutMs });
      tools.push(...(listed.tools as McpToolInfo[]));
      cursor = listed.nextCursor;
      if (!cursor) break;
    }
    connection.tools = tools;
  }

  private describeExit(connection: Connection): string {
    const tail = connection.stderrTail.trim().slice(-300);
    return `The server stopped${tail ? `: ${tail}` : "."}`;
  }

  private async close(connection: Connection): Promise<void> {
    connection.closing = true;
    try {
      await connection.client?.close();
    } catch {
      // already gone
    }
    try {
      await connection.transport?.close();
    } catch {
      // already gone
    }
    if (connection.tmpDir) {
      rmSync(connection.tmpDir, { recursive: true, force: true });
      connection.tmpDir = undefined;
    }
  }
}
