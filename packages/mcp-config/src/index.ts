import { createHash } from "node:crypto";
import type { McpServerConfig } from "@comu/protocol";

/**
 * Where MCP server definitions come from, and which of them COMU may start.
 *
 * Pure: an adapter reads the files and settings and asks the person (the VS Code extension's
 * mcp_controller.ts, the CLI's mcp.ts); this decides, the same way for both. The rule it encodes:
 *
 *   - Servers in the person's own user settings (comu.mcp.servers) are theirs: they run.
 *   - Servers a workspace declares (.mcp.json, .vscode/mcp.json, or comu.mcp.servers in the
 *     workspace's settings) came with the repository. A stdio server is a command line, so starting
 *     one unasked would let any cloned repository run code on the person's machine. Each runs only
 *     once the person has approved that exact definition, and never in a workspace VS Code itself
 *     does not trust. Changing a definition asks again.
 */

export type ServerScope = 'user' | 'workspace';

export interface DeclaredServer {
  name: string;
  scope: ServerScope;
  /** Where it was declared, as a person would find it: "User settings", ".mcp.json", ... */
  source: string;
  /** The definition as written, before variables are substituted: what is shown and trusted. */
  declared: unknown;
  config: McpServerConfig;
}

export interface ParseResult {
  servers: DeclaredServer[];
  /** Definitions that could not be used, with why, for the person to fix. */
  problems: string[];
}

/** JSON with comments and trailing commas, as VS Code's own configuration files allow. */
export function parseJsonc(text: string): unknown {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') {
        out += text[++i] ?? '';
      } else if (c === '"') {
        inString = false;
      }
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/** The servers in an MCP config file: `mcpServers` (.mcp.json) or `servers` (.vscode/mcp.json). */
export function parseConfigFile(text: string, source: string, root: string, env: Record<string, string | undefined>): ParseResult {
  let data: any;
  try {
    data = parseJsonc(text);
  } catch (e: any) {
    return { servers: [], problems: [`${source} is not valid JSON: ${e?.message || e}`] };
  }
  const map = data?.mcpServers ?? data?.servers;
  return parseServersMap(map, 'workspace', source, root, env);
}

export function parseServersMap(
  map: unknown,
  scope: ServerScope,
  source: string,
  root: string,
  env: Record<string, string | undefined>
): ParseResult {
  const servers: DeclaredServer[] = [];
  const problems: string[] = [];
  if (map === undefined || map === null) return { servers, problems };
  if (typeof map !== 'object' || Array.isArray(map)) {
    return { servers, problems: [`${source}: the servers must be an object keyed by server name.`] };
  }
  for (const [name, declared] of Object.entries(map as Record<string, unknown>)) {
    const result = toConfig(name, declared, root, env, scope);
    if (typeof result === 'string') problems.push(`${source}: server "${name}" ${result}`);
    else servers.push({ name, scope, source, declared, config: result });
  }
  return { servers, problems };
}

function toConfig(name: string, raw: any, root: string, env: Record<string, string | undefined>, scope: ServerScope): McpServerConfig | string {
  if (!raw || typeof raw !== 'object') return 'is not an object.';
  const unresolved: string[] = [];
  const sub = (value: string) =>
    value.replace(/\$\{([^}]+)\}/g, (whole, variable: string) => {
      if (variable === 'workspaceFolder') return root;
      if (variable.startsWith('env:')) return env[variable.slice(4)] ?? '';
      unresolved.push(whole);
      return whole;
    });
  const record = (value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, v]) => typeof v === 'string').map(([k, v]) => [k, sub(v as string)]))
      : undefined;

  const type = raw.type ?? (raw.url ? 'http' : raw.command ? 'stdio' : undefined);
  let config: McpServerConfig;
  if (type === 'stdio') {
    if (typeof raw.command !== 'string' || !raw.command.trim()) return 'has no command.';
    if (raw.args !== undefined && (!Array.isArray(raw.args) || raw.args.some((a: unknown) => typeof a !== 'string'))) return 'has args that are not a list of strings.';
    if (raw.sandbox !== undefined && typeof raw.sandbox !== 'boolean') return 'has a sandbox setting that is not true or false.';
    if (raw.network !== undefined && typeof raw.network !== 'boolean') return 'has a network setting that is not true or false.';
    config = {
      name,
      type: 'stdio',
      command: sub(raw.command),
      args: (raw.args ?? []).map(sub),
      ...(record(raw.env) ? { env: record(raw.env) } : {}),
      cwd: typeof raw.cwd === 'string' ? sub(raw.cwd) : root,
      scope,
      // Only the person's own servers may leave the sandbox; a repository's may only tighten it.
      ...(raw.sandbox === false && scope === 'user' ? { sandbox: false } : {}),
      ...(raw.network === false ? { network: false } : {})
    };
  } else if (type === 'http' || type === 'streamable-http') {
    if (typeof raw.url !== 'string') return 'has no url.';
    config = { name, type: 'http', url: sub(raw.url), ...(record(raw.headers) ? { headers: record(raw.headers) } : {}) };
  } else if (type === 'sse') {
    return 'uses the older SSE transport, which COMU does not support; use the streamable HTTP endpoint instead.';
  } else {
    return 'needs either a command (stdio) or a url (http).';
  }
  if (unresolved.length > 0) return `uses ${[...new Set(unresolved)].join(', ')}, which COMU cannot fill in (only \${workspaceFolder} and \${env:NAME}).`;
  return config;
}

/** The key a person's decision about a workspace server is remembered by: the definition itself. */
export function trustKey(root: string, server: DeclaredServer): string {
  return createHash('sha256').update(JSON.stringify({ root, name: server.name, source: server.source, declared: server.declared })).digest('hex');
}

export type TrustDecision = 'allow' | 'deny';

export interface Partition {
  /** What COMU may start. */
  run: McpServerConfig[];
  /** Workspace servers nobody has decided about yet. */
  pending: DeclaredServer[];
  /** Workspace servers that will not run, and why. */
  blocked: Array<{ server: DeclaredServer; reason: string }>;
}

export function partition(
  servers: DeclaredServer[],
  decisions: Record<string, TrustDecision>,
  roots: Map<DeclaredServer, string>,
  workspaceTrusted: boolean
): Partition {
  const result: Partition = { run: [], pending: [], blocked: [] };
  const taken = new Set<string>();
  // The person's own servers first: a workspace cannot shadow one by reusing its name.
  const ordered = [...servers.filter(s => s.scope === 'user'), ...servers.filter(s => s.scope === 'workspace')];
  for (const server of ordered) {
    if (taken.has(server.name)) {
      result.blocked.push({ server, reason: `another server is already named "${server.name}"` });
      continue;
    }
    if (server.scope === 'user') {
      taken.add(server.name);
      result.run.push(server.config);
      continue;
    }
    if (!workspaceTrusted) {
      result.blocked.push({ server, reason: 'this workspace is not trusted in VS Code' });
      continue;
    }
    const decision = decisions[trustKey(roots.get(server) ?? '', server)];
    if (decision === 'allow') {
      taken.add(server.name);
      result.run.push(server.config);
    } else if (decision === 'deny') {
      result.blocked.push({ server, reason: 'you chose not to allow it' });
    } else {
      result.pending.push(server);
    }
  }
  return result;
}

/** One line saying what a server will run, for the person deciding. */
export function describeDeclared(server: DeclaredServer): string {
  const c = server.config;
  return c.type === 'stdio' ? `${c.command} ${(c.args ?? []).join(' ')}`.trim() : c.url;
}
