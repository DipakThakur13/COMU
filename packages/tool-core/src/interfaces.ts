export type ToolCapability = "read" | "write" | "execute" | "network";

export type PermissionDecision = "ALLOW" | "DENY" | "ASK_USER";

export interface ToolPermissions {
  capabilities: Record<ToolCapability, PermissionDecision>;
}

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
