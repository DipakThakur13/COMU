import path from "node:path";
import os from "node:os";
import { interactiveTaskLimits, type AgentEvent, type InteractionRequest, type InteractionResponse, type McpServerStatus, type ProviderConfig, type TaskAutonomy, type TaskMode } from "@comu/protocol";
import { createInitialSessionState, reduceEvent, restoredTurn, restoreThread, startTask, type SessionState } from "@comu/ui-state";
import { listConversations, loadSession, readConversation, type ConversationSummary } from "@comu/session-store";
import { describeDeclared, partition, trustKey } from "@comu/mcp-config";
import { describeApproval, scopeAnswer, type Paint } from "../render.js";
import { dataDirOf, events, EXIT, providerConfigFrom, respond, startRuntime, workspaceOf, type CliDeps, type Runtime } from "../run.js";
import { McpApprovals, readMcpSources } from "../mcp.js";
import { edit, emptyEditor, submitted, type Editor } from "./editor.js";
import { decodeKeys, type Key } from "./keys.js";
import { renderScreen, type Choice } from "./screen.js";
import { stripAnsi } from "./text.js";

/**
 * `comu` in a terminal: the panel, full screen.
 *
 * The same runtime the extension uses runs in this process; the same reducer turns its events into
 * the same thread. What is new here is only what a terminal needs: keys instead of clicks, a screen
 * redrawn line by line, a choice made with arrows or digits instead of buttons. Each message is one
 * turn of the folder's session, so a conversation here continues one from VS Code and the reverse.
 */

export interface Terminal {
  columns(): number;
  rows(): number;
  write(data: string): void;
  onData(handler: (data: string) => void): () => void;
  onResize(handler: () => void): () => void;
  setRawMode(on: boolean): void;
}

export interface TuiOptions {
  model?: string;
  mode: TaskMode;
  autonomy?: TaskAutonomy;
  cwd?: string;
  sandbox?: "auto" | "required" | "off";
  sandboxNetwork?: boolean;
  noMcp?: boolean;
  mapTokens?: number;
}

interface PendingChoice extends Choice {
  /** The answer when the person presses Esc. */
  cancel: number;
  shownAt: number;
  /** The task that asked, if one did. */
  task?: string;
  resolve(index: number): void;
}

const AUTONOMY_CYCLE: TaskAutonomy[] = ["ask", "auto", "readonly"];
const AUTONOMY_WORDS: Record<TaskAutonomy, string> = { ask: "ask before edits", auto: "edit automatically", readonly: "read only" };
const MODES: Record<string, TaskMode> = { auto: "AUTO", agent: "AGENT", plan: "PLAN", ask: "ASK", chat: "CHAT" };
const RENDER_INTERVAL_MS = 16;
const QUIT_WINDOW_MS = 2000;
/** Keys this soon after a choice appears were typed before it did: they answer nothing. */
const CHOICE_GUARD_MS = 300;

const HELP = [
  "Type what COMU should do and press Enter. Each message continues this folder's conversation, with its history.",
  "Keys: enter send · alt+enter new line · esc stop the task · shift+tab autonomy · pgup/pgdn scroll · up/down earlier messages · ctrl-c twice or ctrl-d quit",
  "/model [id]     the model (without an id: the ones available)",
  "/mode [m]       auto, agent, plan, ask or chat",
  "/autonomy [a]   ask (approve each change), auto, or readonly",
  "/undo           put back what the last turn changed, after showing what",
  "/mcp            the MCP servers and how each runs",
  "/commands       the custom commands of this project and yours",
  "/clear, /new    start a new conversation (the last one is kept)",
  "/resume         go back to an earlier conversation",
  "/quit           leave"
];

/** The screen's own commands, which never wait for the runtime unless they need it. */
const HELP_NAMES = new Set(["help", "?", "quit", "exit", "q", "clear", "new", "resume", "model", "models", "mode", "autonomy", "undo", "mcp", "commands"]);
const NO_COMMANDS = "No custom commands yet. Save a prompt as .comu/commands/<name>.md in the project (or ~/.config/comu/commands for your own) and run it as /<name>; $ARGUMENTS stands for what you type after it.";

export class TuiApp {
  private state: SessionState;
  private editor: Editor = emptyEditor();
  private notices: string[] = [];
  private choice?: PendingChoice;
  /** Settles when every choice asked so far has been answered. */
  private choices: Promise<void> = Promise.resolve();
  private scroll = 0;
  private maxScroll = 0;
  private hint?: string;
  private hintTimer?: NodeJS.Timeout;
  private model?: string;
  private mode: TaskMode;
  private autonomy: TaskAutonomy;
  private sandboxWord = "sandbox: next task";
  /** The project's and the person's slash commands, as the runtime lists them. */
  private customCommands: Array<{ name: string; description?: string; argumentHint?: string; source: string }> = [];
  private commandProblems: string[] = [];
  /** The conversation this screen shows, once known: each message continues it. */
  private conversation?: string;
  private runtime?: Runtime;
  /** Settles once the runtime and MCP servers are up (or failed to come up). */
  private starting: Promise<void> = Promise.resolve();
  private root = "";
  private taskId?: string;
  /** From Enter until the turn ends, including while COMU is still starting. */
  private sending = false;
  /** Esc before the message became a task. */
  private dropPending = false;
  private stream?: AbortController;
  /** Free text the running task asked for, answered from the prompt box. */
  private textAnswer?: (text: string) => void;
  private lastCtrlC = 0;
  private previous: string[] = [];
  private renderTimer?: NodeJS.Timeout;
  private ticker?: NodeJS.Timeout;
  private done?: (code: number) => void;
  private stops: Array<() => void> = [];

  constructor(
    private readonly options: TuiOptions,
    private readonly deps: CliDeps,
    private readonly term: Terminal,
    private readonly paint: Paint
  ) {
    this.model = options.model;
    this.mode = options.mode;
    this.autonomy = options.autonomy ?? "ask";
    this.state = createInitialSessionState(this.autonomy);
  }

  /** Runs until the person quits; resolves with the exit status. */
  async run(): Promise<number> {
    const root = workspaceOf(this.deps, this.options.cwd);
    if (!root) {
      this.deps.sink.err(`${this.paint.red("comu:")} ${this.options.cwd ?? this.deps.cwd} is not a folder.\n`);
      return EXIT.usage;
    }
    this.root = root;
    // The folder's current conversation so far, as the panel restores it.
    try {
      const session = loadSession(root, this.store());
      this.state = restoreThread(this.state, session.turns.filter(turn => !turn.textDropped).map(restoredTurn));
      this.conversation = listConversations(root, this.store()).find(c => c.current)?.sessionId;
    } catch {
      // no session yet, or unreadable: start empty
    }
    if (!this.model) this.notices.push("Choose a model first: /model <id> (/model alone lists them).");

    this.term.setRawMode(true);
    // The alternate screen (the scrollback comes back on exit), bracketed paste, a clean slate.
    this.term.write("\u001b[?1049h\u001b[?2004h\u001b[2J");
    this.stops.push(this.term.onData(data => this.onKeys(decodeKeys(data))));
    this.stops.push(
      this.term.onResize(() => {
        this.previous = [];
        this.term.write("\u001b[2J");
        this.render();
      })
    );
    const finished = new Promise<number>(resolve => (this.done = resolve));
    // The person can type while COMU starts: a message sent meanwhile waits for it.
    this.hint = "Starting COMU…";
    this.render();
    this.starting = (async () => {
      try {
        this.runtime = await startRuntime(this.deps);
        const config = providerConfigFrom(this.deps.env);
        if (config) await this.runtime.request("/v1/config", "POST", { providers: config });
        if (!this.options.noMcp) await this.startMcp();
        const listed = await this.runtime.request("/v1/commands/list", "POST", { workspace: { rootPath: this.root } });
        this.customCommands = Array.isArray(listed.body?.commands) ? listed.body.commands : [];
        this.commandProblems = Array.isArray(listed.body?.problems) ? listed.body.problems : [];
      } catch (e: any) {
        this.notice(`COMU's runtime could not start: ${e?.message || e}`);
      }
      this.setHint(undefined);
    })();

    const code = await finished;
    await this.shutdown();
    return code;
  }

  // ---------------------------------------------------------------------------------------------
  // Keys
  // ---------------------------------------------------------------------------------------------

  private onKeys(keys: Key[]) {
    for (const key of keys) this.onKey(key);
    this.requestRender();
  }

  private onKey(key: Key) {
    if (key.name === "ctrl-c") return this.onCtrlC();
    if (this.choice) return this.onChoiceKey(key);

    switch (key.name) {
      case "enter":
        return void this.submit();
      case "escape":
        if (this.running()) return void this.stop();
        this.setHint(undefined);
        return;
      case "ctrl-d":
        if (this.editor.text === "") return this.quit();
        return;
      case "ctrl-l":
        this.previous = [];
        this.term.write("\u001b[2J");
        return;
      case "pageup":
        this.scroll = Math.min(this.maxScroll, this.scroll + this.page());
        return;
      case "pagedown":
        this.scroll = Math.max(0, this.scroll - this.page());
        return;
      case "backtab":
        if (this.running()) return this.setHint("Autonomy applies to the next message: change it when this one is done.");
        this.autonomy = AUTONOMY_CYCLE[(AUTONOMY_CYCLE.indexOf(this.autonomy) + 1) % AUTONOMY_CYCLE.length];
        return this.setHint(`Autonomy: ${AUTONOMY_WORDS[this.autonomy]}`);
      case "tab":
        return;
    }
    const next = edit(this.editor, key);
    if (next) this.editor = next;
  }

  private onChoiceKey(key: Key) {
    const choice = this.choice!;
    if (Date.now() - choice.shownAt < CHOICE_GUARD_MS) return;
    if (key.name === "pageup" || key.name === "pagedown") {
      const step = (key.name === "pageup" ? -1 : 1) * this.page();
      choice.offset = Math.max(0, Math.min(choice.question.length - 1, (choice.offset ?? 0) + step));
    } else if (key.name === "up") choice.selected = (choice.selected + choice.options.length - 1) % choice.options.length;
    else if (key.name === "down" || key.name === "tab") choice.selected = (choice.selected + 1) % choice.options.length;
    else if (key.name === "enter") this.answerChoice(choice.selected);
    else if (key.name === "escape") this.answerChoice(choice.cancel);
    else if (key.name === "char" && /^[1-9]$/.test(key.text) && Number(key.text) <= choice.options.length) this.answerChoice(Number(key.text) - 1);
  }

  private answerChoice(index: number) {
    const choice = this.choice;
    if (!choice) return;
    this.choice = undefined;
    choice.resolve(index);
    this.requestRender();
  }

  /**
   * Puts a choice on screen and resolves with the index chosen. One at a time: a question that
   * comes while another is up (an MCP server and the task both asking) waits its turn.
   */
  private ask(question: string[], options: string[], cancel = options.length - 1, selected = 0, task?: string): Promise<number> {
    const answered = this.choices.then(
      () =>
        new Promise<number>(resolve => {
          // A task's question that waited past the task's end is not asked: nothing would hear it.
          if (task && task !== this.taskId) return resolve(cancel);
          this.choice = { question, options: options.map(label => ({ label })), selected, cancel, shownAt: Date.now(), resolve, ...(task ? { task } : {}) };
          this.requestRender();
        })
    );
    this.choices = answered.then(() => undefined);
    return answered;
  }

  private onCtrlC() {
    const now = Date.now();
    if (now - this.lastCtrlC < QUIT_WINDOW_MS) return this.quit();
    this.lastCtrlC = now;
    if (this.choice) this.answerChoice(this.choice.cancel);
    if (this.running()) {
      void this.stop();
      return this.setHint("Stopping the task. Press Ctrl-C again to quit.");
    }
    if (this.editor.text) {
      this.editor = emptyEditor(this.editor.history);
      return;
    }
    this.setHint("Press Ctrl-C again to quit.");
  }

  // ---------------------------------------------------------------------------------------------
  // Messages and commands
  // ---------------------------------------------------------------------------------------------

  private async submit() {
    const text = this.editor.text.trim();
    if (!text) return;
    if (this.textAnswer) {
      const answer = this.textAnswer;
      this.textAnswer = undefined;
      this.editor = submitted(this.editor);
      answer(text);
      return;
    }
    if (text.startsWith("/")) {
      this.editor = submitted(this.editor);
      return this.command(text);
    }
    if (this.running()) return this.setHint("A task is running. Press Esc to stop it, or wait for it to finish.");
    this.editor = submitted(this.editor);
    return this.send(text);
  }

  /** A message for the task, typed or a custom command's invocation (which the runtime expands). */
  private async send(text: string) {
    if (this.running()) return this.setHint("A task is running. Press Esc to stop it, or wait for it to finish.");
    // Kept in the history, so after /model it comes back with Up instead of being typed again.
    if (!this.model) return this.notice("Choose a model first: /model <id> (/model alone lists them). Your message is kept: press Up to bring it back.");
    this.sending = true;
    try {
      await this.starting;
      if (!this.runtime) return this.notice("COMU's runtime is not running, so nothing can be sent.");
      if (this.dropPending) return;
      await this.startTurn(text);
    } finally {
      this.sending = false;
      this.dropPending = false;
      this.requestRender();
    }
  }

  private async command(line: string) {
    const [name, ...rest] = line.slice(1).split(/\s+/);
    const arg = rest.join(" ").trim();
    this.notices = [];
    const command = name.toLowerCase();
    // Commands that ask the runtime wait for it to be up; so does knowing the custom commands.
    if (["models", "undo", "mcp", "clear", "new", "resume", "help", "?", "commands"].includes(command) || (command === "model" && !arg) || !HELP_NAMES.has(command)) await this.starting;
    switch (command) {
      case "help":
      case "?":
        this.notices = [...HELP, ...this.commandLines()];
        return;
      case "commands":
        this.notices = this.customCommands.length || this.commandProblems.length ? [...this.commandLines(), ...this.commandProblems] : [NO_COMMANDS];
        return;
      case "quit":
      case "exit":
      case "q":
        return this.quit();
      case "clear":
      case "new":
        return this.newConversation();
      case "resume":
        return this.resume();
      case "model":
      case "models":
        if (arg) {
          this.model = arg;
          return this.notice(`Model: ${arg}`);
        }
        return this.listModels();
      case "mode": {
        const mode = MODES[arg.toLowerCase()];
        if (!mode) return this.notice(`Mode is ${this.mode.toLowerCase()}. /mode auto, agent, plan, ask or chat changes it.`);
        this.mode = mode;
        return this.notice(`Mode: ${arg.toLowerCase()}`);
      }
      case "autonomy": {
        const autonomy = arg.toLowerCase() as TaskAutonomy;
        if (!AUTONOMY_CYCLE.includes(autonomy)) return this.notice(`Autonomy is ${this.autonomy}. /autonomy ask, auto or readonly changes it; so does Shift+Tab.`);
        this.autonomy = autonomy;
        return this.notice(`Autonomy: ${AUTONOMY_WORDS[autonomy]}`);
      }
      case "undo":
        return this.undo();
      case "mcp":
        return this.listMcp();
      default:
        // A command of the project's or yours: a message, which the runtime expands.
        if (this.customCommands.some(c => c.name.toLowerCase() === command)) return this.send(line);
        return this.notice(`There is no /${name}. /help lists the commands.`);
    }
  }

  private async startTurn(prompt: string) {
    const runtime = this.runtime!;
    this.notices = [];
    this.scroll = 0;
    const created = await runtime.request("/v1/tasks", "POST", {
      prompt,
      modelId: this.model,
      mode: this.mode,
      autonomy: this.autonomy,
      workspace: { rootPath: this.root },
      ...(this.conversation ? { sessionId: this.conversation } : {}),
      // A person is watching, as in the panel: room to build something, and Esc to stop it.
      limits: interactiveTaskLimits(),
      ...(this.options.mapTokens !== undefined ? { repoMap: { maxTokens: this.options.mapTokens } } : {}),
      ...(this.options.sandbox || this.options.sandboxNetwork ? { sandbox: { ...(this.options.sandbox ? { mode: this.options.sandbox } : {}), ...(this.options.sandboxNetwork ? { network: true } : {}) } } : {})
    });
    if (created.status !== 201) return this.notice(created.body?.message || `The task could not start (HTTP ${created.status}).`);
    const taskId: string = created.body.taskId;
    this.taskId = taskId;
    this.conversation = created.body.sessionId ?? this.conversation;
    this.state = startTask(this.state, { taskId, prompt, modelId: this.model, autonomy: this.autonomy, mode: this.mode });
    this.ticker = setInterval(() => this.requestRender(), 1000);
    this.requestRender();

    const stream = new AbortController();
    this.stream = stream;
    try {
      for await (const event of events(runtime, taskId, stream.signal)) {
        this.onEvent(event);
        if (event.type === "task.completed" || event.type === "task.failed" || event.type === "task.cancelled") break;
      }
    } catch (e: any) {
      if (!stream.signal.aborted) this.notice(`Lost the task's events: ${e?.message || e}`);
    } finally {
      clearInterval(this.ticker);
      this.ticker = undefined;
      this.taskId = undefined;
      this.stream = undefined;
      // A question still waiting is moot now: settle it, so nothing waits on it.
      this.textAnswer?.("");
      this.textAnswer = undefined;
      if (this.choice?.task === taskId) this.answerChoice(this.choice.cancel);
      this.requestRender();
    }
  }

  private onEvent(event: AgentEvent & Record<string, any>) {
    if (event.type === "task.sandbox") {
      this.sandboxWord = event.sandbox === "bubblewrap" || event.sandbox === "seatbelt" ? `sandboxed${event.network ? " (network on)" : ""}` : event.sandbox === "refuse" ? "commands refused: no sandbox" : "not sandboxed";
    }
    this.state = reduceEvent(this.state, event);
    if (event.type === "interaction.requested") void this.answerInteraction(event.interaction as InteractionRequest);
    this.requestRender();
  }

  /** What the running task asks, answered here: an approval or a question. */
  private async answerInteraction(interaction: InteractionRequest) {
    const taskId = this.taskId;
    if (!taskId || !this.runtime) return;
    const reply = (response: InteractionResponse) => respond(this.runtime!, taskId, interaction.interactionId, response).catch(() => undefined);

    if (interaction.type === "APPROVAL" || interaction.approval) {
      const payload = interaction.approval;
      const question = stripTrailing(describeApproval(payload, interaction.title, this.paint)).split("\n");
      const options: Array<{ label: string; response: InteractionResponse; confirm?: string }> = [{ label: "Yes", response: { type: "APPROVE" } }];
      for (const scope of payload?.scopes ?? []) {
        options.push({
          label: scopeAnswer(scope.key),
          response: { type: "APPROVE_SESSION", scopeKey: scope.key },
          ...(scope.key === "writes:*" || scope.key === "dir:/" ? { confirm: "Allow every write for the rest of this task, without asking?" } : {})
        });
      }
      options.push({ label: "No", response: { type: "DENY" } });
      for (;;) {
        // The cursor starts on Yes, as approvals read everywhere; Esc is No, and a key already in
        // flight when the question appears answers nothing (CHOICE_GUARD_MS).
        const chosen = options[await this.ask(question, options.map(o => o.label), options.length - 1, 0, taskId)];
        if (chosen.confirm && (await this.ask([chosen.confirm], ["Yes, allow every write", "No, go back"], 1, 1, taskId)) !== 0) continue;
        return reply(chosen.response);
      }
    }

    // A question, such as which kind of task this is: its options, or an answer of one's own.
    const question = interaction.message || interaction.title;
    const choices = interaction.options ?? [];
    if (choices.length > 0) {
      const index = await this.ask([question], [...choices, "Something else (type it)"], choices.length, 0, taskId);
      if (index < choices.length) return reply({ type: "INPUT", value: choices[index] });
      if (!this.taskId) return;
    }
    this.notice(`COMU asks: ${question} Type the answer below and press Enter.`);
    const text = await new Promise<string>(resolve => (this.textAnswer = resolve));
    this.notices = [];
    return reply({ type: "INPUT", value: text });
  }

  private async stop() {
    // Sent while COMU was still starting: it is dropped before it becomes a task.
    if (!this.taskId) {
      this.dropPending = true;
      return this.setHint("Not sent.");
    }
    if (!this.runtime) return;
    this.setHint("Stopping the task…");
    await this.runtime.request(`/v1/tasks/${this.taskId}/cancel`, "POST").catch(() => undefined);
  }

  /** The custom commands as help lines: name, what it takes, what it does. */
  private commandLines(): string[] {
    if (this.customCommands.length === 0) return [];
    return [
      "Commands of this project and yours (.comu/commands, .claude/commands):",
      ...this.customCommands.map(c => {
        const head = `/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ""}`;
        return `${head.padEnd(16)}${c.description ?? `from ${c.source === "project" ? "the project" : "your commands"}`}`;
      })
    ];
  }

  /** `/clear`: a new conversation, with nothing of this one's history. This one is kept. */
  private async newConversation() {
    if (this.running()) return this.notice("A task is running: start a new conversation once it has finished.");
    if (!this.runtime) return;
    const res = await this.runtime.request("/v1/sessions/new", "POST", { workspace: { rootPath: this.root } });
    if (res.status !== 200) return this.notice(res.body?.message ?? "A new conversation could not be started.");
    this.conversation = res.body.sessionId;
    this.state = { ...createInitialSessionState(this.autonomy), connection: this.state.connection };
    this.scroll = 0;
    this.notice("New conversation. The last one is kept: /resume goes back to it.");
  }

  /** `/resume`: an earlier conversation, chosen from a list, shown and continued. */
  private async resume() {
    if (this.running()) return this.notice("A task is running: resume a conversation once it has finished.");
    if (!this.runtime) return;
    const listed = await this.runtime.request("/v1/sessions/list", "POST", { workspace: { rootPath: this.root } });
    const conversations: ConversationSummary[] = listed.body?.conversations ?? [];
    const earlier = conversations.filter(c => !c.current);
    if (earlier.length === 0) return this.notice("There is no earlier conversation in this folder.");
    const labels = earlier.map(c => `${c.title} · ${c.turns} message${c.turns === 1 ? "" : "s"} · ${c.updatedAt.slice(0, 16).replace("T", " ")}`);
    const index = await this.ask(["Resume which conversation?"], [...labels, "Cancel"], labels.length);
    if (index >= earlier.length) return;
    const chosen = earlier[index];
    const res = await this.runtime.request("/v1/sessions/resume", "POST", { workspace: { rootPath: this.root }, sessionId: chosen.sessionId });
    if (res.status !== 200) return this.notice(res.body?.message ?? "That conversation could not be resumed.");
    this.conversation = chosen.sessionId;
    const session = readConversation(this.root, chosen.sessionId, this.store());
    this.state = restoreThread({ ...createInitialSessionState(this.autonomy), connection: this.state.connection }, session.turns.filter(t => !t.textDropped).map(restoredTurn));
    this.scroll = 0;
    this.notice(`Resumed "${chosen.title}". The next message continues it.`);
  }

  private store() {
    return { readOnly: true, ...(this.deps.sessionStoreDir ? { baseDir: this.deps.sessionStoreDir } : {}) };
  }

  private async undo() {
    if (this.running()) return this.notice("A task is running: undo once it has finished.");
    if (!this.runtime) return;
    // Undo works on the folder's current conversation: make sure that is the one on this screen.
    if (this.conversation) {
      const current = await this.runtime.request("/v1/sessions/resume", "POST", { workspace: { rootPath: this.root }, sessionId: this.conversation });
      if (current.status !== 200) return this.notice(current.body?.message ?? "This conversation could not be made current, so nothing was undone.");
    }
    const plan = await this.runtime.request("/v1/session/undo", "POST", { workspace: { rootPath: this.root }, dryRun: true });
    if (plan.status !== 200) return this.notice(plan.body?.message ?? "Nothing to undo.");
    const verbs: Record<string, string> = { restore: "restore", delete: "delete", none: "already gone:" };
    const files: Array<{ action: string; path: string }> = plan.body.files ?? [];
    const answer = await this.ask(
      [`Undo "${String(plan.body.userMessage ?? "").slice(0, 80)}"?`, ...files.map(f => `  ${verbs[f.action] ?? f.action} ${f.path}`)],
      ["Yes, put these files back", "No"],
      1
    );
    if (answer !== 0) return this.notice("Nothing was changed.");
    const done = await this.runtime.request("/v1/session/undo", "POST", { workspace: { rootPath: this.root }, taskId: plan.body.taskId });
    if (done.status !== 200 || !done.body?.taskId) return this.notice(done.body?.message ?? "The undo did not complete.");
    // The turn stays in the thread, marked undone, as the panel shows it.
    const undone = done.body.files as Array<{ path: string; action: "restored" | "deleted" | "absent" }>;
    this.state = reduceEvent(this.state, {
      type: "turn.undone",
      eventId: `evt-undo-${done.body.taskId}`,
      taskId: done.body.taskId,
      turnId: `turn-${done.body.taskId}`,
      timestamp: new Date().toISOString(),
      files: undone
    } as AgentEvent);
    const count = undone.filter(f => f.action !== "absent").length;
    this.notice(`Undone: ${count} file${count === 1 ? "" : "s"} back as before.${done.body.recorded === false ? " The session could not record it." : ""}`);
  }

  private async listModels() {
    if (!this.runtime) return;
    const res = await this.runtime.request("/v1/config/providers");
    const providers: ProviderConfig[] = Array.isArray(res.body) ? res.body : (res.body?.providers ?? []);
    const lines = [`Model: ${this.model ?? "none chosen"}. /model <id> chooses one.`];
    for (const p of providers) {
      const usable = p.isLocal ? p.status === "CONNECTED" : p.hasCredential;
      const why = usable ? "" : p.isLocal ? " (not running)" : " (no key in the environment)";
      lines.push(`${p.displayName}${why}: ${p.models.map(m => m.id).join(", ") || "no models"}`);
    }
    this.notices = lines;
  }

  private async listMcp() {
    if (!this.runtime) return;
    const res = await this.runtime.request("/v1/mcp/servers");
    const servers: McpServerStatus[] = Array.isArray(res.body?.servers) ? res.body.servers : Array.isArray(res.body) ? res.body : [];
    this.notices = servers.length
      ? servers.map(s => `${s.name}: ${s.status}${s.status === "connected" ? `, ${s.tools.length} tools` : s.error ? `, ${s.error}` : ""}${s.sandbox ? ", sandboxed" : s.unconfined ? `, not sandboxed (${s.unconfined})` : ""}`)
      : ["No MCP servers are running. /help says where they are configured."];
  }

  /** Starts the person's MCP servers, and a workspace's they approve here (once per definition). */
  private async startMcp() {
    const sources = readMcpSources(this.root, this.deps.env);
    const approvals = McpApprovals.in(dataDirOf(this.deps));
    for (const problem of sources.problems) this.notices.push(problem);
    const first = partition(sources.servers, approvals.read(), sources.roots, true);
    for (const server of first.pending) {
      const answer = await this.ask(
        [
          `This workspace declares an MCP server, "${server.name}" (${server.source}). Start it?`,
          `  ${describeDeclared(server)}`,
          "  It runs while COMU does, in the sandbox where there is one."
        ],
        ["Yes, and remember", "Not this time", "Never for this definition"],
        1,
        1
      );
      if (answer === 0) approvals.remember(trustKey(sources.roots.get(server) ?? "", server), "allow");
      if (answer === 2) approvals.remember(trustKey(sources.roots.get(server) ?? "", server), "deny");
    }
    const run = partition(sources.servers, approvals.read(), sources.roots, true).run;
    if (run.length === 0) return;
    const res = await this.runtime!.request("/v1/config/mcp", "POST", { servers: run, sandbox: { mode: this.options.sandbox ?? "auto" }, workspaceRoots: [this.root] });
    for (const s of (res.body?.servers ?? []) as McpServerStatus[]) {
      if (s.status === "failed") this.notices.push(`MCP ${s.name} could not start: ${s.error ?? "no reason given"}`);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Drawing
  // ---------------------------------------------------------------------------------------------

  private requestRender() {
    if (this.renderTimer) return;
    this.renderTimer = setTimeout(() => {
      this.renderTimer = undefined;
      this.render();
    }, RENDER_INTERVAL_MS);
  }

  /** Draws the screen, writing only the lines that changed since the last time. */
  render() {
    const width = this.term.columns();
    const height = this.term.rows();
    const screen = renderScreen(
      {
        state: this.state,
        header: [this.model ?? "no model", this.mode.toLowerCase(), AUTONOMY_WORDS[this.autonomy], this.sandboxWord, home(this.root)],
        editor: this.editor,
        notices: this.notices,
        ...(this.choice ? { choice: this.choice } : {}),
        scroll: this.scroll,
        ...(this.hint ? { hint: this.hint } : {}),
        now: Date.now()
      },
      width,
      height,
      this.paint
    );
    this.maxScroll = screen.maxScroll;
    this.scroll = Math.min(this.scroll, screen.maxScroll);
    let out = "\u001b[?25l";
    screen.lines.forEach((line, i) => {
      if (this.previous[i] === line) return;
      out += `\u001b[${i + 1};1H${line}\u001b[0m`;
    });
    this.previous = screen.lines;
    out += screen.cursor ? `\u001b[${screen.cursor.row + 1};${screen.cursor.column + 1}H\u001b[?25h` : "";
    this.term.write(out);
  }

  /** The screen as text, for tests: what a person would read. */
  screenText(): string {
    return this.previous.map(line => stripAnsi(line).trimEnd()).join("\n");
  }

  // ---------------------------------------------------------------------------------------------

  private running(): boolean {
    return this.sending;
  }

  private page(): number {
    return Math.max(1, this.term.rows() - 8);
  }

  private notice(text: string) {
    if (this.notices[this.notices.length - 1] !== text) this.notices.push(text);
    this.requestRender();
  }

  private setHint(text: string | undefined) {
    this.hint = text;
    clearTimeout(this.hintTimer);
    if (text) this.hintTimer = setTimeout(() => ((this.hint = undefined), this.requestRender()), 4000);
    this.requestRender();
  }

  private quit() {
    this.done?.(EXIT.ok);
  }

  private async shutdown() {
    clearTimeout(this.renderTimer);
    clearTimeout(this.hintTimer);
    clearInterval(this.ticker);
    this.stream?.abort();
    for (const stop of this.stops) stop();
    if (this.taskId && this.runtime) await this.runtime.request(`/v1/tasks/${this.taskId}/cancel`, "POST").catch(() => undefined);
    await this.runtime?.close().catch(() => undefined);
    this.term.write("\u001b[?2004l\u001b[?25h\u001b[?1049l");
    this.term.setRawMode(false);
  }
}

function stripTrailing(text: string): string {
  return text.replace(/\n+$/, "");
}

function home(dir: string): string {
  const h = os.homedir();
  return dir === h || dir.startsWith(`${h}${path.sep}`) ? `~${dir.slice(h.length)}` : dir;
}

/** The real terminal: this process's stdin and stdout. */
export function processTerminal(): Terminal {
  return {
    columns: () => process.stdout.columns || 80,
    rows: () => process.stdout.rows || 24,
    write: data => void process.stdout.write(data),
    onData: handler => {
      const listener = (chunk: Buffer) => handler(chunk.toString("utf8"));
      process.stdin.on("data", listener);
      process.stdin.resume();
      return () => {
        process.stdin.off("data", listener);
        process.stdin.pause();
      };
    },
    onResize: handler => {
      process.stdout.on("resize", handler);
      return () => void process.stdout.off("resize", handler);
    },
    setRawMode: on => {
      if (process.stdin.isTTY) process.stdin.setRawMode(on);
      // However the process ends while the screen is ours, the person gets their terminal back.
      if (on) process.once("exit", restoreTerminal);
      else process.off("exit", restoreTerminal);
    }
  };
}

function restoreTerminal() {
  process.stdout.write("\u001b[?2004l\u001b[?25h\u001b[?1049l");
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
}
