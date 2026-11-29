import { readFileSync } from "node:fs";
import path from "node:path";
import { interactiveTaskLimits, type AgentEvent, type InteractionRequest, type InteractionResponse, type McpServerConfig, type ProviderConfig, type TaskPlan } from "@comu/protocol";
import { applyUnifiedDiff } from "@comu/diff-engine";
import { listConversations, readConversation } from "@comu/session-store";
import { partition } from "@comu/mcp-config";
import { dataDirOf, events, providerConfigFrom, respond, startRuntime, workspaceOf, type CliDeps, type Runtime } from "../run.js";
import { McpApprovals, readMcpSources } from "../mcp.js";
import { RPC, RpcError, type JsonRpcPeer } from "./jsonrpc.js";
import {
  approvalContent,
  approvalResponse,
  permissionOptions,
  planEntries,
  promptText,
  toolError,
  toolKind,
  toolLocations,
  toolTitle,
  type ContentBlock,
  type ToolCallContent
} from "./translate.js";

/**
 * COMU as an Agent Client Protocol agent (version 1): `comu acp`, started by an editor that
 * speaks ACP (Zed, for one) and spoken to on stdin and stdout.
 *
 * The same runtime, in this process, that `comu run` and the full-screen session use; the same
 * session per folder, so a conversation started in VS Code continues here and the reverse. What
 * the editor shows comes from COMU's events: streamed text and thinking, each tool call with its
 * file and, for an edit, the file before and after; the plan; and every approval as the editor's
 * own permission prompt.
 */

export const ACP_PROTOCOL_VERSION = 1;

export interface AcpOptions {
  model?: string;
  sandbox?: "auto" | "required" | "off";
  sandboxNetwork?: boolean;
  noMcp?: boolean;
  mapTokens?: number;
  version: string;
}

interface Mode {
  id: string;
  name: string;
  description: string;
  mode: "AGENT" | "PLAN" | "ASK";
  autonomy: "ask" | "auto" | "readonly";
}

/** The ways a session can work, as the editor's mode menu offers them. */
export const ACP_MODES: Mode[] = [
  { id: "ask", name: "Ask before edits", description: "Makes changes and runs commands, asking you before each one.", mode: "AGENT", autonomy: "ask" },
  {
    id: "auto",
    name: "Edit automatically",
    description: "Makes changes without asking. Still asks before running a command outside the sandbox, and before every push.",
    mode: "AGENT",
    autonomy: "auto"
  },
  { id: "plan", name: "Plan", description: "Plans the change and changes nothing.", mode: "PLAN", autonomy: "readonly" },
  { id: "read", name: "Read only", description: "Answers questions about the code and changes nothing.", mode: "ASK", autonomy: "readonly" }
];

interface OpenCall {
  tool: string;
  target?: string;
  /** For an edit: the file before it, read when the call started. */
  before?: string;
}

interface Turn {
  taskId?: string;
  cancelled: boolean;
  calls: Map<string, OpenCall>;
  /** Text already sent, so the final answer is not sent twice. */
  sent: string;
  lastRequestId?: string;
  limit?: string;
  plan?: TaskPlan;
  workerCalls: Set<string>;
}

interface Session {
  id: string;
  cwd: string;
  modeId: string;
  model?: string;
  turn?: Turn;
}


export class AcpAgent {
  private runtime?: Runtime;
  private starting?: Promise<Runtime>;
  private readonly sessions = new Map<string, Session>();
  private models: Array<{ value: string; name: string }> = [];
  private callCounter = 0;

  constructor(
    private readonly options: AcpOptions,
    private readonly deps: CliDeps,
    private readonly peer: () => JsonRpcPeer
  ) {}

  // ---------------------------------------------------------------------------------------------
  // Requests and notifications from the editor
  // ---------------------------------------------------------------------------------------------

  async request(method: string, params: any): Promise<unknown> {
    switch (method) {
      case "initialize":
        return this.initialize(params);
      case "authenticate":
        // No authentication of its own: keys come from the environment or the machine's settings.
        return {};
      case "session/new":
        return this.newSession(params);
      case "session/load":
        return this.loadSession(params);
      case "session/list":
        return this.listSessions(params);
      case "session/prompt":
        return this.prompt(params);
      case "session/set_mode":
        return this.setMode(params);
      case "session/set_config_option":
        return this.setConfigOption(params);
      default:
        throw new RpcError(RPC.methodNotFound, `COMU does not offer ${method}.`);
    }
  }

  notification(method: string, params: any): void {
    if (method === "session/cancel") void this.cancel(params?.sessionId);
  }

  /** The editor went away: stop what runs and the runtime with it. */
  async close(): Promise<void> {
    for (const session of this.sessions.values()) {
      if (session.turn?.taskId) await this.runtime?.request(`/v1/tasks/${session.turn.taskId}/cancel`, "POST").catch(() => undefined);
    }
    await this.runtime?.close().catch(() => undefined);
  }

  private async initialize(params: any) {
    if (typeof params?.protocolVersion !== "number") throw new RpcError(RPC.invalidParams, "initialize needs protocolVersion.");
    // Start the runtime now, so the first prompt does not wait for it.
    this.starting ??= this.start();
    return {
      // The version this agent speaks; a client that cannot speak it closes the connection.
      protocolVersion: ACP_PROTOCOL_VERSION,
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: false, audio: false, embeddedContext: true },
        mcpCapabilities: { http: true, sse: false },
        sessionCapabilities: { list: {} }
      },
      authMethods: [],
      agentInfo: { name: "comu", title: "COMU", version: this.options.version }
    };
  }

  private async start(): Promise<Runtime> {
    const runtime = await startRuntime(this.deps);
    const config = providerConfigFrom(this.deps.env);
    if (config) await runtime.request("/v1/config", "POST", { providers: config });
    const res = await runtime.request("/v1/config/providers");
    const providers: ProviderConfig[] = Array.isArray(res.body) ? res.body : (res.body?.providers ?? []);
    this.models = providers
      .filter(p => (p.isLocal ? p.status === "CONNECTED" : p.hasCredential))
      .flatMap(p => p.models.map(m => ({ value: m.id, name: `${m.name ?? m.id} (${p.displayName})` })));
    this.runtime = runtime;
    return runtime;
  }

  private ready(): Promise<Runtime> {
    this.starting ??= this.start();
    return this.starting;
  }

  /**
   * A new thread in the editor is a new COMU conversation in the folder: it starts with no
   * history, and the folder's previous conversation is kept (its thread can be loaded again).
   */
  private async newSession(params: any) {
    const cwd = this.folder(params?.cwd);
    const runtime = await this.ready();
    const fresh = await runtime.request("/v1/sessions/new", "POST", { workspace: { rootPath: cwd } });
    if (fresh.status !== 200) throw new RpcError(RPC.internalError, fresh.body?.message ?? `A new conversation could not be started (HTTP ${fresh.status}).`);
    const session = this.register(fresh.body.sessionId, cwd);
    await this.startMcp(cwd, params?.mcpServers);
    await this.announceCommands(session);
    return { sessionId: session.id, ...this.sessionState(session) };
  }

  /** One of the folder's conversations, replayed as it went. Its next prompt continues it. */
  private async loadSession(params: any) {
    const cwd = this.folder(params?.cwd);
    await this.ready();
    let stored;
    try {
      stored = readConversation(cwd, String(params?.sessionId), this.store());
    } catch {
      throw new RpcError(RPC.resourceNotFound, `There is no COMU conversation ${String(params?.sessionId)} in ${cwd}.`);
    }
    const session = this.register(stored.sessionId, cwd);
    for (const turn of stored.turns) {
      if (turn.textDropped) continue;
      this.update(session.id, { sessionUpdate: "user_message_chunk", content: { type: "text", text: turn.userMessage } });
      const answer = turn.status === "completed" ? turn.finalText : [turn.error ? `(This turn ${turn.status}: ${turn.error})` : `(This turn ${turn.status}.)`, turn.finalText].filter(Boolean).join("\n\n");
      const undone = turn.undone ? "\n\n(Its changes were undone.)" : "";
      if (answer || undone) this.update(session.id, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `${answer ?? ""}${undone}` } });
    }
    await this.startMcp(cwd, params?.mcpServers);
    await this.announceCommands(session);
    return this.sessionState(session);
  }

  /** The folder's conversations, for the editor's history: most recent first. */
  private async listSessions(params: any) {
    const folders = typeof params?.cwd === "string" ? [this.folder(params.cwd)] : [...new Set([...this.sessions.values()].map(s => s.cwd))];
    const sessions = folders.flatMap(cwd =>
      listConversations(cwd, this.store())
        .filter(c => c.turns > 0)
        .map(c => ({ sessionId: c.sessionId, cwd, title: c.title, updatedAt: c.updatedAt }))
    );
    return { sessions: sessions.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)) };
  }

  private store() {
    return { readOnly: true, ...(this.deps.sessionStoreDir ? { baseDir: this.deps.sessionStoreDir } : {}) };
  }

  private setMode(params: any) {
    const session = this.session(params?.sessionId);
    if (!ACP_MODES.some(m => m.id === params?.modeId)) throw new RpcError(RPC.invalidParams, `There is no mode ${String(params?.modeId)}: ${ACP_MODES.map(m => m.id).join(", ")}.`);
    session.modeId = params.modeId;
    return {};
  }

  private setConfigOption(params: any) {
    const session = this.session(params?.sessionId);
    if (params?.configId !== "model") throw new RpcError(RPC.invalidParams, `There is no option ${String(params?.configId)}.`);
    if (!this.models.some(m => m.value === params?.value)) throw new RpcError(RPC.invalidParams, `${String(params?.value)} is not a model COMU can use here.`);
    session.model = params.value;
    return { configOptions: this.configOptions(session) };
  }

  private async cancel(sessionId: unknown) {
    const session = typeof sessionId === "string" ? this.sessions.get(sessionId) : undefined;
    const turn = session?.turn;
    if (!turn) return;
    turn.cancelled = true;
    if (turn.taskId) await this.runtime?.request(`/v1/tasks/${turn.taskId}/cancel`, "POST").catch(() => undefined);
  }

  // ---------------------------------------------------------------------------------------------
  // A prompt turn
  // ---------------------------------------------------------------------------------------------

  private async prompt(params: any): Promise<{ stopReason: string }> {
    const session = this.session(params?.sessionId);
    if (session.turn) throw new RpcError(RPC.invalidRequest, "A prompt is already running in this session. Cancel it first.");
    if (!Array.isArray(params?.prompt)) throw new RpcError(RPC.invalidParams, "session/prompt needs prompt: a list of content blocks.");
    const runtime = await this.ready();
    const text = promptText(params.prompt as ContentBlock[], session.cwd);
    const turn: Turn = { cancelled: false, calls: new Map(), sent: "", workerCalls: new Set() };
    session.turn = turn;
    try {
      if (/^\/undo\s*$/i.test(text)) return await this.undo(session, runtime);
      if (!text) return { stopReason: "end_turn" };
      if (!session.model) {
        this.say(session, "Choose a model first: COMU has none it can use here. Set a provider's key (NVIDIA_API_KEY, OPENAI_API_KEY) or run Ollama, then start the agent again.");
        return { stopReason: "end_turn" };
      }
      const mode = ACP_MODES.find(m => m.id === session.modeId) ?? ACP_MODES[0];
      const created = await runtime.request("/v1/tasks", "POST", {
        prompt: text,
        modelId: session.model,
        mode: mode.mode,
        autonomy: mode.autonomy,
        workspace: { rootPath: session.cwd },
        // This thread's conversation, made current in the folder if another thread's is.
        sessionId: session.id,
        // Someone is watching in their editor, as in the panel.
        limits: interactiveTaskLimits(),
        ...(this.options.mapTokens !== undefined ? { repoMap: { maxTokens: this.options.mapTokens } } : {}),
        ...(this.options.sandbox || this.options.sandboxNetwork
          ? { sandbox: { ...(this.options.sandbox ? { mode: this.options.sandbox } : {}), ...(this.options.sandboxNetwork ? { network: true } : {}) } }
          : {})
      });
      if (created.status !== 201) {
        if (created.status >= 500) throw new RpcError(RPC.internalError, created.body?.message ?? `COMU could not start the task (HTTP ${created.status}).`);
        this.say(session, created.body?.message ?? `COMU could not start the task (HTTP ${created.status}).`);
        return { stopReason: "end_turn" };
      }
      turn.taskId = created.body.taskId as string;
      if (turn.cancelled) await runtime.request(`/v1/tasks/${turn.taskId}/cancel`, "POST").catch(() => undefined);
      return await this.follow(session, turn, runtime);
    } finally {
      session.turn = undefined;
    }
  }

  /** The task's events, as the editor's updates, until it ends. */
  private async follow(session: Session, turn: Turn, runtime: Runtime): Promise<{ stopReason: string }> {
    const stream = new AbortController();
    let ending: { stopReason: string } | RpcError = { stopReason: "end_turn" };
    try {
      for await (const event of events(runtime, turn.taskId!, stream.signal)) {
        const end = this.onEvent(session, turn, event, runtime);
        if (end) {
          ending = end;
          break;
        }
      }
    } finally {
      stream.abort();
    }
    // A cancelled turn says so, however its task ended (spec: MUST return cancelled).
    if (turn.cancelled) return { stopReason: "cancelled" };
    if (ending instanceof RpcError) throw ending;
    return ending;
  }

  /** One event; the turn's end when it ends it. */
  private onEvent(session: Session, turn: Turn, event: AgentEvent & Record<string, any>, runtime: Runtime): { stopReason: string } | RpcError | undefined {
    const id = session.id;
    // A worker's own steps are its business; its start and end are shown as one call.
    if (event.subagentId && !event.type.startsWith("subagent.")) return undefined;

    switch (event.type) {
      case "model.token_delta": {
        if (event.channel !== "main" || !event.delta) return undefined;
        if (event.kind === "reasoning") {
          this.update(id, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: event.delta } });
          return undefined;
        }
        // A new model reply after earlier text starts on a new paragraph, not glued to the last.
        const fresh = event.requestId !== turn.lastRequestId && turn.sent.length > 0 && !turn.sent.endsWith("\n");
        turn.lastRequestId = event.requestId;
        const text = `${fresh ? "\n\n" : ""}${event.delta}`;
        turn.sent += text;
        this.update(id, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
        return undefined;
      }

      case "model_request.succeeded": {
        // A reply that did not stream arrives whole here; the editor gets it as if it had.
        if ((event.channel ?? "main") !== "main") return undefined;
        if (typeof event.reasoning === "string" && event.reasoning.trim()) {
          this.update(id, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: event.reasoning } });
        }
        const reply = typeof event.text === "string" ? event.text.trim() : "";
        if (!reply) return undefined;
        const text = `${turn.sent.length > 0 && !turn.sent.endsWith("\n") ? "\n\n" : ""}${reply}`;
        turn.lastRequestId = event.requestId;
        turn.sent += text;
        this.update(id, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
        return undefined;
      }

      case "tool.started": {
        const toolCallId = String(event.toolCallId ?? `call-${++this.callCounter}`);
        const target = typeof event.target === "string" ? event.target : undefined;
        const call: OpenCall = { tool: event.tool, ...(target ? { target } : {}) };
        if (toolKind(event.tool) === "edit" && target) call.before = readText(path.resolve(session.cwd, target));
        turn.calls.set(toolCallId, call);
        this.update(id, {
          sessionUpdate: "tool_call",
          toolCallId,
          title: toolTitle(event.tool, target),
          kind: toolKind(event.tool),
          status: "in_progress",
          locations: toolLocations(event.tool, target, session.cwd),
          rawInput: target ? { target } : {}
        });
        return undefined;
      }

      case "change.created": {
        // The edit landed: the editor gets the file before and after, and draws the diff itself.
        const abs = path.resolve(session.cwd, String(event.path));
        const entry = [...turn.calls.entries()].reverse().find(([, c]) => c.target && path.resolve(session.cwd, c.target) === abs);
        const after = readText(abs);
        if (!entry || after === undefined) return undefined;
        const [toolCallId, call] = entry;
        this.update(id, { sessionUpdate: "tool_call_update", toolCallId, content: [{ type: "diff", path: abs, oldText: call.before ?? null, newText: after }] });
        return undefined;
      }

      case "tool.completed": {
        const toolCallId = String(event.toolCallId ?? [...turn.calls.keys()].pop() ?? `call-${++this.callCounter}`);
        const call = turn.calls.get(toolCallId);
        turn.calls.delete(toolCallId);
        const error = toolError(event.result);
        const content: ToolCallContent[] = [];
        if (error) content.push({ type: "content", content: { type: "text", text: error } });
        else if (toolKind(event.tool) === "execute") {
          const output = commandOutput(event.result);
          if (output) content.push({ type: "content", content: { type: "text", text: output } });
        }
        this.update(id, {
          sessionUpdate: "tool_call_update",
          toolCallId,
          status: error ? "failed" : "completed",
          ...(content.length ? { content } : {}),
          ...(call ? {} : { title: toolTitle(event.tool, event.target) })
        });
        return undefined;
      }

      case "subagent.started": {
        const toolCallId = `worker-${event.subagentId}`;
        turn.workerCalls.add(toolCallId);
        const goal = event.goal ?? event.task?.goal ?? "";
        this.update(id, {
          sessionUpdate: "tool_call",
          toolCallId,
          title: `${String(event.subagentType ?? "").toLowerCase() || "a"} worker${goal ? `: ${goal}` : ""}`,
          kind: "think",
          status: "in_progress"
        });
        return undefined;
      }

      case "subagent.completed":
      case "subagent.failed":
      case "subagent.cancelled": {
        const toolCallId = `worker-${event.subagentId}`;
        if (!turn.workerCalls.has(toolCallId)) return undefined;
        const summary = event.result?.summary ?? event.error;
        this.update(id, {
          sessionUpdate: "tool_call_update",
          toolCallId,
          status: event.type === "subagent.completed" ? "completed" : "failed",
          ...(summary ? { content: [{ type: "content", content: { type: "text", text: String(summary) } }] } : {})
        });
        return undefined;
      }

      case "plan.created":
      case "plan.updated":
        turn.plan = event.plan as TaskPlan;
        this.sendPlan(id, turn);
        return undefined;

      case "plan.step.started":
      case "plan.step.completed":
      case "plan.step.failed": {
        const step = turn.plan?.steps.find(s => s.id === event.stepId);
        if (!step) return undefined;
        step.status = event.type === "plan.step.started" ? "RUNNING" : event.type === "plan.step.completed" ? "COMPLETED" : "FAILED";
        this.sendPlan(id, turn);
        return undefined;
      }

      case "interaction.requested":
        void this.answer(session, turn, event.interaction as InteractionRequest, runtime);
        return undefined;

      case "agent.limit_reached":
        turn.limit = String(event.limit ?? "");
        return undefined;

      case "task.completed": {
        const final = String(event.finalText ?? "").trim();
        // The answer, unless it streamed in already.
        if (final && !turn.sent.includes(final)) this.say(session, `${turn.sent && !turn.sent.endsWith("\n") ? "\n\n" : ""}${final}`);
        return { stopReason: "end_turn" };
      }

      case "task.cancelled":
        return { stopReason: "cancelled" };

      case "task.failed": {
        const code = String(event.payload?.code ?? "");
        const reason = String(event.payload?.message ?? event.error ?? "the task failed");
        if (code === "LIMIT_REACHED" || turn.limit) {
          this.say(session, `\n\nStopped at its ${LIMIT_WORDS[turn.limit ?? ""] ?? "limit"}. Say "continue" to carry on from where it stopped.`);
          return { stopReason: "max_turn_requests" };
        }
        // The model or its provider failed: an error the editor shows as one.
        if (/PROVIDER|MODEL/.test(code)) return new RpcError(RPC.internalError, reason);
        this.say(session, `\n\nCOMU could not finish: ${reason}`);
        return { stopReason: "end_turn" };
      }
    }
    return undefined;
  }

  /** An approval or a question from the task, as the editor's permission prompt. */
  private async answer(session: Session, turn: Turn, interaction: InteractionRequest, runtime: Runtime) {
    const taskId = turn.taskId!;
    const reply = (response: InteractionResponse) => respond(runtime, taskId, interaction.interactionId, response).catch(() => undefined);
    const payload = interaction.approval;

    if (interaction.type === "APPROVAL" || payload) {
      // The call it is about, already on the editor's screen: the latest open one of that tool.
      let toolCallId = [...turn.calls.entries()].reverse().find(([, c]) => c.tool === payload?.tool)?.[0];
      const filePath = payload?.file ? path.resolve(session.cwd, payload.file.path) : undefined;
      if (!toolCallId) {
        toolCallId = `approval-${interaction.interactionId}`;
        this.update(session.id, { sessionUpdate: "tool_call", toolCallId, title: payload?.summary ?? interaction.title, kind: toolKind(payload?.tool ?? ""), status: "pending" });
      }
      const before = filePath && payload?.file?.operation === "MODIFY" ? (turn.calls.get(toolCallId)?.before ?? readText(filePath)) : undefined;
      try {
        const result = await this.peer().request<{ outcome?: { outcome: string; optionId?: string } }>("session/request_permission", {
          sessionId: session.id,
          toolCall: {
            toolCallId,
            title: payload?.summary ?? interaction.title,
            kind: toolKind(payload?.tool ?? ""),
            status: "pending",
            content: approvalContent(payload, session.cwd, before, applyUnifiedDiff),
            ...(filePath ? { locations: [{ path: filePath }] } : {})
          },
          options: permissionOptions(payload)
        });
        return reply(turn.cancelled ? { type: "DENY" } : approvalResponse(result?.outcome));
      } catch {
        // The editor could not answer: no is the only safe answer.
        return reply({ type: "DENY" });
      }
    }

    // A question with answers to choose from: the same prompt, an answer per option.
    const choices = interaction.options ?? [];
    if (choices.length === 0) return reply({ type: "INPUT", value: "" });
    const toolCallId = `question-${interaction.interactionId}`;
    try {
      const result = await this.peer().request<{ outcome?: { outcome: string; optionId?: string } }>("session/request_permission", {
        sessionId: session.id,
        toolCall: { toolCallId, title: interaction.message || interaction.title, kind: "think", status: "pending" },
        options: choices.map((label, i) => ({ optionId: `answer:${i}`, name: label, kind: "allow_once" }))
      });
      const chosen = result?.outcome?.outcome === "selected" ? Number(String(result.outcome.optionId).replace("answer:", "")) : NaN;
      return reply({ type: "INPUT", value: Number.isInteger(chosen) && choices[chosen] !== undefined ? choices[chosen] : "" });
    } catch {
      return reply({ type: "INPUT", value: "" });
    }
  }

  /** `/undo`: what the last turn changed goes back, after the editor's own prompt says what. */
  private async undo(session: Session, runtime: Runtime): Promise<{ stopReason: string }> {
    // Undo works on the folder's current conversation: make this thread's the current one.
    const current = await runtime.request("/v1/sessions/resume", "POST", { workspace: { rootPath: session.cwd }, sessionId: session.id });
    if (current.status !== 200) {
      this.say(session, current.body?.message ?? "This conversation could not be made current, so nothing was undone.");
      return { stopReason: "end_turn" };
    }
    const plan = await runtime.request("/v1/session/undo", "POST", { workspace: { rootPath: session.cwd }, dryRun: true });
    if (plan.status !== 200) {
      this.say(session, plan.body?.message ?? "Nothing to undo.");
      return { stopReason: "end_turn" };
    }
    const files: Array<{ action: string; path: string }> = plan.body.files ?? [];
    const verbs: Record<string, string> = { restore: "Restore", delete: "Delete", none: "Already gone:" };
    const toolCallId = `undo-${plan.body.taskId}`;
    const title = `Undo "${String(plan.body.userMessage ?? "").slice(0, 80)}"`;
    this.update(session.id, { sessionUpdate: "tool_call", toolCallId, title, kind: "edit", status: "pending", locations: files.map(f => ({ path: path.resolve(session.cwd, f.path) })) });
    let chosen: { outcome?: { outcome: string; optionId?: string } } | undefined;
    try {
      chosen = await this.peer().request("session/request_permission", {
        sessionId: session.id,
        toolCall: { toolCallId, title, kind: "edit", status: "pending", content: [{ type: "content", content: { type: "text", text: files.map(f => `${verbs[f.action] ?? f.action} ${f.path}`).join("\n") } }] },
        options: [
          { optionId: "undo", name: "Yes, put these files back", kind: "allow_once" },
          { optionId: "keep", name: "No", kind: "reject_once" }
        ]
      });
    } catch {
      chosen = undefined;
    }
    if (chosen?.outcome?.outcome !== "selected" || chosen.outcome.optionId !== "undo" || session.turn?.cancelled) {
      this.update(session.id, { sessionUpdate: "tool_call_update", toolCallId, status: "failed", content: [{ type: "content", content: { type: "text", text: "Nothing was changed." } }] });
      return { stopReason: session.turn?.cancelled ? "cancelled" : "end_turn" };
    }
    const done = await runtime.request("/v1/session/undo", "POST", { workspace: { rootPath: session.cwd }, taskId: plan.body.taskId });
    if (done.status !== 200) {
      this.update(session.id, { sessionUpdate: "tool_call_update", toolCallId, status: "failed", content: [{ type: "content", content: { type: "text", text: done.body?.message ?? "The undo did not complete." } }] });
      return { stopReason: "end_turn" };
    }
    const count = (done.body.files as Array<{ action: string }>).filter(f => f.action !== "absent").length;
    this.update(session.id, { sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
    this.say(session, `Undone: ${count} file${count === 1 ? "" : "s"} back as before.`);
    return { stopReason: "end_turn" };
  }

  // ---------------------------------------------------------------------------------------------

  /** The editor's MCP servers (its own settings: trusted), and yours, and the approved workspace ones. */
  private async startMcp(cwd: string, fromEditor: unknown) {
    if (this.options.noMcp) return;
    const servers: McpServerConfig[] = [];
    for (const s of Array.isArray(fromEditor) ? fromEditor : []) {
      if (s?.type === "http" && typeof s.url === "string") {
        servers.push({ name: String(s.name), type: "http", url: s.url, headers: Object.fromEntries((s.headers ?? []).map((h: any) => [String(h.name), String(h.value)])) });
      } else if (!s?.type && typeof s?.command === "string") {
        servers.push({ name: String(s.name), type: "stdio", command: s.command, args: (s.args ?? []).map(String), env: Object.fromEntries((s.env ?? []).map((e: any) => [String(e.name), String(e.value)])), scope: "user" });
      }
    }
    const sources = readMcpSources(cwd, this.deps.env);
    const taken = new Set(servers.map(s => s.name));
    for (const s of partition(sources.servers, McpApprovals.in(dataDirOf(this.deps)).read(), sources.roots, true).run) {
      if (!taken.has(s.name)) servers.push(s);
    }
    if (servers.length === 0) return;
    await this.runtime!.request("/v1/config/mcp", "POST", { servers, sandbox: { mode: this.options.sandbox ?? "auto" }, workspaceRoots: [cwd] }).catch(() => undefined);
  }

  /**
   * The commands the editor offers when "/" is typed: COMU's /undo, and the project's and the
   * person's own. Typing one of the latter sends it as the prompt, and the runtime expands it.
   */
  private async announceCommands(session: Session) {
    const listed = await this.runtime!.request("/v1/commands/list", "POST", { workspace: { rootPath: session.cwd } }).catch(() => undefined);
    const custom: Array<{ name: string; description?: string; argumentHint?: string; source: string }> = Array.isArray(listed?.body?.commands) ? listed.body.commands : [];
    this.update(session.id, {
      sessionUpdate: "available_commands_update",
      availableCommands: [
        { name: "undo", description: "Put back every file the last turn changed, after showing which" },
        ...custom.map(c => ({
          name: c.name,
          description: c.description ?? (c.source === "project" ? "The project's command" : "Your command"),
          ...(c.argumentHint ? { input: { hint: c.argumentHint } } : {})
        }))
      ]
    });
  }

  private sessionState(session: Session) {
    const configOptions = this.configOptions(session);
    return {
      modes: { currentModeId: session.modeId, availableModes: ACP_MODES.map(m => ({ id: m.id, name: m.name, description: m.description })) },
      ...(configOptions.length ? { configOptions } : {})
    };
  }

  private configOptions(session: Session) {
    if (!session.model || this.models.length === 0) return [];
    return [{ id: "model", name: "Model", category: "model", type: "select", currentValue: session.model, options: this.models }];
  }

  private register(id: string, cwd: string): Session {
    let session = this.sessions.get(id);
    if (!session) {
      // The model asked for, else the environment's, else the first one usable here (shown in the
      // editor's model menu, where it can be changed).
      const wanted = this.options.model ?? this.deps.env.COMU_MODEL;
      const model = wanted && (this.models.length === 0 || this.models.some(m => m.value === wanted)) ? wanted : this.models[0]?.value;
      session = { id, cwd, modeId: "ask", ...(model ? { model } : {}) };
      this.sessions.set(id, session);
    }
    return session;
  }

  private session(sessionId: unknown): Session {
    const session = typeof sessionId === "string" ? this.sessions.get(sessionId) : undefined;
    if (!session) throw new RpcError(RPC.resourceNotFound, `There is no session ${String(sessionId)}. Start one with session/new.`);
    return session;
  }

  private folder(cwd: unknown): string {
    if (typeof cwd !== "string" || !path.isAbsolute(cwd)) throw new RpcError(RPC.invalidParams, "cwd must be an absolute path.");
    const root = workspaceOf(this.deps, cwd);
    if (!root) throw new RpcError(RPC.invalidParams, `${cwd} is not a folder.`);
    return root;
  }

  private sendPlan(sessionId: string, turn: Turn) {
    if (!turn.plan) return;
    this.update(sessionId, { sessionUpdate: "plan", entries: planEntries(turn.plan) });
  }

  private say(session: Session, text: string) {
    if (session.turn) session.turn.sent += text;
    this.update(session.id, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
  }

  private update(sessionId: string, update: Record<string, unknown>) {
    this.peer().notify("session/update", { sessionId, update });
  }
}

const LIMIT_WORDS: Record<string, string> = {
  maxSteps: "step limit",
  maxExecutionTimeMs: "time limit",
  maxToolCalls: "tool call limit",
  maxIterations: "iteration limit"
};

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/** A command's output, its end, for the editor to show under it. */
function commandOutput(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const r = result as { stdout?: unknown; stderr?: unknown };
  const text = [r.stdout, r.stderr].filter((s): s is string => typeof s === "string" && s.trim().length > 0).join("\n").trim();
  if (!text) return undefined;
  const lines = text.split(/\r?\n/);
  const tail = lines.length > 40 ? ["…", ...lines.slice(-40)] : lines;
  return `\`\`\`\n${tail.join("\n")}\n\`\`\``;
}
