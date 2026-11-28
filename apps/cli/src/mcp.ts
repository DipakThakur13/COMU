import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { McpServerStatus } from "@comu/protocol";
import { describeDeclared, parseConfigFile, parseJsonc, parseServersMap, partition, trustKey, type DeclaredServer, type TrustDecision } from "@comu/mcp-config";
import type { Paint, Sink } from "./render.js";

/**
 * MCP servers for a run from the terminal, by the same rule as in VS Code (@comu/mcp-config).
 *
 * Yours: ~/.config/comu/mcp.json (`mcpServers`, as in .mcp.json), and `comu.mcp.servers` from your VS
 * Code user settings, so a server set up for the extension works here too. They run.
 *
 * The workspace's: .mcp.json, .vscode/mcp.json, and `comu.mcp.servers` in .vscode/settings.json. They
 * came with the repository, and a stdio server is a command line, so each runs only once you have
 * approved that exact definition. You are asked once, in a terminal; the answer is remembered (in
 * COMU's data folder, not the repository) until the definition changes. Without a terminal an
 * unapproved server is left out and the run says so.
 */

export interface McpSources {
  servers: DeclaredServer[];
  roots: Map<DeclaredServer, string>;
  problems: string[];
}

const WORKSPACE_FILES = [".mcp.json", ".vscode/mcp.json"];

/** Where VS Code keeps user settings, for the editions people use. */
function vscodeSettingsFiles(env: Record<string, string | undefined>, home: string): string[] {
  const editions = ["Code", "Code - Insiders", "VSCodium"];
  const base =
    process.platform === "darwin"
      ? path.join(home, "Library", "Application Support")
      : process.platform === "win32"
        ? env.APPDATA ?? path.join(home, "AppData", "Roaming")
        : env.XDG_CONFIG_HOME ?? path.join(home, ".config");
  return editions.map(e => path.join(base, e, "User", "settings.json"));
}

export function userConfigFile(env: Record<string, string | undefined>): string {
  const home = env.HOME ?? env.USERPROFILE ?? os.homedir();
  const base = process.platform === "win32" ? env.APPDATA ?? path.join(home, "AppData", "Roaming") : env.XDG_CONFIG_HOME ?? path.join(home, ".config");
  return path.join(base, "comu", "mcp.json");
}

export function readMcpSources(root: string, env: Record<string, string | undefined>): McpSources {
  const home = env.HOME ?? env.USERPROFILE ?? os.homedir();
  const servers: DeclaredServer[] = [];
  const roots = new Map<DeclaredServer, string>();
  const problems: string[] = [];
  const add = (result: { servers: DeclaredServer[]; problems: string[] }) => {
    for (const s of result.servers) {
      servers.push(s);
      roots.set(s, root);
    }
    problems.push(...result.problems);
  };
  const read = (file: string): string | undefined => {
    try {
      return existsSync(file) ? readFileSync(file, "utf8") : undefined;
    } catch {
      return undefined;
    }
  };

  // Yours.
  const own = userConfigFile(env);
  const ownText = read(own);
  if (ownText !== undefined) {
    try {
      const data = parseJsonc(ownText) as any;
      add(parseServersMap(data?.mcpServers ?? data?.servers, "user", own.replace(home, "~"), root, env));
    } catch (e: any) {
      problems.push(`${own} is not valid JSON: ${e?.message || e}`);
    }
  }
  for (const file of vscodeSettingsFiles(env, home)) {
    const text = read(file);
    if (text === undefined) continue;
    try {
      add(parseServersMap((parseJsonc(text) as any)?.["comu.mcp.servers"], "user", "VS Code user settings", root, env));
    } catch {
      // VS Code's own file, possibly mid-edit: not ours to complain about
    }
  }

  // The workspace's.
  for (const file of WORKSPACE_FILES) {
    const text = read(path.join(root, file));
    if (text !== undefined) add(parseConfigFile(text, file, root, env));
  }
  const settings = read(path.join(root, ".vscode", "settings.json"));
  if (settings !== undefined) {
    try {
      add(parseServersMap((parseJsonc(settings) as any)?.["comu.mcp.servers"], "workspace", ".vscode/settings.json", root, env));
    } catch (e: any) {
      problems.push(`.vscode/settings.json is not valid JSON: ${e?.message || e}`);
    }
  }
  return { servers, roots, problems };
}

/** Your decisions about workspace servers, remembered by each definition's trust key. */
export class McpApprovals {
  constructor(private readonly file: string) {}

  static in(dataDir: string): McpApprovals {
    return new McpApprovals(path.join(dataDir, "mcp-approvals.json"));
  }

  read(): Record<string, TrustDecision> {
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8"));
      return data?.version === 1 && data.decisions && typeof data.decisions === "object" ? data.decisions : {};
    } catch {
      return {};
    }
  }

  remember(key: string, decision: TrustDecision): void {
    const decisions = { ...this.read(), [key]: decision };
    mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ version: 1, decisions }, null, 2), { mode: 0o600 });
    renameSync(temp, this.file);
  }
}

export interface McpPlan {
  run: ReturnType<typeof partition>["run"];
  notes: string[];
}

/**
 * Which servers this run starts. A workspace server not yet decided about is asked about when there
 * is a terminal (Enter is no, for this run only), and left out with a note when there is not.
 */
export async function planMcp(
  sources: McpSources,
  approvals: McpApprovals,
  io: { interactive: boolean; ask(q: string): Promise<string>; sink: Sink; paint: Paint }
): Promise<McpPlan> {
  const notes = [...sources.problems];
  let decided = partition(sources.servers, approvals.read(), sources.roots, true);
  const skippedThisRun = new Set<DeclaredServer>();
  for (const server of decided.pending) {
    const key = trustKey(sources.roots.get(server) ?? "", server);
    if (!io.interactive) {
      notes.push(`MCP server "${server.name}" from ${server.source} is not started: it has not been approved. Run comu in a terminal once to approve it.`);
      skippedThisRun.add(server);
      continue;
    }
    const p = io.paint;
    io.sink.out(
      `\n${p.blue("?")} ${p.bold(`This workspace declares an MCP server, "${server.name}" (${server.source}). Start it?`)}\n` +
        `  ${p.dim(describeDeclared(server))}\n` +
        `  ${p.dim("It runs while COMU does, in the sandbox where there is one. Approving remembers this exact definition.")}\n` +
        `  ${p.dim("1.")} Yes, and remember\n  ${p.dim("2.")} Not this time\n  ${p.dim("3.")} Never for this definition\n`
    );
    const answer = (await io.ask("Answer 1-3 (Enter for 2): ")).trim();
    if (answer === "1") approvals.remember(key, "allow");
    else if (answer === "3") approvals.remember(key, "deny");
    else skippedThisRun.add(server);
  }
  decided = partition(sources.servers, approvals.read(), sources.roots, true);
  return { run: decided.run, notes };
}

/** One line per server once started, as the panel's MCP list says it. */
export function describeStatus(status: McpServerStatus, paint: Paint): string {
  if (status.status === "failed") return `${paint.red("●")} MCP ${status.name} could not start: ${status.error ?? "no reason given"}\n`;
  const where = status.sandbox ? "sandboxed" : status.unconfined ? `not sandboxed (${status.unconfined})` : undefined;
  return `${paint.signal("●")} ${paint.dim(`MCP ${status.name} · ${status.tools.length} tool${status.tools.length === 1 ? "" : "s"}${where ? ` · ${where}` : ""}`)}\n`;
}
