import { AgentTool, ToolCapability, ToolContext, isInsideWorkspace, throwIfAborted } from '@comu/tool-core';
import { CommandPlan, CommandResult } from './command_plan';
import { CommandPolicy } from './policy';
import { ProcessManager } from './process_manager';
import { OutputSanitizer } from './output_sanitizer';
import { resolve, isAbsolute } from 'path';

export interface ExecuteCommandArgs {
  executable: string;
  args: string[];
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
  description = "Executes a development command in the terminal. The command must be an approved safe development command (e.g. npm, tsc, python). Shell injection or arbitrary execution is prohibited. Do NOT use shell operators like && or >.";
  capabilities: ToolCapability[] = ["execute"];
  
  inputSchema = {
    type: "object",
    properties: {
      executable: {
        type: "string",
        description: "The executable to run (e.g., 'npm', 'tsc', 'pytest')"
      },
      args: {
        type: "array",
        items: { type: "string" },
        description: "Arguments to pass to the executable"
      },
      cwd: {
        type: "string",
        description: "Working directory relative to the workspace root. Defaults to the root if omitted."
      },
      outsideSandbox: {
        type: "boolean",
        description: "Run outside COMU's sandbox. Only for a command that cannot work inside it (it needs the network, or to write outside the workspace). The user is asked every time, in every mode."
      }
    },
    required: ["executable", "args"]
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

    const plan: CommandPlan = {
      executable: args.executable,
      args: args.args,
      cwd: targetCwd,
      source: "AGENT"
    };

    const decision = this.policy.evaluate(plan);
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
      timeoutMs: context.limits.maxCommandTimeoutMs || 30000, // 30 seconds default
      maxStdoutBytes: context.limits.maxStdoutBytes || 1024 * 1024,
      maxStderrBytes: context.limits.maxStderrBytes || 1024 * 1024,
      maxCombinedOutputBytes: context.limits.maxCombinedOutputBytes || 2 * 1024 * 1024,
      abortSignal: context.abortSignal,
      sandbox
    });

    if (result.timedOut) {
      throw new Error(`COMMAND_TIMEOUT: Process timed out. stdout: ${result.stdout} stderr: ${result.stderr}`);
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
