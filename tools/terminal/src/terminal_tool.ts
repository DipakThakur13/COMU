import { AgentTool, ToolCapability, ToolContext, isInsideWorkspace, shellInvocation, throwIfAborted } from '@comu/tool-core';
import { CommandPlan, CommandResult } from './command_plan';
import { CommandPolicy } from './policy';
import { ProcessManager } from './process_manager';
import { OutputSanitizer } from './output_sanitizer';
import { resolve, isAbsolute } from 'path';

export interface ExecuteCommandArgs {
  /**
   * A shell command line (`npm test 2>&1 | tail -30`, `cd pkg && python3 -m unittest`), run by bash
   * (sh where there is no bash; cmd on Windows) inside the task's sandbox. What the model uses.
   */
  command?: string;
  /** Seconds before the command is stopped. Default 120, at most 600. */
  timeout?: number;
  /** An executable and its argument vector, run with no shell. Kept for COMU's own callers. */
  executable?: string;
  args?: string[];
  cwd?: string;
  /**
   * Run unconfined, outside the task's sandbox. The orchestrator asks a person for every such call,
   * in every autonomy mode (ApprovalGate.requiresApproval), and denies it when nobody is watching.
   */
  outsideSandbox?: boolean;
}

/** What a sandboxed command's failure looks like when the sandbox, not the code, is the cause. */
const SANDBOX_SYMPTOMS = /Read-only file system|EROFS|ENETUNREACH|EAI_AGAIN|ENOTFOUND|getaddrinfo|Network is unreachable|Could not resolve host|Temporary failure in name resolution|network request failed|Name or service not known/i;

export class TerminalTool implements AgentTool<ExecuteCommandArgs, CommandResult> {
  name = "execute_command";
  description =
    "Runs a shell command in the workspace and returns its exit code and output (the end of it when long). Use it to run tests, builds, linters and scripts, to try code (python3 -c, node -e), and for git status/diff/log. Pipes, && and redirection work. Each call starts in the workspace root (or cwd); `cd` does not carry over to the next call. Default timeout 120 seconds; pass timeout (up to 600) for slow commands. Prefer read_file, search_text and find_files for reading and searching, and edit_file/write_file for changing files.";
  capabilities: ToolCapability[] = ["execute"];

  inputSchema = {
    type: "object",
    properties: {
      command: {
        type: "string",
        description: "The command line to run, e.g. 'python3 -m unittest discover -s tests' or 'npm test 2>&1 | tail -40'"
      },
      cwd: {
        type: "string",
        description: "Folder to run it in, relative to the workspace root. Defaults to the root."
      },
      timeout: {
        type: "number",
        description: "Seconds before the command is stopped. Default 120, at most 600."
      },
      outsideSandbox: {
        type: "boolean",
        description: "Run outside COMU's sandbox. Only for a command that cannot work inside it (it needs the network, or to write outside the workspace). The user is asked every time, in every mode."
      }
    },
    required: ["command"]
  };

  private policy = new CommandPolicy();
  private processManager = new ProcessManager();

  async execute(args: ExecuteCommandArgs, context: ToolContext): Promise<CommandResult> {
    throwIfAborted(context.abortSignal, "execute_command");

    const rootPath = context.workspace.rootPath;
    let targetCwd = rootPath;

    if (args.cwd) {
      targetCwd = isAbsolute(args.cwd) ? args.cwd : resolve(rootPath, args.cwd);
    }

    // The shared workspace boundary. A startsWith check used to live here, which let a sibling
    // directory with a matching name prefix through; there is now one implementation for every
    // caller.
    if (!isInsideWorkspace(targetCwd, rootPath)) {
      throw new Error(`WORKSPACE_BOUNDARY_VIOLATION: Cannot execute command outside of workspace root: ${rootPath}`);
    }

    const shellLine = typeof args.command === "string" && args.command.trim() ? args.command : undefined;
    if (!shellLine && !args.executable) {
      throw new Error("INVALID_ARGUMENTS: give the command to run as `command`, e.g. { \"command\": \"npm test\" }.");
    }
    const plan: CommandPlan = shellLine
      ? { ...shellInvocation(shellLine), cwd: targetCwd, source: "AGENT" }
      : { executable: String(args.executable), args: Array.isArray(args.args) ? args.args.map(String) : [], cwd: targetCwd, source: "AGENT" };

    // Under bubblewrap the task's /tmp is its own (packages/sandbox wrap.ts), so rm may clean it.
    const privateTmp = args.outsideSandbox !== true && context.sandbox?.kind === "bubblewrap";
    const decision = shellLine
      ? this.policy.evaluateShell(shellLine, { outsideSandbox: args.outsideSandbox === true, workspaceRoot: rootPath, privateTmp })
      : this.policy.evaluate(plan);
    if (decision.decision !== "ALLOW") {
      throw new Error(`COMMAND_DENIED: ${decision.reason} (Category: ${decision.category})`);
    }

    // Confined unless the call was approved to run outside; refused when the task requires a
    // sandbox this machine does not have.
    const confinement = context.sandbox;
    const outside = args.outsideSandbox === true;
    if (confinement?.kind === "refuse" && !outside) {
      throw new Error(`SANDBOX_REQUIRED: ${confinement.reason} A command can still run unconfined with outsideSandbox: true, which asks the user.`);
    }
    const sandbox = !outside && confinement && (confinement.kind === "bubblewrap" || confinement.kind === "seatbelt") ? confinement : undefined;

    const result = await this.processManager.start(plan, {
      timeoutMs: commandTimeoutMs(args.timeout, context.limits.maxCommandTimeoutMs),
      maxStdoutBytes: context.limits.maxStdoutBytes || 1024 * 1024,
      maxStderrBytes: context.limits.maxStderrBytes || 1024 * 1024,
      maxCombinedOutputBytes: context.limits.maxCombinedOutputBytes || 2 * 1024 * 1024,
      abortSignal: context.abortSignal,
      sandbox
    });

    if (result.timedOut) {
      const seconds = Math.round(commandTimeoutMs(args.timeout, context.limits.maxCommandTimeoutMs) / 1000);
      // A test run or a quick check that takes this long is far more often stuck than slow: in the
      // blind py-cron, three one-off checks of the model's own code ran to the limit in an endless
      // search, six minutes of a fifteen-minute task, each answered "run it with a larger timeout".
      const output = `${result.stdout}${result.stderr}`;
      throw new Error(
        `COMMAND_TIMEOUT: stopped after ${seconds}s${output.trim() ? "" : " with no output"}. A test or a check that runs this long is usually stuck, not slow: an endless loop, or a wait that never ends, in the code it ran. Find that before running it again, and run quick checks under a short limit (\`timeout 10 …\`). Only a command you know is slow, such as a full build, needs a larger timeout (at most 600). Output so far:\n${tailOf(output, 4000)}`
      );
    }

    if (result.cancelled) {
      throw new Error(`COMMAND_CANCELLED: Process was cancelled.`);
    }

    const sanitized = OutputSanitizer.sanitizeResult(result) as CommandResult & { outsideSandbox?: boolean; sandboxNote?: string };
    // Said only where there was a sandbox to leave (or one required): unconfined is the norm otherwise.
    if (outside && confinement && confinement.kind !== "none") sanitized.outsideSandbox = true;
    // A failure the sandbox explains is said to be one, with what to do about it.
    if (sandbox && sanitized.exitCode !== 0 && SANDBOX_SYMPTOMS.test(`${sanitized.stderr}\n${sanitized.stdout}`)) {
      sanitized.sandboxNote = `This ran in COMU's sandbox: the workspace is writable, the rest of the file system read-only${sandbox.network ? "" : ", and there is no network"}. If it failed for that reason and the command really needs it, run it again with outsideSandbox: true; the user is asked.`;
    }
    return sanitized;
  }
}

/** The time a command may take: what the call asked for, within 1s..600s; else the context's, else 120s. */
export function commandTimeoutMs(requestedSeconds: unknown, contextMs?: number): number {
  const asked = Number(requestedSeconds);
  if (Number.isFinite(asked) && asked > 0) return Math.min(600, Math.max(1, asked)) * 1000;
  return contextMs && contextMs > 0 ? contextMs : 120_000;
}

function tailOf(text: string, max: number): string {
  return text.length > max ? `…${text.slice(-max)}` : text;
}
