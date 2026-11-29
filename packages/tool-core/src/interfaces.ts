export type ToolCapability = "read" | "write" | "execute" | "network";

export type PermissionDecision = "ALLOW" | "DENY" | "ASK_USER";

export interface ToolPermissions {
  capabilities: Record<ToolCapability, PermissionDecision>;
}

/**
 * How the commands a task runs are confined by the operating system, decided once per task.
 *
 * A sandbox: the whole file system readable except `hidden`, writable only at `writable` (the
 * workspace, a private temporary folder, build caches), and no network unless `network`. "refuse":
 * the task asked for a sandbox that this machine cannot provide, so commands do not run. "none" or
 * absent: commands run unconfined (turned off, or none available and not required).
 */
export type CommandConfinement =
  | {
      kind: "bubblewrap" | "seatbelt";
      /** The sandbox program: bwrap or sandbox-exec. */
      executable: string;
      writable: string[];
      hidden: string[];
      network: boolean;
      /** The private temporary folder commands get as TMPDIR, when the sandbox does not make one. */
      tmpDir?: string;
    }
  | { kind: "refuse"; reason: string }
  /** Commands run unconfined, and why: the sandbox is turned off, or this machine has none. */
  | { kind: "none"; reason: string };

export interface ToolContext {
  taskId: string;
  runId?: string;
  stepId?: string;
  workspace: {
    rootPath: string;
  };
  /**
   * Required, and the only cancellation mechanism. It used to be optional alongside a second
   * `CancellationSignal`, and two optional ways to say the same thing is why tools drifted apart
   * on whether Stop worked. Callers with nothing to cancel pass `neverAborted()`.
   */
  abortSignal: AbortSignal;
  limits: {
    maxResults?: number;
    maxBytes?: number;
    timeoutMs?: number;
    maxCommandTimeoutMs?: number;
    maxStdoutBytes?: number;
    maxStderrBytes?: number;
    maxCombinedOutputBytes?: number;
    maxConcurrentProcesses?: number;
  };
  permissions?: ToolPermissions;
  /** How commands this task runs are confined. Absent: they are not. */
  sandbox?: CommandConfinement;
  onTrace?: (
    eventType: "TOOL_REQUEST" | "TOOL_STARTED" | "TOOL_COMPLETED" | "TOOL_FAILED" | "VALIDATION_STARTED" | "VALIDATION_COMPLETED",
    toolCallId?: string
  ) => void;
}

/**
 * "always": a human must approve every call regardless of autonomy (git push).
 * "byAutonomy" (default): approval is required only when the autonomy level says so.
 */
export type ToolApprovalRequirement = "always" | "byAutonomy";

export interface AgentTool<TArgs = any, TResult = any> {
  name: string;
  description: string;
  capabilities: ToolCapability[];
  requiresApproval?: ToolApprovalRequirement;
  /** Set for a tool that is not one of COMU's own, such as an MCP server's. */
  origin?: { kind: "mcp"; server: string; tool: string };
  inputSchema: any; // JSON Schema for arguments
  execute(args: TArgs, context: ToolContext): Promise<TResult>;
}
