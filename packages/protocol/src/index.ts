export interface SelectionContext {
  filePath: string;
  startLine: number;
  startCharacter: number;
  endLine: number;
  endCharacter: number;
  text: string;
}

/** Interaction mode chosen in the composer. AUTO asks the runtime to classify the prompt. */
export type TaskMode = "AUTO" | "CHAT" | "ASK" | "PLAN" | "AGENT";
export const TASK_MODES: readonly TaskMode[] = ["AUTO", "CHAT", "ASK", "PLAN", "AGENT"];

/**
 * How much the agent may do without asking.
 *  - readonly: read-only contract regardless of mode
 *  - ask: every write or command needs a human decision (default for AGENT tasks)
 *  - auto: no approvals except tools that always require one (git push)
 */
export type TaskAutonomy = "readonly" | "ask" | "auto";
export const TASK_AUTONOMY_LEVELS: readonly TaskAutonomy[] = ["readonly", "ask", "auto"];

let eventSequence = 0;

/**
 * An event id no other event from this process shares. A timestamp alone is not one: a turn emits
 * several events in the same millisecond, and every reader that drops repeats (the panel's reducer
 * does, since a reconnect replays history) would drop all but the first. `suffix` only makes the id
 * easier to read in a log.
 */
export function newEventId(suffix?: string): string {
  eventSequence = (eventSequence + 1) % Number.MAX_SAFE_INTEGER;
  return `evt-${Date.now()}-${eventSequence.toString(36)}${suffix ? `-${suffix}` : ""}`;
}

export interface TaskRequest {
  taskId: string;
  prompt: string;
  modelId: string;
  /** Explicit mode. Omitted or AUTO means the runtime classifies the prompt. */
  mode?: TaskMode;
  /** Autonomy level. Omitted means ask. */
  autonomy?: TaskAutonomy;
  workspace: {
    rootPath: string;
    workspaceId?: string;
  };
  editor?: {
    activeFile?: string;
    openFiles?: string[];
    selection?: SelectionContext;
    /** The person sent the active file (and the selection in it) with the message. */
    attached?: boolean;
  };
  /** The repository map at the start of the task. Omitted means the runtime's default. */
  repoMap?: {
    /** The most the map may add to the prompt, in tokens. 0 turns it off. */
    maxTokens?: number;
  };
  /** How the task's commands are confined. Omitted means auto, without the network. */
  sandbox?: {
    mode?: "auto" | "required" | "off";
    network?: boolean;
  };
  /** The task's budget. Omitted means the runtime's defaults (30 steps, 5 minutes). */
  limits?: Partial<Pick<AgentLimits, "maxSteps" | "maxToolCalls" | "maxExecutionTimeMs">>;
  /**
   * The conversation this message continues. If another is current in the folder, this one
   * becomes current first (refused while a task runs there). Omitted: the current conversation.
   */
  sessionId?: string;
}

/**
 * The budget for a task someone is watching, in the panel or the terminal: room to build
 * something from an empty folder, where the runtime's defaults (30 steps, 5 minutes) stop a few
 * files in. The person can stop it at any time; the limit only guards against a task that never
 * ends. Tool calls scale with steps, since a step can make several.
 */
export function interactiveTaskLimits(maxSteps = 100, maxMinutes = 30): { maxSteps: number; maxToolCalls: number; maxExecutionTimeMs: number } {
  const steps = Number.isInteger(maxSteps) && maxSteps >= 5 ? Math.min(maxSteps, 1000) : 100;
  const minutes = Number.isFinite(maxMinutes) && maxMinutes >= 1 ? Math.min(maxMinutes, 120) : 30;
  return { maxSteps: steps, maxToolCalls: Math.min(steps * 3, 5000), maxExecutionTimeMs: Math.round(minutes * 60_000) };
}

export type TraceEventType =
  | "MODEL_REQUEST"
  | "MODEL_RESPONSE"
  | "TOOL_REQUEST"
  | "TOOL_STARTED"
  | "TOOL_COMPLETED"
  | "TOOL_FAILED"
  | "VALIDATION_STARTED"
  | "VALIDATION_COMPLETED"
  | "STATE_CHANGED";

export interface ExecutionTraceEvent extends AgentEventBase {
  type: "execution.trace";
  runId: string;
  stepId: string;
  toolCallId?: string;
  eventType: TraceEventType;
}

export interface ModelRequestEventBase extends AgentEventBase {
  requestId: string;
  runId: string;
  attempt: number;
}

export interface ModelRequestCreatedEvent extends ModelRequestEventBase {
  type: "model_request.created";
}

export interface ModelRequestStartedEvent extends ModelRequestEventBase {
  type: "model_request.started";
}

export interface ModelTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ModelRequestSucceededEvent extends ModelRequestEventBase {
  type: "model_request.succeeded";
  latencyMs: number;
  /**
   * Tokens the provider reported for this request. Present whenever the provider returns usage;
   * the interface accumulates these to show budget burn while a task runs.
   */
  usage?: ModelTokenUsage;
  /** Cost in USD when the model's profile carries a price. Absent means unknown, never zero. */
  costUsd?: number;
  model?: string;
  /**
   * The reply's text, present only when none of it streamed. A provider that answers in one piece
   * emits no token deltas, and without this a reply between tool calls ("Now let me update the
   * routes") reached no surface at all: only the task's final answer did.
   */
  text?: string;
  /** The reply's reasoning, on the same terms as `text`. */
  reasoning?: string;
  /** With `text` or `reasoning`: the stream it belongs to, as on token deltas. A worker's reply is not the thread's. */
  channel?: ModelStreamChannel;
  subagentId?: string;
}

/**
 * Which stream a token delta belongs to. Subagent turns are a separate channel and must never be
 * interleaved into the main assistant stream: the interface routes them to that worker's entry.
 */
export type ModelStreamChannel = "main" | "subagent";

export type ModelDeltaKind = "text" | "reasoning";

/**
 * A chunk of generated text as it arrives. Additive only: the accumulated final text still arrives
 * through task.completed.finalText, and a consumer that ignores deltas loses nothing.
 */
export interface ModelTokenDeltaEvent extends AgentEventBase {
  type: "model.token_delta";
  requestId: string;
  runId: string;
  channel: ModelStreamChannel;
  /** Set when channel is "subagent". */
  subagentId?: string;
  kind: ModelDeltaKind;
  /** Text appended since the previous delta for this requestId and kind. */
  delta: string;
  /** Monotonic per (requestId, kind), starting at 0, so a consumer can detect a gap. */
  index: number;
  /**
   * Last index contained in this message when several consecutive deltas were coalesced into one
   * before forwarding. Absent means the message carries exactly `index`. Coalescing must preserve
   * the range, otherwise the receiver's gap detection would fire on its own batching.
   */
  endIndex?: number;
}

export interface ModelRequestFailedEvent extends ModelRequestEventBase {
  type: "model_request.failed";
  error: string;
}

export interface ModelRequestTimedOutEvent extends ModelRequestEventBase {
  type: "model_request.timed_out";
  timeoutMs: number;
}

export interface ModelRequestCancelledEvent extends ModelRequestEventBase {
  type: "model_request.cancelled";
}

export interface ModelRequestRetryingEvent extends ModelRequestEventBase {
  type: "model_request.retrying";
  delayMs: number;
  nextAttempt: number;
}

export interface AgentEventBase {
  type: string;
  eventId: string;
  taskId: string;
  timestamp: string;
}

export interface TaskStartedEvent extends AgentEventBase {
  type: "task.started";
}

/**
 * A new turn of the workspace's session begins: the user said something.
 *
 * The first event of every task. It is the thread's boundary, typed, so a consumer never finds
 * where one turn ends by reading a status sentence: the reducer files the previous turn away when
 * this arrives for a new task, and the message shown for the turn is `prompt`, verbatim.
 */
export interface TurnStartedEvent extends AgentEventBase {
  type: "turn.started";
  turnId: string;
  /** What the user asked, as sent. */
  prompt: string;
}

/**
 * A turn's changes were undone: every file it changed is back as it was before it. Published by the
 * extension after the runtime's undo succeeds. `taskId` is the undone turn's, not the live task's.
 */
export interface TurnUndoneEvent extends AgentEventBase {
  type: "turn.undone";
  turnId: string;
  files: Array<{ path: string; action: "restored" | "deleted" | "absent" }>;
}

export interface AgentStatusEvent extends AgentEventBase {
  type: "agent.status";
  /** The sentence the runtime uses for this transition, e.g. "Executing tools...". */
  status: string;
  /**
   * The state machine's own name for what it moved to, e.g. "TOOL_CALLING".
   *
   * `status` is a message written for a log, and a consumer that has to infer the state from its
   * wording gets it wrong as soon as the wording changes. The state belongs to the interface's
   * live status line; the message does not belong in history at all.
   */
  state?: string;
}

/** Published once per task when the interaction mode is settled, whether chosen by the user or classified. */
export interface TaskModeResolvedEvent extends AgentEventBase {
  type: "task.mode_resolved";
  mode: "CHAT" | "ASK" | "PLAN" | "AGENT" | "AMBIGUOUS";
  source: "explicit" | "deterministic" | "context" | "model" | "fallback";
  confidence: number;
  reasons?: string[];
}

export interface ToolStartedEvent extends AgentEventBase {
  type: "tool.started";
  /** Set for a tool that is not one of COMU's own, such as an MCP server's. */
  origin?: ToolOrigin;
  tool: string;
  /**
   * The one thing this call is about: a path, a directory, a search query or a command line.
   *
   * Bounded and deliberately not the argument object. An interface that only knows the tool's
   * name can say nothing more useful than the tool's name, which is how "Generic started:
   * list_directory" happened; carrying the whole arguments would put file content into the event
   * stream, which is not the interface's business.
   */
  target?: string;
  /** The model's id for this call, so a completion can be paired with its start. */
  toolCallId?: string;
}

export interface ToolCompletedEvent extends AgentEventBase {
  type: "tool.completed";
  origin?: ToolOrigin;
  tool: string;
  /** See ToolStartedEvent.target. */
  target?: string;
  toolCallId?: string;
  result?: any;
}

export interface ChangeCreatedEvent extends AgentEventBase {
  type: "change.created";
  path: string;
  operation: "CREATE" | "MODIFY";
  /** Lines added and removed against what was on disk before the task touched the file. */
  additions?: number;
  deletions?: number;
  /** sha256 of the file's content after this change, so a reader can tell which content it means. */
  hash?: string;
}

/**
 * An MCP server COMU may connect to. Only servers the person has trusted reach the runtime: their
 * own settings, or a workspace's declaration they approved (the extension decides; see
 * apps/vscode-extension/src/mcp).
 */
export type McpServerConfig =
  | {
      name: string;
      type: "stdio";
      command: string;
      args?: string[];
      env?: Record<string, string>;
      cwd?: string;
      /** Where it was declared: the person's own settings, or the workspace (the repository). */
      scope?: "user" | "workspace";
      /** false: run unconfined. Honoured only for a server in the person's own settings. */
      sandbox?: boolean;
      /** false: no network in its sandbox. Servers have the network by default: most bridge to one. */
      network?: boolean;
    }
  | { name: string; type: "http"; url: string; headers?: Record<string, string> };

export interface McpServerStatus {
  name: string;
  type: "stdio" | "http";
  status: "connecting" | "connected" | "failed";
  error?: string;
  tools: Array<{ name: string; title?: string; readOnly: boolean }>;
  /** The sandbox a stdio server runs in, when it runs in one. */
  sandbox?: "bubblewrap" | "seatbelt";
  /** Why a stdio server runs unconfined, when it does. */
  unconfined?: string;
}

/** Where a tool comes from, when it is not one of COMU's own. */
export interface ToolOrigin {
  kind: "mcp";
  server: string;
  /** The tool's name on its server, before COMU namespaced it. */
  tool: string;
}

/**
 * One problem a language service reported for a file: the editor's diagnostics, as COMU passes them
 * on. Errors and warnings only; information and hints are not worth a model's attention.
 */
export interface ReportedDiagnostic {
  severity: "error" | "warning";
  message: string;
  /** 1-based, as a person reads them. */
  line: number;
  column: number;
  /** The language service that reported it, e.g. "ts" or "eslint". */
  source?: string;
  code?: string;
}

/**
 * What the editor knows about a set of files, pushed by the extension to the runtime
 * (POST /v1/workspace/diagnostics). `contentHash` is the sha256 of the text the diagnostics were
 * computed on, when the editor has the file open: it is what lets the runtime refuse diagnostics of
 * an older version of a file it just changed. An empty `files` list says the extension is there.
 */
export interface WorkspaceDiagnosticsReport {
  workspace: { rootPath: string };
  files: Array<{ path: string; contentHash?: string; diagnostics: ReportedDiagnostic[] }>;
}

/** The problems VS Code reported in a file after COMU changed it. */
export interface DiagnosticsReportedEvent extends AgentEventBase {
  type: "diagnostics.reported";
  path: string;
  errors: number;
  warnings: number;
  /** How many of them were not there before the change. */
  introduced: number;
  items: Array<ReportedDiagnostic & { introduced: boolean }>;
}

export interface TaskCompletedEvent extends AgentEventBase {
  type: "task.completed";
  finalText?: string;
  /**
   * What verification established for this completion. A completion is not a claim that the work
   * was verified: NOT_VERIFIED completes too, and a consumer must not read it as PASSED.
   */
  verification?: VerificationStatus;
}

export interface TaskFailedEvent extends AgentEventBase {
  type: "task.failed";
  error: string;
  payload?: {
    code: string;
    message: string;
    /** With MODEL_UNAVAILABLE: the model its provider no longer serves, so a host stops offering it. */
    providerId?: string;
    modelId?: string;
  };
}

export interface TaskCancelledEvent extends AgentEventBase {
  type: "task.cancelled";
}

export interface AgentLimitReachedEvent extends AgentEventBase {
  type: "agent.limit_reached";
  limit: string;
}

/**
 * The conversation was shortened to fit the model's context window before a request.
 *
 * Older tool output and long earlier messages were replaced by short notes saying what they were.
 * Recorded so that "the model forgot what it read" is visible in the journal, not inferred.
 */
export interface ContextCompactedEvent extends AgentEventBase {
  type: "context.compacted";
  /** Estimated tokens of the conversation before and after, excluding the system prompt and tools. */
  tokensBefore: number;
  tokensAfter: number;
  /** What the conversation had to fit in: the window less the system prompt, tools and a reply. */
  budgetTokens: number;
  /** How many messages were shortened or dropped. */
  elided: number;
  /**
   * "window": to fit the model's context window. "working": old tool output, which the model can get
   * again, shortened to keep each request to a working size. Absent means "window".
   */
  reason?: "window" | "working";
}

/**
 * The repository map was built for the task's first prompt, or could not be.
 *
 * Recorded so that what the model was shown about the codebase, and what it cost, is in the
 * journal: how much of the repository was indexed, from the cache or parsed now, and which files the
 * ranking was focused on.
 */
export interface ContextRepoMappedEvent extends AgentEventBase {
  type: "context.repo_mapped";
  /** Estimated tokens the map adds to the prompt, and what it was allowed. */
  tokens: number;
  budgetTokens: number;
  filesShown: number;
  symbolsShown: number;
  /** Source files found, and how many were indexed (parsed now, or from the cache). */
  sourceFiles: number;
  filesIndexed: number;
  parsed: number;
  fromCache: number;
  /** Not every source file could be indexed in the time allowed. */
  partial: boolean;
  durationMs: number;
  focusFiles: string[];
  languages: Record<string, number>;
  /** Why there is no map, when building one failed. The task goes on without it. */
  error?: string;
}

/**
 * How the task's commands are confined: in which operating-system sandbox, with or without the
 * network, or why they are not ("none") or will not run at all ("refuse").
 */
export interface TaskSandboxEvent extends AgentEventBase {
  type: "task.sandbox";
  sandbox: "bubblewrap" | "seatbelt" | "none" | "refuse";
  network?: boolean;
  /** How many credential and socket paths are hidden from commands. */
  hidden?: number;
  reason?: string;
}

export interface CommandStartedEvent extends AgentEventBase {
  type: "command.started";
  commandId: string;
}

export interface CommandCompletedEvent extends AgentEventBase {
  type: "command.completed";
  commandId: string;
}

export interface CommandFailedEvent extends AgentEventBase {
  type: "command.failed";
  commandId: string;
}

export interface CommandTimeoutEvent extends AgentEventBase {
  type: "command.timeout";
  commandId: string;
}

export interface CommandCancelledEvent extends AgentEventBase {
  type: "command.cancelled";
  commandId: string;
}

// ==========================================
// Milestone 6: Plan Types
// ==========================================

export type PlanStepType =
  | "INVESTIGATE"
  | "IMPLEMENT"
  | "VALIDATE"
  | "DIAGNOSE"
  | "REPAIR"
  | "USER_INPUT";

export type PlanStepStatus =
  | "PENDING"
  | "RUNNING"
  | "COMPLETED"
  | "FAILED"
  | "BLOCKED"
  | "SKIPPED";

export type TaskPlanStatus =
  | "DRAFT"
  | "READY"
  | "EXECUTING"
  | "VERIFYING"
  | "WAITING_FOR_USER"
  | "COMPLETED"
  | "FAILED"
  | "BLOCKED";

export interface PlanStep {
  id: string;
  type: PlanStepType;
  title: string;
  description: string;
  dependencies: string[];
  status: PlanStepStatus;
  attempts: number;
  resultSummary?: string;
}

export interface TaskPlan {
  planId: string;
  taskId: string;
  version: number;
  goal: string;
  steps: PlanStep[];
  status: TaskPlanStatus;
  createdAt: string;
  updatedAt: string;
}

// ==========================================
// Milestone 6: Verification & Integrity Types
// ==========================================

/**
 * What verification established.
 *
 * NOT_VERIFIED is not a kind of PASSED: nothing that was checked is evidence the task's change is
 * right, either because nothing was required (a read-only task) or because every required check
 * passed before the change as well. UNAVAILABLE means a required check could not run at all, which
 * is not the same as running and failing. Decision 0017: the distinction travels in this field.
 */
export type VerificationStatus =
  | "PASSED"
  | "FAILED"
  | "PARTIAL"
  | "UNAVAILABLE"
  | "NOT_VERIFIED";

export type VerificationCheckStatus =
  | "PASSED"
  | "FAILED"
  | "SKIPPED"
  | "UNAVAILABLE"
  | "CANCELLED";

export type FailureSeverity =
  | "INFO"
  | "WARNING"
  | "ERROR"
  | "CRITICAL";

export interface VerificationEvidence {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  diagnostics?: string[];
  affectedFiles?: string[];
  durationMs?: number;
}

export interface VerificationCheck {
  id: string;
  name: string;
  required: boolean;
  status: VerificationCheckStatus;
  severity?: FailureSeverity;
  validatorId?: string;
  command?: string;
  cwd?: string;
  exitCode?: number;
  startTime?: string;
  completionTime?: string;
  skipReason?: string;
  details?: string;
  evidence?: VerificationEvidence;
}

export interface VerificationResult {
  verificationId: string;
  taskId: string;
  status: VerificationStatus;
  checks: VerificationCheck[];
  summary: string;
  durationMs: number;
  timestamp: string;
  /** Why the result is NOT_VERIFIED, in words, when it is. */
  notVerifiedReason?: string;
}

export type WorkspaceIntegrityStatus =
  | "VERIFIED"
  | "CHANGED_EXTERNALLY"
  | "CONFLICT"
  | "UNKNOWN";

export interface WorkspaceIntegrityResult {
  status: WorkspaceIntegrityStatus;
  details?: string;
  checkedAt: string;
  conflicts?: string[];
}

// ==========================================
// Milestone 6: Failure & Diagnostic Types
// ==========================================

export type FailureType =
  | "TYPE_ERROR"
  | "TEST_FAILURE"
  | "BUILD_FAILURE"
  | "LINT_FAILURE"
  | "RUNTIME_ERROR"
  | "COMMAND_FAILURE"
  | "TIMEOUT"
  | "CONFIGURATION_ERROR"
  | "DEPENDENCY_ERROR"
  | "UNKNOWN";

export interface FailureEvidenceItem {
  type: string;
  message: string;
  file?: string;
  line?: number;
  column?: number;
  code?: string;
  raw?: string;
}

export interface FailureEvidence {
  exitCode?: number;
  stderr?: string;
  stdout?: string;
  stackTrace?: string;
  failingTests?: string[];
  items?: FailureEvidenceItem[];
}

export interface RepairAction {
  type: string;
  description: string;
  targetFiles: string[];
}

export interface FailureDiagnosis {
  diagnosisId: string;
  taskId: string;
  failureType: FailureType;
  summary: string;
  affectedFiles: string[];
  evidence: FailureEvidence;
  confidence: number;
  failureFingerprint: string;
  suggestedActions: RepairAction[];
  timestamp: string;
}

// ==========================================
// Milestone 6: Repair Types
// ==========================================

export interface RepairLimits {
  maxRepairAttempts: number;
  maxValidationRuns: number;
  maxRepairFiles: number;
  maxRepairTimeMs: number;
  maxPlanSteps?: number;
}

export interface RepairAttempt {
  attemptId: string;
  taskId: string;
  attemptNumber: number;
  failureFingerprint: string;
  repairStrategyFingerprint: string;
  repairAttemptFingerprint: string;
  targetFiles: string[];
  changeSummary: string;
  validationStatus: "PASSED" | "FAILED";
  outcome?: string;
  createdAt: string;
}

export interface RepairDecision {
  eligible: boolean;
  reason: string;
  failureFingerprint: string;
  repairStrategyFingerprint?: string;
  targetFiles: string[];
  constraints?: string[];
}

// ==========================================
// Milestone 6: Human Interaction Types
// ==========================================

export type InteractionType = "INPUT" | "APPROVAL";
export type InteractionStatus = "PENDING" | "RESOLVED" | "EXPIRED";

export type InteractionResponse =
  | { type: "APPROVE" }
  | { type: "APPROVE_SESSION"; scopeKey: string }
  /** `message`: what the person wants instead, passed to the model with the denial. */
  | { type: "DENY"; message?: string }
  | { type: "INPUT"; value: string };

export type ApprovalKind = "file_write" | "file_edit" | "command" | "git_push" | "git_commit" | "tool";

/** One "approve for session" breadth the user may choose. Each has its own key and label. */
export interface ApprovalScopeOption {
  key: string;
  label: string;
}

/** Reviewable content of an approval card: the proposed diff, or the exact command. */
export interface ApprovalPayload {
  kind: ApprovalKind;
  tool: string;
  summary: string;
  file?: {
    path: string;
    operation: "CREATE" | "MODIFY";
    diff: string;
    additions: number;
    deletions: number;
    truncated?: boolean;
    note?: string;
    /**
     * Full proposed content, present only for CREATE. A new file has nothing to diff against, so
     * the interface shows the file itself rather than a diff where every line is an addition.
     */
    content?: string;
  };
  command?: {
    executable: string;
    args: string[];
    /** The shell command line, when the command is one (run as `bash -c <shell>`): what a person reads. */
    shell?: string;
    cwd: string;
    /** The sandbox the command will run in, when it will run in one. */
    sandbox?: "bubblewrap" | "seatbelt";
    /** The model asked to run it outside the sandbox: unconfined, with the user's files and network. */
    outsideSandbox?: boolean;
  };
  details?: Record<string, unknown>;
  scopes: ApprovalScopeOption[];
}

export type ApprovalDecisionReason =
  | "APPROVED"
  | "APPROVED_SESSION"
  | "SESSION_GRANT"
  | "DENIED"
  | "TIMEOUT"
  | "NO_HUMAN_OBSERVER"
  | "NO_INTERACTION_CHANNEL";

export interface InteractionRequest {
  interactionId: string;
  taskId: string;
  type: InteractionType;
  title: string;
  message: string;
  options?: string[];
  /** Present on APPROVAL interactions raised by the approval gate. */
  approval?: ApprovalPayload;
  status: InteractionStatus;
  createdAt: string;
  expiresAt: string;
  resolvedAt?: string;
  response?: InteractionResponse;
}

// ==========================================
// Milestone 6: Events
// ==========================================

export interface PlanCreatedEvent extends AgentEventBase {
  type: "plan.created";
  planId: string;
  planVersion: number;
  plan: TaskPlan;
}

export interface PlanUpdatedEvent extends AgentEventBase {
  type: "plan.updated";
  planId: string;
  planVersion: number;
  plan: TaskPlan;
  mutationReason?: string;
}

export interface PlanStepStartedEvent extends AgentEventBase {
  type: "plan.step.started";
  planId: string;
  planVersion: number;
  stepId: string;
}

export interface PlanStepCompletedEvent extends AgentEventBase {
  type: "plan.step.completed";
  planId: string;
  planVersion: number;
  stepId: string;
  resultSummary?: string;
}

export interface PlanStepFailedEvent extends AgentEventBase {
  type: "plan.step.failed";
  planId: string;
  planVersion: number;
  stepId: string;
  error?: string;
}

export interface PlanStepBlockedEvent extends AgentEventBase {
  type: "plan.step.blocked";
  planId: string;
  planVersion: number;
  stepId: string;
  reason?: string;
}

export interface VerificationStartedEvent extends AgentEventBase {
  type: "verification.started";
  verificationId: string;
}

export interface VerificationCompletedEvent extends AgentEventBase {
  type: "verification.completed";
  verificationId: string;
  result: VerificationResult;
}

export interface DiagnosisCreatedEvent extends AgentEventBase {
  type: "diagnosis.created";
  diagnosisId: string;
  diagnosis: FailureDiagnosis;
}

export interface RepairStartedEvent extends AgentEventBase {
  type: "repair.started";
  repairAttemptId: string;
  attemptNumber: number;
  targetFiles: string[];
}

export interface RepairCompletedEvent extends AgentEventBase {
  type: "repair.completed";
  repairAttemptId: string;
  attemptNumber: number;
  outcome: string;
}

export interface RepairFailedEvent extends AgentEventBase {
  type: "repair.failed";
  repairAttemptId: string;
  attemptNumber: number;
  reason: string;
}

export interface InteractionRequestedEvent extends AgentEventBase {
  type: "interaction.requested";
  interactionId: string;
  interaction: InteractionRequest;
}

export interface InteractionRespondedEvent extends AgentEventBase {
  type: "interaction.responded";
  interactionId: string;
  response: InteractionResponse;
}

export interface InteractionExpiredEvent extends AgentEventBase {
  type: "interaction.expired";
  interactionId: string;
}

/** Journal entry for every approval decision, including session grants and automatic denials. */
export interface ApprovalDecidedEvent extends AgentEventBase {
  type: "approval.decided";
  interactionId?: string;
  tool: string;
  kind: ApprovalKind;
  summary: string;
  approved: boolean;
  decision: ApprovalDecisionReason;
  scopeKey?: string;
  path?: string;
  command?: { executable: string; args: string[]; cwd: string; shell?: string };
}

export type AgentEvent =
  | TaskStartedEvent
  | TurnStartedEvent
  | TurnUndoneEvent
  | AgentStatusEvent
  | TaskModeResolvedEvent
  | ToolStartedEvent
  | ToolCompletedEvent
  | ChangeCreatedEvent
  | TaskCompletedEvent
  | TaskFailedEvent
  | TaskCancelledEvent
  | AgentLimitReachedEvent
  | ContextCompactedEvent
  | ContextRepoMappedEvent
  | TaskSandboxEvent
  | DiagnosticsReportedEvent
  | CommandStartedEvent
  | CommandCompletedEvent
  | CommandFailedEvent
  | CommandTimeoutEvent
  | CommandCancelledEvent
  // Milestone 6 additions:
  | PlanCreatedEvent
  | PlanUpdatedEvent
  | PlanStepStartedEvent
  | PlanStepCompletedEvent
  | PlanStepFailedEvent
  | PlanStepBlockedEvent
  | VerificationStartedEvent
  | VerificationCompletedEvent
  | DiagnosisCreatedEvent
  | RepairStartedEvent
  | RepairCompletedEvent
  | RepairFailedEvent
  | InteractionRequestedEvent
  | InteractionRespondedEvent
  | InteractionExpiredEvent
  | ApprovalDecidedEvent
  // Phase 8 additions:
  | ExecutionTraceEvent
  | ModelRequestCreatedEvent
  | ModelRequestStartedEvent
  | ModelRequestSucceededEvent
  | ModelRequestFailedEvent
  | ModelRequestTimedOutEvent
  | ModelRequestCancelledEvent
  | ModelRequestRetryingEvent
  | ModelTokenDeltaEvent
  // Milestone 7 additions:
  | MemoryRecordedEvent
  | MemoryUpdatedEvent
  | MemoryRetrievedEvent
  | MemoryInvalidatedEvent
  | GitBranchCreatedEvent
  | GitStageProposedEvent
  | GitStageCompletedEvent
  | GitCommitProposedEvent
  | GitCommitCompletedEvent
  | GitPushRequestedEvent
  | GitPushCompletedEvent
  | GitPushDeniedEvent
  | SubagentStartedEvent
  | SubagentCompletedEvent
  | SubagentFailedEvent
  | SubagentCancelledEvent
  | WebDocsRequestedEvent
  | WebDocsCompletedEvent
  | WebDocsBlockedEvent;

export interface AgentLimits {
  maxSteps: number;
  maxToolCalls: number;
  /** Execution budget. Time spent waiting for a human decision does not count against it. */
  maxExecutionTimeMs: number;
  /** Bounded wait for an approval decision; expiry is a denial. Defaults to 10 minutes. */
  approvalTimeoutMs?: number;
  /**
   * How long the gate waits for a human observer to attach before treating the task as headless.
   * The panel subscribes to the event stream only after the task is created, so a fast model can
   * reach its first approval before the subscription lands. Defaults to 3 seconds.
   */
  approvalObserverGraceMs?: number;
  maxRepairAttempts?: number;
  maxValidationRuns?: number;
  maxRepairFiles?: number;
  maxRepairTimeMs?: number;
  /**
   * How long a single model request may take before it is abandoned.
   *
   * A per-task setting because it depends entirely on the model: a small instruct model answers in
   * a second and a large reasoning model can take a minute on a full prompt. Defaults to 120s.
   */
  modelRequestTimeoutMs?: number;
  /**
   * The size, in tokens, past which old tool output in a task's conversation is shortened to a note
   * before each request, whatever the model's window (the newest stretch of output is kept whole).
   * Default 32k; 0 turns it off and leaves only fitting the window.
   */
  workingContextTokens?: number;
  maxPlanSteps?: number;
  maxSubagentsPerTask?: number;
  maxSubagentDepth?: number;
  maxTotalSubagentSteps?: number;
}

// ==========================================
// Milestone 7: Memory Models
// ==========================================

export type WorkspaceMemoryType = "CONVENTION" | "LESSON" | "EPISODE";

export type MemorySource = "USER" | "TOOL" | "VERIFICATION" | "AGENT";

export type MemoryTrustLevel =
  | "USER_VERIFIED"
  | "VERIFIED_EVIDENCE"
  | "TASK_VERIFIED"
  | "AGENT_DERIVED"
  | "UNVERIFIED";

export type MemoryStatus = "ACTIVE" | "STALE" | "INVALIDATED";

export interface WorkspaceMemoryEntry {
  id: string;
  workspaceId: string;
  type: WorkspaceMemoryType;
  content: string;
  source: MemorySource;
  trustLevel: MemoryTrustLevel;
  confidence: number;
  createdAt: string;
  updatedAt: string;
  verifiedAt?: string;
  invalidatedAt?: string;
  status: MemoryStatus;
  scope: {
    workspaceId: string;
    branch?: string;
    files?: string[];
  };
  evidence?: {
    taskId?: string;
    files?: string[];
    verificationIds?: string[];
    commands?: string[];
  };
  contentHash: string;
}

export interface MemoryQuery {
  workspaceId: string;
  text?: string;
  types?: WorkspaceMemoryType[];
  files?: string[];
  branch?: string;
  minTrust?: MemoryTrustLevel;
  limit?: number;
}

export interface MemoryRetrievalExplanation {
  entry: WorkspaceMemoryEntry;
  matchScore: number;
  relevanceScore: number;
  trustScore: number;
  freshnessScore: number;
  matchReason: string;
  isStale: boolean;
}

export interface MemoryQueryResult {
  entries: WorkspaceMemoryEntry[];
  explanations: MemoryRetrievalExplanation[];
}

export interface TaskEpisode {
  episodeId: string;
  taskId: string;
  workspaceId: string;
  goal: string;
  summary: string;
  changes: { path: string; operation: string }[];
  verificationStatus?: string;
  outcome: "COMPLETED" | "FAILED" | "CANCELLED";
  createdAt: string;
  evidenceReferences?: string[];
}

// ==========================================
// Milestone 7: Controlled Git Governance
// ==========================================

export interface GitBranchResult {
  success: boolean;
  branchName: string;
  created: boolean;
  previousBranch?: string;
  error?: string;
}

export interface GitStagePlan {
  taskId: string;
  authorizedFiles: string[];
}

export interface GitStageResult {
  success: boolean;
  stagedFiles: string[];
  cachedDiff: string;
  matchesChangeSet: boolean;
  error?: string;
}

export interface GitCommitPlan {
  taskId: string;
  message: string;
  authorizedChangeSetFiles: string[];
}

export interface GitCommitResult {
  success: boolean;
  commitHash?: string;
  message: string;
  branch: string;
  fileCount: number;
  error?: string;
}

export interface GitPushRequest {
  taskId: string;
  remote: string;
  branch: string;
  commitHash: string;
}

export interface GitPushResult {
  success: boolean;
  remote: string;
  branch: string;
  commitHash: string;
  error?: string;
}

// ==========================================
// Milestone 7: Supervised Worker Subagents
// ==========================================

/**
 * RESEARCH reads, VERIFICATION runs the project's checks, IMPLEMENTATION changes code in a private
 * copy of the workspace and returns the change as a proposal for the lead agent to apply.
 */
export type SubagentType = "RESEARCH" | "VERIFICATION" | "IMPLEMENTATION";

/** One file an implementation worker changed in its private copy. Not applied to the workspace. */
export interface WorkerProposalFile {
  path: string;
  operation: "CREATE" | "MODIFY";
  additions: number;
  deletions: number;
  /** Unified diff against the file as the worker found it. */
  diff: string;
}

export interface WorkerProposal {
  files: WorkerProposalFile[];
}

export type SubagentStatus =
  | "STARTING"
  | "RUNNING"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED"
  | "LIMIT_REACHED";

export interface SubagentBudget {
  maxSteps: number;
  maxToolCalls: number;
  maxExecutionTimeMs: number;
  maxOutputBytes?: number;
}

export interface SubagentTask {
  subagentId: string;
  parentTaskId: string;
  type: SubagentType;
  depth: 1;
  goal: string;
  budget: SubagentBudget;
  capabilities: string[];
}

export interface SubagentResult {
  subagentId: string;
  parentTaskId: string;
  type: SubagentType;
  status: SubagentStatus;
  summary: string;
  findings?: string[];
  evidence?: any;
  usage: {
    steps: number;
    toolCalls: number;
    durationMs: number;
  };
  error?: string;
  /** What an implementation worker changed in its private copy, for the lead agent to apply. */
  proposal?: WorkerProposal;
}

// ==========================================
// Milestone 7: Sandboxed Web Documentation
// ==========================================

export interface WebDocRequest {
  url: string;
  maxBytes?: number;
}

export interface WebDocEvidence {
  canonicalUrl: string;
  sourceDomain: string;
  contentType: string;
  retrievedAt: string;
  contentLength: number;
}

export interface WebDocResult {
  url: string;
  canonicalUrl: string;
  sourceDomain: string;
  title: string;
  content: string;
  evidence: WebDocEvidence;
  error?: string;
}

// ==========================================
// Milestone 7: Canonical Events
// ==========================================

export interface MemoryRecordedEvent extends AgentEventBase {
  type: "memory.recorded";
  entry: WorkspaceMemoryEntry;
}

export interface MemoryUpdatedEvent extends AgentEventBase {
  type: "memory.updated";
  entry: WorkspaceMemoryEntry;
}

export interface MemoryRetrievedEvent extends AgentEventBase {
  type: "memory.retrieved";
  query: MemoryQuery;
  count: number;
  topMatches: { id: string; type: WorkspaceMemoryType; score: number }[];
}

export interface MemoryInvalidatedEvent extends AgentEventBase {
  type: "memory.invalidated";
  memoryId: string;
  reason: string;
}

export interface GitBranchCreatedEvent extends AgentEventBase {
  type: "git.branch.created";
  branchName: string;
  previousBranch?: string;
}

export interface GitStageProposedEvent extends AgentEventBase {
  type: "git.stage.proposed";
  files: string[];
}

export interface GitStageCompletedEvent extends AgentEventBase {
  type: "git.stage.completed";
  stagedFiles: string[];
  matchesChangeSet: boolean;
}

export interface GitCommitProposedEvent extends AgentEventBase {
  type: "git.commit.proposed";
  message: string;
  files: string[];
}

export interface GitCommitCompletedEvent extends AgentEventBase {
  type: "git.commit.completed";
  commitHash: string;
  message: string;
  branch: string;
  fileCount: number;
}

export interface GitPushRequestedEvent extends AgentEventBase {
  type: "git.push.requested";
  remote: string;
  branch: string;
  commitHash: string;
}

export interface GitPushCompletedEvent extends AgentEventBase {
  type: "git.push.completed";
  remote: string;
  branch: string;
  commitHash: string;
}

export interface GitPushDeniedEvent extends AgentEventBase {
  type: "git.push.denied";
  remote: string;
  branch: string;
  reason?: string;
}

export interface SubagentStartedEvent extends AgentEventBase {
  type: "subagent.started";
  subagentId: string;
  subagentType: SubagentType;
  goal: string;
  /** For an implementation worker: the only files and folders it may change, when it was given any. */
  scope?: string[];
}

export interface SubagentCompletedEvent extends AgentEventBase {
  type: "subagent.completed";
  subagentId: string;
  subagentType: SubagentType;
  result: SubagentResult;
}

export interface SubagentFailedEvent extends AgentEventBase {
  type: "subagent.failed";
  subagentId: string;
  subagentType: SubagentType;
  error: string;
}

export interface SubagentCancelledEvent extends AgentEventBase {
  type: "subagent.cancelled";
  subagentId: string;
  subagentType: SubagentType;
}

export interface WebDocsRequestedEvent extends AgentEventBase {
  type: "webdocs.requested";
  url: string;
}

export interface WebDocsCompletedEvent extends AgentEventBase {
  type: "webdocs.completed";
  url: string;
  canonicalUrl: string;
  title: string;
  contentLength: number;
}

export interface WebDocsBlockedEvent extends AgentEventBase {
  type: "webdocs.blocked";
  url: string;
  reason: string;
}

// ============================================================================
// PROVIDER & API KEY CONFIGURATION (BYOK)
// ============================================================================

/**
 * What the last probe of a provider found. A credential being present is an input to this, never a
 * status: a provider with a key that has not been probed is UNCHECKED, not CONNECTED.
 */
export type ProviderStatus =
  | "NOT_CONFIGURED"
  | "UNCHECKED"
  | "CONNECTING"
  | "CONNECTED"
  | "INVALID_CREDENTIAL"
  | "CONNECTION_ERROR"
  | "TIMEOUT"
  | "DISABLED";

export interface ProviderModel {
  id: string;
  name: string;
  description?: string;
  contextTokens?: number;
}

export interface ProviderConfig {
  providerId: string;
  displayName: string;
  enabled: boolean;
  endpoint?: string;
  selectedModel?: string;
  hasCredential: boolean;
  isLocal?: boolean;
  status: ProviderStatus;
  /** The probe `status` was derived from, when there has been one. */
  lastCheck?: ProviderTestResult;
  models: ProviderModel[];
  environmentDetected?: boolean;
  description?: string;
}

export interface ProviderTestResult {
  provider: string;
  status: ProviderStatus;
  model?: string;
  latencyMs?: number;
  message?: string;
  /** ISO time the probe finished. Absent when nothing was probed. */
  checkedAt?: string;
}

