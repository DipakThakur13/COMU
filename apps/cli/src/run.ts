import * as path from "node:path";
import { existsSync, statSync } from "node:fs";
import type { AgentEvent, InteractionRequest, InteractionResponse, ProviderConfig } from "@comu/protocol";
import { interactiveTaskLimits } from "@comu/protocol";
import type { McpManager } from "@comu/tool-mcp";
import { createRuntimeApp, generateRuntimeToken, startRuntimeServer } from "@comu/agent-runtime";
import { defaultBaseDir } from "@comu/session-store";
import type { CommandsCommand, McpCommand, ModelsCommand, RunCommand, SessionsCommand, UndoCommand } from "./args.js";
import { McpApprovals, describeStatus, planMcp, readMcpSources, userConfigFile } from "./mcp.js";
import { describeDeclared, partition, trustKey } from "@comu/mcp-config";
import { HumanRenderer, Paint, Sink, describeApproval, scopeAnswer } from "./render.js";

/**
 * `comu run`, `comu undo` and `comu models`, over COMU's own runtime started inside this process.
 *
 * Not a second implementation of the agent: the runtime the VS Code extension spawns is started
 * here on the loopback interface with a fresh random token, and driven over the same HTTP and
 * event stream. Providers, sessions, verification, approvals, undo, diagnostics and MCP all behave
 * exactly as they do in the editor, and a run from here continues the folder's session there.
 */

export interface CliDeps {
  sink: Sink;
  paint: Paint;
  /** stdout is a terminal a person can answer questions in. */
  interactive: boolean;
  /** Asks the person one question and resolves with their line. Only called when interactive. */
  ask(question: string): Promise<string>;
  env: Record<string, string | undefined>;
  cwd: string;
  /** Text piped to stdin, when there is some. */
  stdinText?: () => Promise<string | undefined>;
  /** Registers a Ctrl-C handler; returns its removal. */
  onInterrupt?: (handler: () => void) => () => void;
  /** Builds the runtime. Tests inject providers through this. */
  createApp?: (token: string) => ReturnType<typeof createRuntimeApp>;
  /** COMU's data folder, where MCP approvals are remembered. Defaults beside the sessions. */
  dataDir?: string;
  /** Where sessions are kept, when not the default: the runtime's createApp must agree. */
  sessionStoreDir?: string;
}

export const dataDirOf = (deps: CliDeps) => deps.dataDir ?? path.dirname(defaultBaseDir());

export const EXIT = { ok: 0, failed: 1, usage: 2, interrupted: 130 } as const;

export interface Runtime {
  base: string;
  token: string;
  request(route: string, method?: string, body?: unknown): Promise<{ status: number; body: any }>;
  close(): Promise<void>;
}

export async function startRuntime(deps: CliDeps): Promise<Runtime> {
  const token = generateRuntimeToken();
  const app = deps.createApp ? deps.createApp(token) : createRuntimeApp({ authToken: token });
  const server = await startRuntimeServer(app, 0);
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };
  return {
    base,
    token,
    async request(route, method = "GET", body) {
      const res = await fetch(`${base}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    },
    async close() {
      await (app.locals.mcp as McpManager | undefined)?.closeAll().catch(() => undefined);
      // The process is about to exit: a task still waiting on its model must not hold it open.
      const closed = new Promise<void>(resolve => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
    }
  };
}

export function workspaceOf(deps: CliDeps, dir: string | undefined): string | undefined {
  const root = path.resolve(deps.cwd, dir ?? ".");
  return existsSync(root) && statSync(root).isDirectory() ? root : undefined;
}

/** Endpoints the environment names; keys themselves are read from the environment by the runtime. */
export function providerConfigFrom(env: Record<string, string | undefined>): Record<string, unknown> | undefined {
  const config: Record<string, unknown> = {};
  if (env.OPENAI_BASE_URL) config.openai = { apiKey: env.OPENAI_API_KEY, endpoint: env.OPENAI_BASE_URL };
  if (env.NVIDIA_BASE_URL) config.nvidia = { apiKey: env.NVIDIA_API_KEY, endpoint: env.NVIDIA_BASE_URL };
  return Object.keys(config).length > 0 ? config : undefined;
}

export async function* events(runtime: Runtime, taskId: string, signal: AbortSignal): AsyncGenerator<AgentEvent & Record<string, any>> {
  const res = await fetch(`${runtime.base}/v1/tasks/${taskId}/events`, { headers: { Authorization: `Bearer ${runtime.token}` }, signal });
  if (!res.ok || !res.body) throw new Error(`The task's event stream could not be opened (HTTP ${res.status}).`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = frame.split("\n").find(l => l.startsWith("data:"));
        if (data) yield JSON.parse(data.slice(5).trim());
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    // Stopped reading at the terminal event (or on Ctrl-C): let go of the connection too.
    await reader.cancel().catch(() => {});
  }
}

const TERMINAL = new Set(["task.completed", "task.failed", "task.cancelled"]);

export async function runCommand(cmd: RunCommand, deps: CliDeps): Promise<number> {
  const { sink, paint } = deps;
  const fail = (message: string, code: number = EXIT.usage) => {
    sink.err(`${paint.red("comu:")} ${message}\n`);
    return code;
  };

  const root = workspaceOf(deps, cmd.cwd);
  if (!root) return fail(`${cmd.cwd ?? deps.cwd} is not a folder.`);
  const prompt = cmd.prompt || ((await deps.stdinText?.()) ?? "").trim();
  if (!prompt) return fail('Say what to do: comu run -m <model> "fix the failing test" (or pipe the prompt in).');
  if (!cmd.model) return fail('Choose a model with --model or COMU_MODEL. "comu models" lists them.');

  // Without a person to ask, nothing is changed unless the caller said so.
  const autonomy = cmd.autonomy ?? (deps.interactive && !cmd.json ? "ask" : "readonly");
  const renderer = cmd.json ? undefined : new HumanRenderer(sink, paint);

  const runtime = await startRuntime(deps);
  const controller = new AbortController();
  let removeInterrupt: (() => void) | undefined;
  try {
    const config = providerConfigFrom(deps.env);
    if (config) await runtime.request("/v1/config", "POST", { providers: config });

    // MCP servers: yours, and the workspace's you have approved (asked here once, in a terminal).
    if (!cmd.noMcp) {
      const plan = await planMcp(readMcpSources(root, deps.env), McpApprovals.in(dataDirOf(deps)), {
        interactive: deps.interactive && !cmd.json,
        ask: deps.ask,
        sink,
        paint
      });
      for (const note of plan.notes) sink.err(`${paint.yellow("comu:")} ${note}
`);
      if (plan.run.length > 0) {
        const configured = await runtime.request("/v1/config/mcp", "POST", { servers: plan.run, sandbox: { mode: cmd.sandbox ?? "auto" }, workspaceRoots: [root] });
        const statuses = (configured.body?.servers ?? []) as Array<import("@comu/protocol").McpServerStatus>;
        if (cmd.json) sink.out(`${JSON.stringify({ type: "comu.mcp", servers: statuses })}\n`);
        else for (const s of statuses) (s.status === "failed" ? sink.err : sink.out)(describeStatus(s, paint));
      }
    }

    // A fresh conversation, when asked: the earlier one is kept, and `comu sessions` lists it.
    if (cmd.newConversation) {
      const fresh = await runtime.request("/v1/sessions/new", "POST", { workspace: { rootPath: root } });
      if (fresh.status !== 200) return fail(fresh.body?.message || `A new conversation could not be started (HTTP ${fresh.status}).`);
    }

    const created = await runtime.request("/v1/tasks", "POST", {
      prompt,
      modelId: cmd.model,
      mode: cmd.mode,
      autonomy,
      workspace: { rootPath: root },
      ...(cmd.sessionId ? { sessionId: cmd.sessionId } : {}),
      // The panel's budget, room to build something real; --max-steps narrows it.
      limits: { ...interactiveTaskLimits(), ...(cmd.maxSteps ? { maxSteps: cmd.maxSteps } : {}), ...(cmd.maxTimeMs ? { maxExecutionTimeMs: cmd.maxTimeMs } : {}) },
      ...(cmd.mapTokens !== undefined ? { repoMap: { maxTokens: cmd.mapTokens } } : {}),
      ...(cmd.sandbox || cmd.sandboxNetwork ? { sandbox: { ...(cmd.sandbox ? { mode: cmd.sandbox } : {}), ...(cmd.sandboxNetwork ? { network: true } : {}) } } : {})
    });
    if (created.status !== 201) return fail(created.body?.message || `The task could not start (HTTP ${created.status}).`);
    const taskId: string = created.body.taskId;
    const conversation: string | undefined = created.body.sessionId;

    renderer?.header([cmd.model, cmd.mode.toLowerCase(), autonomy === "ask" ? "ask before edits" : autonomy === "auto" ? "edit automatically" : "read only", root]);
    renderer?.prompt(prompt);

    let interrupts = 0;
    let interrupted = false;
    removeInterrupt = deps.onInterrupt?.(() => {
      interrupts++;
      interrupted = true;
      if (interrupts === 1) {
        sink.err(paint.dim("\nStopping the task. Press Ctrl-C again to quit at once.\n"));
        // If the task ends on its own first, the runtime may already be closing: nothing to stop then.
        runtime.request(`/v1/tasks/${taskId}/cancel`, "POST").catch(() => {});
      } else {
        controller.abort();
      }
    });

    const changes = new Map<string, { additions: number; deletions: number; operation: string }>();
    let terminal: (AgentEvent & Record<string, any>) | undefined;
    try {
      for await (const event of events(runtime, taskId, controller.signal)) {
        if (cmd.json) sink.out(`${JSON.stringify(event)}\n`);
        else renderer!.event(event);
        if (event.type === "change.created") {
          changes.set(event.path, { additions: event.additions ?? 0, deletions: event.deletions ?? 0, operation: event.operation });
        }
        if (event.type === "interaction.requested") {
          await answer(runtime, taskId, event.interaction as InteractionRequest, cmd, deps);
        }
        if (TERMINAL.has(event.type)) {
          terminal = event;
          break;
        }
      }
    } catch (e: any) {
      if (controller.signal.aborted) return EXIT.interrupted;
      throw e;
    }

    const verification = terminal?.type === "task.completed" ? (terminal.verification as string | undefined) : undefined;
    const status = terminal?.type === "task.completed" ? "completed" : terminal?.type === "task.cancelled" ? "cancelled" : "failed";
    const code =
      status === "cancelled"
        ? interrupted
          ? EXIT.interrupted
          : EXIT.failed
        : status === "failed"
          ? EXIT.failed
          : cmd.requireVerified && verification !== "PASSED"
            ? EXIT.failed
            : EXIT.ok;

    if (cmd.json) {
      sink.out(
        `${JSON.stringify({
          type: "comu.result",
          taskId,
          ...(conversation ? { sessionId: conversation } : {}),
          status,
          verification: verification ?? null,
          finalText: terminal?.finalText ?? null,
          error: terminal?.error ?? null,
          changes: [...changes].map(([file, c]) => ({ path: file, ...c })),
          exitCode: code
        })}\n`
      );
    } else {
      if (changes.size > 0) {
        sink.out(`\n${paint.dim(`Changed ${changes.size} file${changes.size === 1 ? "" : "s"}:`)}\n`);
        for (const [file, c] of changes) sink.out(`  ${file} ${paint.green(`+${c.additions}`)} ${paint.red(`-${c.deletions}`)}\n`);
        sink.out(paint.dim(`Undo with: comu undo${cmd.cwd ? ` -C ${cmd.cwd}` : ""}\n`));
      }
      if (cmd.requireVerified && status === "completed" && verification !== "PASSED") {
        sink.err(`${paint.red("comu:")} the task completed, but COMU's checks did not verify it (${verification ?? "no verification"}), and --require-verified was given.\n`);
      }
    }
    return code;
  } finally {
    removeInterrupt?.();
    await runtime.close();
  }
}

export async function respond(runtime: Runtime, taskId: string, interactionId: string, response: InteractionResponse) {
  await runtime.request(`/v1/tasks/${taskId}/interactions/${interactionId}/respond`, "POST", { response });
}

/** Answers what the task asks: at the prompt when there is a person, and safely when there is not. */
async function answer(runtime: Runtime, taskId: string, interaction: InteractionRequest, cmd: RunCommand, deps: CliDeps) {
  const { sink, paint } = deps;
  const canAsk = deps.interactive && !cmd.json;

  if (interaction.type === "APPROVAL" || interaction.approval) {
    const payload = interaction.approval;
    if (!canAsk) {
      // Leaving the sandbox needs a person whatever the autonomy, so --autonomy auto is no answer there.
      const why = payload?.command?.outsideSandbox
        ? "running a command outside the sandbox always needs a person. Run comu in a terminal to be asked, or pass --sandbox-network if the command only needs the network"
        : "Pass --autonomy auto to allow changes without asking";
      sink.err(`${paint.yellow("comu:")} denied "${payload?.summary ?? interaction.title}": there is no terminal to ask in. ${why}.\n`);
      return respond(runtime, taskId, interaction.interactionId, { type: "DENY" });
    }
    sink.out(`\n${describeApproval(payload, interaction.title, paint)}`);
    const options: Array<{ label: string; response: InteractionResponse; confirm?: string }> = [{ label: "Yes", response: { type: "APPROVE" } }];
    for (const scope of payload?.scopes ?? []) {
      options.push({
        label: scopeAnswer(scope.key),
        response: { type: "APPROVE_SESSION", scopeKey: scope.key },
        ...(scope.key === "writes:*" || scope.key === "dir:/" ? { confirm: "Allow every write for the rest of this task, without asking? [y/N] " } : {})
      });
    }
    options.push({ label: "No", response: { type: "DENY" } });
    options.forEach((o, i) => sink.out(`  ${paint.dim(`${i + 1}.`)} ${o.label}\n`));

    for (;;) {
      // Nothing is preselected: an empty answer is No, never Yes.
      const line = (await deps.ask(`Answer 1-${options.length} (Enter for No): `)).trim();
      const chosen = line === "" ? options[options.length - 1] : options[Number(line) - 1];
      if (!chosen) {
        sink.out(paint.dim(`  Type a number from 1 to ${options.length}.\n`));
        continue;
      }
      if (chosen.confirm && !/^y(es)?$/i.test((await deps.ask(chosen.confirm)).trim())) continue;
      sink.out("\n");
      return respond(runtime, taskId, interaction.interactionId, chosen.response);
    }
  }

  // A question, such as which kind of task this is.
  if (!canAsk) {
    sink.err(`${paint.yellow("comu:")} COMU asked "${interaction.message}" and there is no terminal to answer in; continuing without an answer. Pass --mode to choose.\n`);
    return respond(runtime, taskId, interaction.interactionId, { type: "INPUT", value: "" });
  }
  sink.out(`\n${paint.blue("?")} ${paint.bold(interaction.message || interaction.title)}\n`);
  const options = interaction.options ?? [];
  options.forEach((o, i) => sink.out(`  ${paint.dim(`${i + 1}.`)} ${o}\n`));
  const line = (await deps.ask(options.length ? `Answer 1-${options.length}, or type your own: ` : "Answer: ")).trim();
  const picked = options[Number(line) - 1];
  sink.out("\n");
  return respond(runtime, taskId, interaction.interactionId, { type: "INPUT", value: picked ?? line });
}

export async function undoCommand(cmd: UndoCommand, deps: CliDeps): Promise<number> {
  const { sink, paint } = deps;
  const root = workspaceOf(deps, cmd.cwd);
  if (!root) {
    sink.err(`${paint.red("comu:")} ${cmd.cwd ?? deps.cwd} is not a folder.\n`);
    return EXIT.usage;
  }
  const runtime = await startRuntime(deps);
  try {
    const plan = await runtime.request("/v1/session/undo", "POST", { workspace: { rootPath: root }, ...(cmd.taskId ? { taskId: cmd.taskId } : {}), dryRun: true });
    if (plan.status !== 200) {
      if (cmd.json) sink.out(`${JSON.stringify({ type: "comu.undo", ok: false, ...plan.body })}\n`);
      else {
        sink.err(`${paint.red("comu:")} ${plan.body.message ?? "Nothing was undone."}\n`);
        for (const f of plan.body.files ?? []) if (!f.ok) sink.err(`  ${f.path}: ${f.reason}\n`);
      }
      return EXIT.failed;
    }
    const verbs: Record<string, string> = { restore: "restore", delete: "delete", none: "already gone:" };
    if (!cmd.json) {
      sink.out(`${paint.bold(`Undo "${String(plan.body.userMessage ?? "").slice(0, 80)}"`)}\n`);
      for (const f of plan.body.files) sink.out(`  ${verbs[f.action] ?? f.action} ${f.path}\n`);
    }
    if (cmd.dryRun) {
      if (cmd.json) sink.out(`${JSON.stringify({ type: "comu.undo", dryRun: true, ...plan.body })}\n`);
      return EXIT.ok;
    }
    if (!cmd.yes) {
      if (!deps.interactive) {
        sink.err(`${paint.red("comu:")} pass --yes to undo without a terminal to confirm in.\n`);
        return EXIT.usage;
      }
      if (!/^y(es)?$/i.test((await deps.ask("Put these files back as they were before that turn? [y/N] ")).trim())) {
        sink.out("Nothing was changed.\n");
        return EXIT.ok;
      }
    }
    const done = await runtime.request("/v1/session/undo", "POST", { workspace: { rootPath: root }, taskId: plan.body.taskId });
    if (cmd.json) sink.out(`${JSON.stringify({ type: "comu.undo", ...done.body })}\n`);
    else if (done.status === 200) sink.out(`${paint.green("●")} Done: ${done.body.files.length} file${done.body.files.length === 1 ? "" : "s"} back as before.\n`);
    else sink.err(`${paint.red("comu:")} ${done.body.message}\n`);
    return done.status === 200 ? EXIT.ok : EXIT.failed;
  } finally {
    await runtime.close();
  }
}

export async function modelsCommand(cmd: ModelsCommand, deps: CliDeps): Promise<number> {
  const { sink, paint } = deps;
  const runtime = await startRuntime(deps);
  try {
    const config = providerConfigFrom(deps.env);
    if (config) await runtime.request("/v1/config", "POST", { providers: config });
    const res = await runtime.request("/v1/config/providers");
    const providers: ProviderConfig[] = Array.isArray(res.body) ? res.body : (res.body.providers ?? []);
    if (cmd.json) {
      sink.out(`${JSON.stringify(providers.map(p => ({ providerId: p.providerId, displayName: p.displayName, usable: p.isLocal ? p.status === "CONNECTED" : p.hasCredential, models: p.models.map(m => m.id) })))}\n`);
      return EXIT.ok;
    }
    for (const p of providers) {
      const usable = p.isLocal ? p.status === "CONNECTED" : p.hasCredential;
      const why = usable ? "" : p.isLocal ? " (not running)" : " (no key in the environment)";
      sink.out(`${usable ? paint.green("●") : paint.dim("●")} ${paint.bold(p.displayName)}${paint.dim(why)}\n`);
      for (const m of p.models) sink.out(`    ${m.id}${m.name && m.name !== m.id ? paint.dim(`  ${m.name}`) : ""}\n`);
    }
    return EXIT.ok;
  } finally {
    await runtime.close();
  }
}

/** `comu commands`: the custom slash commands a message in this folder can run, and any left out. */
export async function commandsCommand(cmd: CommandsCommand, deps: CliDeps): Promise<number> {
  const { sink, paint } = deps;
  const root = workspaceOf(deps, cmd.cwd);
  if (!root) {
    sink.err(`${paint.red("comu:")} ${cmd.cwd ?? deps.cwd} is not a folder.\n`);
    return EXIT.usage;
  }
  const runtime = await startRuntime(deps);
  try {
    const res = await runtime.request("/v1/commands/list", "POST", { workspace: { rootPath: root } });
    const commands: Array<{ name: string; description?: string; argumentHint?: string; source: string; file: string }> = res.body?.commands ?? [];
    const problems: string[] = res.body?.problems ?? [];
    if (cmd.json) {
      sink.out(`${JSON.stringify({ commands, problems })}\n`);
      return EXIT.ok;
    }
    if (commands.length === 0) sink.out("No custom commands here. Save a prompt as .comu/commands/<name>.md and run it as /<name>.\n");
    for (const c of commands) {
      sink.out(`${paint.bold(`/${c.name}`)}${c.argumentHint ? ` ${paint.dim(c.argumentHint)}` : ""}${c.description ? `  ${c.description}` : ""}\n    ${paint.dim(`${c.source === "project" ? "project" : "yours"} · ${c.file}`)}\n`);
    }
    for (const problem of problems) sink.err(`${paint.yellow("comu:")} ${problem}\n`);
    return EXIT.ok;
  } finally {
    await runtime.close();
  }
}

/**
 * `comu sessions`: the folder's conversations, and starting or resuming one. The same
 * conversations as the panel's history and an editor's thread list.
 */
export async function sessionsCommand(cmd: SessionsCommand, deps: CliDeps): Promise<number> {
  const { sink, paint } = deps;
  const root = workspaceOf(deps, cmd.cwd);
  if (!root) {
    sink.err(`${paint.red("comu:")} ${cmd.cwd ?? deps.cwd} is not a folder.\n`);
    return EXIT.usage;
  }
  const runtime = await startRuntime(deps);
  try {
    const workspace = { rootPath: root };
    if (cmd.action === "new" || cmd.action === "resume") {
      const res =
        cmd.action === "new"
          ? await runtime.request("/v1/sessions/new", "POST", { workspace })
          : await runtime.request("/v1/sessions/resume", "POST", { workspace, sessionId: cmd.sessionId });
      if (res.status !== 200) {
        sink.err(`${paint.red("comu:")} ${res.body?.message ?? `HTTP ${res.status}`}\n`);
        return res.status === 404 ? EXIT.usage : EXIT.failed;
      }
      if (cmd.json) sink.out(`${JSON.stringify(res.body)}\n`);
      else sink.out(cmd.action === "new" ? `Started a new conversation. The next message here starts from nothing.\n` : `Resumed ${res.body.sessionId} (${res.body.turns} message${res.body.turns === 1 ? "" : "s"}). The next message here continues it.\n`);
      return EXIT.ok;
    }
    const res = await runtime.request("/v1/sessions/list", "POST", { workspace });
    const conversations: Array<{ sessionId: string; title: string; updatedAt: string; turns: number; current: boolean }> = res.body?.conversations ?? [];
    if (cmd.json) {
      sink.out(`${JSON.stringify(conversations)}\n`);
      return EXIT.ok;
    }
    if (conversations.length === 0) {
      sink.out("No conversations in this folder yet.\n");
      return EXIT.ok;
    }
    for (const c of conversations) {
      const mark = c.current ? paint.signal("●") : paint.dim("○");
      sink.out(`${mark} ${paint.bold(c.title)}\n    ${paint.dim(`${c.sessionId} · ${c.turns} message${c.turns === 1 ? "" : "s"} · ${c.updatedAt.slice(0, 16).replace("T", " ")}${c.current ? " · current" : ""}`)}\n`);
    }
    sink.out(paint.dim("\ncomu sessions resume <id> continues one; comu sessions new starts afresh.\n"));
    return EXIT.ok;
  } finally {
    await runtime.close();
  }
}

/** `comu mcp`: every server a run here would consider, whose it is, and whether it would start. */
export async function mcpCommand(cmd: McpCommand, deps: CliDeps): Promise<number> {
  const { sink, paint } = deps;
  const root = workspaceOf(deps, cmd.cwd);
  if (!root) {
    sink.err(`${paint.red("comu:")} ${cmd.cwd ?? deps.cwd} is not a folder.\n`);
    return EXIT.usage;
  }
  const sources = readMcpSources(root, deps.env);
  const approvals = McpApprovals.in(dataDirOf(deps));
  const decisions = approvals.read();
  const decided = partition(sources.servers, decisions, sources.roots, true);
  const rows = sources.servers.map(server => {
    const blocked = decided.blocked.find(b => b.server === server);
    const state =
      server.scope === "user"
        ? "yours: starts"
        : decisions[trustKey(sources.roots.get(server) ?? "", server)] === "allow"
          ? "approved: starts"
          : blocked
            ? `not started: ${blocked.reason}`
            : "waiting for your approval (run comu in a terminal)";
    return { name: server.name, scope: server.scope, source: server.source, state, runs: describeDeclared(server) };
  });
  if (cmd.json) {
    sink.out(`${JSON.stringify({ servers: rows, problems: sources.problems, userConfig: userConfigFile(deps.env) })}\n`);
    return EXIT.ok;
  }
  if (rows.length === 0) {
    sink.out(`No MCP servers. Add yours to ${userConfigFile(deps.env)} (as in .mcp.json), or to comu.mcp.servers in VS Code's user settings.\n`);
  }
  for (const r of rows) {
    sink.out(`${r.state.startsWith("not") ? paint.red("●") : r.state.startsWith("waiting") ? paint.blue("●") : paint.signal("●")} ${paint.bold(r.name)} ${paint.dim(`· ${r.source} · ${r.state}`)}\n  ${paint.dim(r.runs)}\n`);
  }
  for (const problem of sources.problems) sink.err(`${paint.yellow("comu:")} ${problem}\n`);
  return EXIT.ok;
}
