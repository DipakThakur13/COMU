import type { RepoMapSettings } from "./repo_map.js";
import type { CommandConfinement } from "@comu/tool-core";
import {
  AgentEvent,
  AgentLimits,
  TaskMode,
  TaskAutonomy,
  TaskPlan,
  VerificationResult,
  FailureDiagnosis,
  RepairAttempt,
  WorkspaceIntegrityResult,
  ReportedDiagnostic
} from "@comu/protocol";
import type { CheckpointEntry, TurnContext } from "@comu/session-store";

export type AgentState =
  | "IDLE"
  | "STARTING"
  | "CLASSIFYING"
  | "ANALYZING"
  | "PLANNING"
  | "THINKING"
  | "TOOL_CALLING"
  | "OBSERVING"
  | "VERIFYING"
  | "DIAGNOSING"
  | "REPAIRING"
  | "WAITING_FOR_USER"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED"
  | "LIMIT_REACHED";

export interface OrchestratorContext {
  taskId: string;
  workspaceRoot: string;
  workspaceId?: string;
  /** User-selected interaction mode. Omitted or AUTO means the kernel classifies the prompt. */
  mode?: TaskMode;
  /** Autonomy level. Omitted means ask: every write or command needs a human decision. */
  autonomy?: TaskAutonomy;
  systemPrompt: string;
  userPrompt: string;
  /**
   * The session this turn belongs to: the working state, the recent turns and the last change.
   * Absent for the first turn of a session, which is built exactly as a single task always was.
   * Read here, never written: the host records the turn in the session after the task ends, and
   * nothing from it goes into the memory engine.
   */
  session?: TurnContext;
  /**
   * Called before the turn's first change to each file, with the file as it was. The host records
   * it in the session before the write happens. Synchronous on purpose: the write waits for it.
   */
  checkpoint?: (entry: CheckpointEntry) => void;
  /**
   * The editor's diagnostics, when a host can supply them (the VS Code extension through the
   * runtime). Absent for a headless run, which then waits for nothing.
   */
  diagnostics?: DiagnosticsSource;
  /**
   * Build a repository map for the task's first prompt, and how. Absent: no map, as before.
   */
  repoMap?: RepoMapSettings;
  /**
   * How the task's commands are confined (resolved by the host from its settings and what the
   * machine offers). Absent: unconfined, as before.
   */
  sandbox?: CommandConfinement;
  /**
   * The tools the model is offered, by name, instead of COMU's default set (see loop_support.ts).
   * MCP servers' tools are offered either way.
   */
  offeredTools?: string[];
  /**
   * Whether the model reviews its own diff against the request once before the task is handed
   * over (decision 0025). On unless a host sets false.
   */
  review?: boolean;
  /**
   * Whether, at that review, a separate request writes tests from the request alone and COMU runs
   * them on a copy of the project (decision 0028). Off unless a host sets true: on the benchmark
   * its findings were more often wrong than right.
   */
  acceptanceTests?: boolean;
  limits: AgentLimits;
  onEvent: (event: AgentEvent) => void;
  abortSignal?: AbortSignal;
  /**
   * Reports whether a human can currently see this task (an event stream subscriber is attached).
   * When it returns false, approvals are denied immediately instead of blocking a headless run.
   */
  hasHumanObserver?: () => boolean;
  gitConfig?: {
    autoCommitVerifiedTasks?: boolean;
    autoBranchOnTask?: boolean;
    remote?: string;
    branch?: string;
  };
}

export interface AgentResult {
  status: "completed" | "failed" | "cancelled" | "limit_reached" | "waiting_for_user";
  finalText?: string;
  error?: string;
  steps: number;
  changeSet?: any;
  plan?: TaskPlan;
  verificationResult?: VerificationResult;
  diagnosis?: FailureDiagnosis;
  repairAttempts?: RepairAttempt[];
  workspaceIntegrity?: WorkspaceIntegrityResult;
  gitCommitResult?: any;
  gitPushResult?: any;
}

/** Where the problems an editor reports for a file come from. */
export interface DiagnosticsSource {
  /** What is known about the file now, before a change, if anything. */
  current(path: string): ReportedDiagnostic[] | undefined;
  /**
   * The diagnostics for the file as `contentHash` (what was just written), once the editor has
   * analysed it; undefined if it does not answer in time.
   */
  afterWrite(path: string, contentHash: string | undefined, signal?: AbortSignal): Promise<ReportedDiagnostic[] | undefined>;
}
