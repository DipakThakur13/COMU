import type { TaskAutonomy, TaskMode } from "@comu/protocol";

/**
 * What `comu` was asked to do, parsed from argv. Pure, so every rule here is tested.
 *
 * No credential is ever an argument: keys come from the environment (NVIDIA_API_KEY, OPENAI_API_KEY,
 * EXPERIENTIAL_API_KEY), because a command line lands in shell history and the process list
 * (decision 0014).
 */

export interface RunCommand {
  command: "run";
  prompt: string;
  model?: string;
  mode: TaskMode;
  /** Undefined means the default for the terminal: ask in one, read-only without. */
  autonomy?: TaskAutonomy;
  cwd?: string;
  json: boolean;
  requireVerified: boolean;
  maxSteps?: number;
  /** --max-time: the run's time budget, in milliseconds. */
  maxTimeMs?: number;
  /** The repository map's budget in tokens; 0 turns it off. Absent: the runtime's default. */
  mapTokens?: number;
  /** How commands are confined. Absent: the runtime's default (auto). */
  sandbox?: "auto" | "required" | "off";
  /** Let sandboxed commands reach the network. */
  sandboxNetwork?: boolean;
  /** Start no MCP servers. */
  noMcp?: boolean;
  /** Start a new conversation for this message, rather than continue the folder's current one. */
  newConversation?: boolean;
  /** Continue this conversation (one of `comu sessions`), rather than the current one. */
  sessionId?: string;
}

/** `comu commands`: the folder's custom slash commands, the project's and yours. */
export interface CommandsCommand {
  command: "commands";
  cwd?: string;
  json: boolean;
}

/** `comu sessions`: the folder's conversations; `new` starts one, `resume <id>` goes back to one. */
export interface SessionsCommand {
  command: "sessions";
  action: "list" | "new" | "resume";
  sessionId?: string;
  cwd?: string;
  json: boolean;
}

export interface UndoCommand {
  command: "undo";
  taskId?: string;
  dryRun: boolean;
  yes: boolean;
  cwd?: string;
  json: boolean;
}

export interface ModelsCommand {
  command: "models";
  json: boolean;
}

export interface McpCommand {
  command: "mcp";
  cwd?: string;
  json: boolean;
}

/** `comu` in a terminal: the full-screen session. Takes run's options, without the prompt. */
export interface TuiCommand {
  command: "tui";
  model?: string;
  mode: TaskMode;
  autonomy?: TaskAutonomy;
  cwd?: string;
  mapTokens?: number;
  sandbox?: "auto" | "required" | "off";
  sandboxNetwork?: boolean;
  noMcp?: boolean;
}

/** `comu acp`: an Agent Client Protocol agent on stdin and stdout, for an editor to start. */
export interface AcpCommand {
  command: "acp";
  model?: string;
  sandbox?: "auto" | "required" | "off";
  sandboxNetwork?: boolean;
  noMcp?: boolean;
  mapTokens?: number;
}

export type Command = RunCommand | UndoCommand | ModelsCommand | McpCommand | SessionsCommand | CommandsCommand | TuiCommand | AcpCommand | { command: "help"; topic?: string } | { command: "version" };

export class UsageError extends Error {}

const MODES: Record<string, TaskMode> = { auto: "AUTO", agent: "AGENT", plan: "PLAN", ask: "ASK", chat: "CHAT" };
const AUTONOMY = new Set(["ask", "auto", "readonly"]);
const SECRET_FLAG = /^--?(api-?key|key|token|secret|password)(=|$)/i;

/**
 * `terminal` says whether stdin and stdout are a terminal: there, `comu` alone (or with only
 * options, as in `comu -m ollama:qwen3-coder`) opens the full-screen session; elsewhere it is help.
 */
export function parseArgs(argv: string[], env: Record<string, string | undefined> = {}, terminal = false): Command {
  const args = [...argv];
  const first = args[0];
  if (terminal && (!first || (first.startsWith("-") && !["--help", "-h", "--version", "-v"].includes(first)))) args.unshift("tui");
  else if (!first || first === "help" || first === "--help" || first === "-h") return { command: "help", topic: args[1] };
  if (first === "--version" || first === "-v" || first === "version") return { command: "version" };

  for (const arg of args) {
    if (SECRET_FLAG.test(arg)) {
      throw new UsageError(
        "Keys are never passed as arguments: a command line is kept in shell history and visible to other processes. Set NVIDIA_API_KEY, OPENAI_API_KEY or EXPERIENTIAL_API_KEY in the environment instead."
      );
    }
  }

  const command = args.shift()!;
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  const valued = new Set(["--model", "-m", "--mode", "--autonomy", "--cwd", "-C", "--task", "--max-steps", "--max-time", "--map-tokens", "--sandbox", "--session"]);
  while (args.length > 0) {
    const arg = args.shift()!;
    if (arg === "--") {
      positional.push(...args.splice(0));
      break;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      const [name, inline] = arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
      if (valued.has(name)) {
        const value = inline ?? args.shift();
        if (value === undefined || (inline === undefined && value.startsWith("-"))) throw new UsageError(`${name} needs a value.`);
        flags.set(name, value);
      } else {
        flags.set(name, true);
      }
    } else {
      positional.push(arg);
    }
  }
  const str = (...names: string[]) => names.map(n => flags.get(n)).find((v): v is string => typeof v === "string");
  const bool = (name: string) => flags.get(name) === true;
  const known = (allowed: string[]) => {
    for (const name of flags.keys()) if (!allowed.includes(name)) throw new UsageError(`Unknown option ${name} for "comu ${command}". Run "comu help ${command}".`);
  };

  if (command === "run" || command === "tui" || command === "acp") {
    const isRun = command === "run";
    // The editor chooses the folder, the mode and the autonomy, so acp takes neither.
    known(
      command === "acp"
        ? ["--model", "-m", "--map-tokens", "--sandbox", "--sandbox-network", "--no-mcp"]
        : [
            "--model", "-m", "--mode", "--autonomy", "--cwd", "-C", "--map-tokens", "--sandbox", "--sandbox-network", "--no-mcp",
            ...(isRun ? ["--json", "--require-verified", "--max-steps", "--max-time", "--new", "--session"] : [])
          ]
    );
    if (command === "acp" && positional.length > 0) throw new UsageError(`"comu acp" takes no arguments (got "${positional.join(" ")}"). An editor starts it and sends the prompts.`);
    if (!isRun && positional.length > 0) {
      throw new UsageError(`"comu" opens the session in this terminal and takes no prompt (got "${positional.join(" ")}"). Type it there, or use "comu run <prompt>".`);
    }
    const modeName = (str("--mode") ?? "auto").toLowerCase();
    const mode = MODES[modeName];
    if (!mode) throw new UsageError(`--mode must be one of ${Object.keys(MODES).join(", ")} (got "${modeName}").`);
    const autonomy = str("--autonomy")?.toLowerCase();
    if (autonomy !== undefined && !AUTONOMY.has(autonomy)) throw new UsageError(`--autonomy must be one of ask, auto, readonly (got "${autonomy}").`);
    const maxStepsRaw = str("--max-steps");
    const maxSteps = maxStepsRaw === undefined ? undefined : Number(maxStepsRaw);
    if (maxSteps !== undefined && (!Number.isInteger(maxSteps) || maxSteps < 1)) throw new UsageError("--max-steps must be a positive whole number.");
    const maxTimeRaw = str("--max-time");
    const maxTimeMs = maxTimeRaw === undefined ? undefined : parseDuration(maxTimeRaw);
    if (maxTimeRaw !== undefined && (maxTimeMs === undefined || maxTimeMs < 60_000)) {
      throw new UsageError("--max-time must be a length of time of a minute or more: seconds (900), or with s, m or h (15m).");
    }
    const mapTokensRaw = str("--map-tokens");
    const mapTokens = mapTokensRaw === undefined ? undefined : Number(mapTokensRaw);
    if (mapTokens !== undefined && (!Number.isInteger(mapTokens) || mapTokens < 0 || mapTokens > 16384)) {
      throw new UsageError("--map-tokens must be a whole number from 0 (no repository map) to 16384.");
    }
    const sandbox = str("--sandbox");
    if (sandbox !== undefined && !["auto", "required", "off"].includes(sandbox)) {
      throw new UsageError("--sandbox must be one of auto, required, off.");
    }
    const shared = {
      model: str("--model", "-m") ?? env.COMU_MODEL,
      mode,
      ...(autonomy ? { autonomy: autonomy as TaskAutonomy } : {}),
      cwd: str("--cwd", "-C"),
      ...(mapTokens !== undefined ? { mapTokens } : {}),
      ...(sandbox !== undefined ? { sandbox: sandbox as RunCommand["sandbox"] } : {}),
      ...(bool("--sandbox-network") ? { sandboxNetwork: true } : {}),
      ...(bool("--no-mcp") ? { noMcp: true } : {})
    };
    if (command === "acp") {
      const { mode: _mode, cwd: _cwd, autonomy: _autonomy, ...acp } = shared;
      return { command: "acp", ...acp };
    }
    if (!isRun) return { command: "tui", ...shared };
    if (bool("--new") && str("--session")) throw new UsageError("--new starts a new conversation and --session continues one: choose one of them.");
    return {
      command: "run",
      prompt: positional.join(" ").trim(),
      ...shared,
      json: bool("--json"),
      requireVerified: bool("--require-verified"),
      ...(maxSteps !== undefined ? { maxSteps } : {}),
      ...(maxTimeMs !== undefined ? { maxTimeMs } : {}),
      ...(bool("--new") ? { newConversation: true } : {}),
      ...(str("--session") ? { sessionId: str("--session") } : {})
    };
  }

  if (command === "undo") {
    known(["--task", "--dry-run", "--yes", "-y", "--cwd", "-C", "--json"]);
    if (positional.length > 0) throw new UsageError(`"comu undo" takes no arguments, only options (got "${positional.join(" ")}").`);
    return {
      command: "undo",
      taskId: str("--task"),
      dryRun: bool("--dry-run"),
      yes: bool("--yes") || bool("-y"),
      cwd: str("--cwd", "-C"),
      json: bool("--json")
    };
  }

  if (command === "models") {
    known(["--json"]);
    return { command: "models", json: bool("--json") };
  }

  if (command === "commands") {
    known(["--cwd", "-C", "--json"]);
    if (positional.length > 0) throw new UsageError(`"comu commands" takes no arguments (got "${positional.join(" ")}").`);
    return { command: "commands", cwd: str("--cwd", "-C"), json: bool("--json") };
  }

  if (command === "sessions") {
    known(["--cwd", "-C", "--json"]);
    const [action = "list", id, ...extra] = positional;
    if (!["list", "new", "resume"].includes(action) || extra.length > 0) {
      throw new UsageError(`"comu sessions" takes list, new, or resume <id> (got "${positional.join(" ")}").`);
    }
    if (action === "resume" && !id) throw new UsageError('"comu sessions resume" needs the id of a conversation: "comu sessions" lists them.');
    if (action !== "resume" && id) throw new UsageError(`"comu sessions ${action}" takes no id.`);
    return { command: "sessions", action: action as SessionsCommand["action"], ...(id ? { sessionId: id } : {}), cwd: str("--cwd", "-C"), json: bool("--json") };
  }

  if (command === "mcp") {
    known(["--cwd", "-C", "--json"]);
    if (positional.length > 0) throw new UsageError(`"comu mcp" takes no arguments (got "${positional.join(" ")}").`);
    return { command: "mcp", cwd: str("--cwd", "-C"), json: bool("--json") };
  }

  throw new UsageError(`Unknown command "${command}". Run "comu help".`);
}

export const HELP: Record<string, string> = {
  "": `comu: the COMU coding agent from the command line

Usage:
  comu [options]                Open the session in this terminal, full screen
  comu run [options] <prompt>   Run one task in the current folder
  comu undo [options]           Put back every file the last turn changed
  comu models                   List the models COMU can use
  comu mcp                      List the MCP servers a run here would start
  comu sessions [new|resume id] This folder's conversations; start a new one, or go back to one
  comu commands                 The custom slash commands here: comu run "/review src/a.ts"
  comu acp [options]            Be an ACP agent for an editor that speaks it (Zed, ...)
  comu help [command]           Help for a command

Keys come from the environment: NVIDIA_API_KEY, OPENAI_API_KEY (with OPENAI_BASE_URL for any
OpenAI-compatible endpoint), EXPERIENTIAL_API_KEY. Local models need Ollama running (OLLAMA_HOST).

Runs from here and from VS Code share one session per folder: each continues the other.`,
  run: `comu run [options] <prompt>

  -m, --model <id>        The model, e.g. ollama:qwen3-coder (or set COMU_MODEL). "comu models" lists them.
      --mode <mode>       auto (default), agent, plan, ask or chat.
      --autonomy <level>  ask: approve every change and command at the prompt (default in a terminal).
                          auto: no approvals, except pushing. readonly: never change anything
                          (the default without a terminal, as in CI).
  -C, --cwd <dir>         The workspace (default: the current folder).
      --json              One JSON event per line on stdout, then a result line. For scripts and CI.
      --require-verified  Exit 1 unless COMU's own checks verified the change.
      --max-steps <n>     Stop after n model steps.
      --max-time <time>   Stop after this long (900, 15m, 1h); COMU tells the model to finish as it nears.
      --map-tokens <n>    Room for the repository map in the first prompt (default 2048; 0 for none).
      --sandbox <mode>    auto (default): run commands in the OS sandbox when there is one. required:
                          only in the sandbox. off: unconfined. In the sandbox only the workspace is
                          writable, credentials are hidden, and there is no network.
      --sandbox-network   Let sandboxed commands reach the network.
      --no-mcp            Start no MCP servers.
      --new               Start a new conversation for this message (the earlier one is kept).
      --session <id>      Continue this conversation instead of the current one ("comu sessions").

Each message continues the folder's current conversation, with its history, unless --new or
--session says otherwise.

The prompt can also be piped in: echo "fix the failing test" | comu run -m <model>

Exit status: 0 completed, 1 failed or stopped at a limit (or unverified with --require-verified),
2 a usage or setup problem, 130 stopped with Ctrl-C.`,
  undo: `comu undo [options]

Puts every file the most recent turn changed back exactly as it was before it. Refused, with the
reason, if any file cannot be proven safe to put back; nothing is changed then.

      --task <id>   Undo this turn instead of the most recent one.
      --dry-run     Say what would happen, change nothing.
  -y, --yes         Do not ask for confirmation.
  -C, --cwd <dir>   The workspace (default: the current folder).
      --json        Print the result as JSON.`,
  tui: `comu [options]   (or: comu tui [options])

Opens this folder's session full screen: type a message, watch the work, approve changes with the
arrow keys or a digit. It takes the options of "comu run" except --json, --require-verified and
--max-steps; the autonomy defaults to ask.

Keys: enter sends · alt+enter adds a line · esc stops the task · shift+tab changes the autonomy
· pgup/pgdn scroll · up/down earlier messages · ctrl-c twice, ctrl-d or /quit leaves.
Commands: /model, /mode, /autonomy, /undo, /mcp, /clear, /help, /quit.`,
  acp: `comu acp [options]

Runs COMU as an Agent Client Protocol agent: an editor that speaks ACP (Zed, for one) starts it
and talks to it on stdin and stdout. In Zed, add a custom agent to settings.json:

  "agent_servers": { "COMU": { "command": "comu", "args": ["acp", "-m", "ollama:qwen3-coder"] } }

Keys come from the environment the editor was started in (NVIDIA_API_KEY, OPENAI_API_KEY, ...),
never from its settings file.

The editor chooses the folder, and its mode menu offers Ask before edits, Edit automatically,
Plan and Read only. Approvals appear as the editor's own permission prompts, and /undo puts
back what the last turn changed. Sessions are COMU's, one per folder, shared with VS Code and
"comu run".

  -m, --model <id>        The model (or COMU_MODEL); the editor's model menu can change it.
      --map-tokens <n>    Room for the repository map (default 2048; 0 for none).
      --sandbox <mode>    auto (default), required or off, as for "comu run".
      --sandbox-network   Let sandboxed commands reach the network.
      --no-mcp            Start no MCP servers (the editor's included).`,
  models: `comu models [--json]

Lists the providers COMU knows, whether each is usable here, and their models.`,
  commands: `comu commands [-C <dir>] [--json]

Lists the custom slash commands a message here can run. A command is a prompt saved as Markdown:

  .comu/commands/<name>.md      the project's (.claude/commands is read too)
  ~/.config/comu/commands/      yours (~/.claude/commands is read too)

Run one as the message: comu run "/review src/order.ts", or /review in the full-screen session.
$ARGUMENTS in the file stands for what is typed after the name, $1 to $9 for its words. Optional
front matter: description, argument-hint, and mode (agent, plan, ask, chat).`,
  sessions: `comu sessions [list | new | resume <id>] [-C <dir>] [--json]

A folder's conversations, the same ones the VS Code panel and an editor's thread list show. Each
message continues the current conversation, with its history.

  comu sessions               List them, most recent first; the current one is marked.
  comu sessions new           Start a new conversation: the next message starts from nothing.
  comu sessions resume <id>   Go back to an earlier conversation: the next message continues it.`,
  mcp: `comu mcp [-C <dir>] [--json]

Lists the MCP servers a run in this folder would consider, and whether each starts.

  Yours start: ~/.config/comu/mcp.json ("mcpServers", as in .mcp.json), and comu.mcp.servers in
  VS Code's user settings.
  The workspace's (.mcp.json, .vscode/mcp.json, .vscode/settings.json) start only once approved:
  "comu run" asks once, in a terminal, and remembers the exact definition.
  Stdio servers run in the sandbox where there is one; one of yours may set "sandbox": false.`
};

/** "900", "900s", "15m", "1h" as milliseconds, or undefined when it is none of those. */
export function parseDuration(text: string): number | undefined {
  const m = text.trim().match(/^(\d+(?:\.\d+)?)\s*(s|m|h)?$/i);
  if (!m) return undefined;
  const unit = (m[2] ?? "s").toLowerCase();
  return Math.round(Number(m[1]) * (unit === "h" ? 3_600_000 : unit === "m" ? 60_000 : 1000));
}
