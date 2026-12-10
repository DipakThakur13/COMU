import { AgentState, OrchestratorContext, AgentResult } from "./interfaces.js";
import { TaskContract, permissionsFromContract, toolAllowedByContract, validateTaskContract } from "./interaction/task_contract.js";
import { AgentEvent, SubagentType, TaskAutonomy, newEventId } from "@comu/protocol";
import { ApprovalGate } from "./approval/approval_gate.js";
import { ModelProvider, ModelMessage, ToolDefinition, ModelRequestManager, RequestManagerConfig } from "@comu/model-core";
import { ModelUnavailableError, ProviderCancelledError } from "@comu/shared";
import { ToolExecutor, ToolRegistry, ToolContext, ToolCapability, neverAborted } from "@comu/tool-core";
import { DiffEngine, ChangeSet } from "@comu/diff-engine";
import { TaskPlanner } from "@comu/planning-engine";
import { VerificationEngine, WorkspaceIntegrityVerifier, VerificationRequirement } from "@comu/verification-engine";
import { Diagnostician } from "@comu/diagnostics-engine";
import { RepairEngine } from "@comu/repair-engine";
import { InteractionManager } from "./interaction_manager.js";
import { MemoryEngine } from "@comu/memory-engine";
import { SubagentManager } from "./subagent_manager.js";
import { WorkingSetManager, WorkingSet, compactMessages, conversationBudget, pruneSuperseded, pruneToWorkingSize, WORKING_CONVERSATION_TOKENS } from "@comu/context-engine";
import { buildTaskSystemPrompt, sessionHistory } from "./system_prompt.js";
import { loadProjectRules } from "./project_rules.js";
import { mapForTask, mapForWorker } from "./repo_map.js";
import { APPLY_WORKER_CHANGES, delegateToolDefinition, planApplication, workerResultForModel } from "./workers.js";
import type { SubagentResult } from "@comu/protocol";
import { formatToolResult, MAX_COMMAND_OUTPUT } from "./tool_output.js";
import {
  PLAN_WITHDRAWN_NOTE,
  PLAN_DONE_NOTE,
  PLAN_REPORT_NOTE,
  planFinished,
  addedCalls,
  declaredParameters,
  extraArgumentFinding,
  TRUNCATED_NOTE,
  MAX_TRUNCATED_IN_A_ROW,
  EMPTY_ANSWER_NOTE,
  fullOutputCommand,
  REPEAT_NOTE,
  STALL_NOTE_AT,
  STALL_WITHDRAWN_NOTE,
  STALL_WITHDRAW_AT,
  UPDATE_PLAN_TOOL,
  callKey,
  checksFailedMessage,
  finishCall,
  offeredToolNames,
  planFromModel,
  repeatCount,
  reviewMessage,
  interfaceFindings,
  speedFindings,
  renamedNames,
  renameLeftoverFinding,
  addedParameters,
  unpassedParameterFinding,
  testOutcome,
  regressionNote,
  stuckTestsNote,
  isTestPath,
  sharedError,
  sharedErrorNote,
  topLevelAssertionFile,
  topLevelAssertionNote,
  unrunEntryPoints,
  stubDefaultFindings,
  untestedChangesNote,
  UNTESTED_CHANGES_NOTE_AT,
  changedRequestedFunctions,
  untestedFunctionFinding,
  lenientParseFindings,
  lostEntryPointFindings,
  lostCallSuspected,
  lostCallNote,
  announcesAction,
  ANNOUNCED_NOTE,
  BUDGET_NOTE_AT,
  MIN_STEPS_FOR_BUDGET_NOTES,
  budgetNote,
  LAST_REQUEST_NOTE,
  TIME_NOTE_MS,
  LAST_REQUEST_MS,
  MIN_TIME_FOR_BUDGET_NOTES,
  timeNote,
  requestedTexts,
  untestedTextFindings,
  reportsBugs,
  addedTests,
  passesOnOldCodeFinding,
  type TestOutcome,
  TestRunHistory,
  lineFormats,
  formatMismatches,
  formatMismatchNote,
  formatsSeen,
  unseenFormatsFinding,
  samePlan,
  stallNote
} from "./loop_support.js";
import { compareDiagnostics, describeDiagnostics, orderForReading, MAX_LISTED_DIAGNOSTICS } from "./diagnostics_feedback.js";
import { existsSync, promises as fsp } from "node:fs";
import { resolve as resolvePath, relative as relativePath, isAbsolute, join as joinPath, dirname } from "node:path";
import { createScratchCopy, type ScratchCopy } from "./scratch_copy.js";
import { ACCEPTANCE_MAX_TOKENS, ACCEPTANCE_SYSTEM_PROMPT, acceptanceCommand, acceptanceFinding, acceptancePath, acceptancePrompt, commandNamesTest, writeAcceptanceFile } from "./acceptance.js";
import {
  TaskPlan,
  VerificationResult,
  FailureDiagnosis,
  WorkspaceIntegrityResult
} from "@comu/protocol";

const MAX_TOOL_TARGET_CHARS = 160;
/** Most times each note about test runs is given in one task (regressionNote, stuckTestsNote). */
const MAX_TEST_NOTES = 6;

/** What verification means for one task: the contract's requirement, and the checks before any change. */
interface TaskVerificationContext {
  requirement: VerificationRequirement;
  baseline?: VerificationResult;
}

/**
 * What the agent last said, without its reasoning markup. Carried on a failed result too: a failed
 * turn is still part of the conversation, and the next message is often "why did that fail",
 * asked of this report.
 */
function spokenText(text: string | undefined): string | undefined {
  const clean = text?.replace(/<(think|thought)>[\s\S]*?<\/\1>/gi, "").trim();
  return clean || undefined;
}

/**
 * Why a verification result stops a task, as a typed code and a sentence.
 *
 * A required check that could not run is reported as exactly that. It used to reach the task
 * outcome as a failed check, so "could not run" read as "failed". Both places a task can be stopped
 * by verification (a VALIDATE step and the completion gate) say it the same way.
 */
function describeVerificationStop(result: VerificationResult): { code: string; message: string } {
  if (result.status === "UNAVAILABLE") {
    const names = result.checks.filter(c => c.required && c.status === "UNAVAILABLE").map(c => c.name);
    return {
      code: "VERIFICATION_UNAVAILABLE",
      message: `Verification could not run: ${names.join(", ") || "a required check"} could not be run for this project, so the change is unchecked.`
    };
  }
  return {
    code: "VERIFICATION_FAILED",
    message: `Required verification checks did not pass (status: ${result.status}): ${result.summary}`
  };
}

/**
 * The one bounded string that says what a tool call is about.
 *
 * Tool events used to carry the tool's name and nothing else, so an interface could only report
 * that a tool ran, never what it ran on. This publishes the single argument a person would name if
 * asked what the agent just did — the path, the query, the command line — and nothing else:
 * carrying the whole argument object would put file content into the event stream.
 */
export function describeToolTarget(tool: string, args: any): string | undefined {
  if (!args || typeof args !== "object") return undefined;

  let raw: unknown;
  if (tool === "execute_command") {
    raw = typeof args.command === "string" && args.command.trim() ? args.command : [args.executable, ...(Array.isArray(args.args) ? args.args : [])].filter(Boolean).join(" ");
  } else if (tool === "delegate_subtask") {
    raw = args.goal ?? args.type;
  } else if (tool === "search_text") {
    // The query is what was searched for; a path or include only narrows where.
    raw = args.query;
  } else if (tool === "find_files") {
    raw = args.path ? `${args.pattern} in ${args.path}` : args.pattern;
  } else {
    raw = args.path ?? args.query ?? args.pattern ?? args.directory ?? args.url;
    // Any other tool, an MCP server's say: its first short string argument is what it is about.
    if (raw === undefined) raw = Object.values(args).find(v => typeof v === "string" && v.trim().length > 0 && v.length <= MAX_TOOL_TARGET_CHARS);
  }

  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const value = raw.trim();
  return value.length > MAX_TOOL_TARGET_CHARS ? `${value.slice(0, MAX_TOOL_TARGET_CHARS)}...` : value;
}

export function formatStepSummary(text?: string, maxLen = 140): string | undefined {
  if (!text) return undefined;
  // Strip any inline <think>...</think> or <thought>...</thought>
  let cleaned = text.replace(/<(think|thought)>[\s\S]*?<\/\1>/gi, "").trim();
  // Collapse whitespace/newlines to single spaces
  cleaned = cleaned.replace(/\s+/g, " ");
  if (cleaned.length <= maxLen) {
    return cleaned;
  }
  // Truncate cleanly at word boundary
  const truncated = cleaned.slice(0, maxLen);
  const lastSpace = truncated.lastIndexOf(" ");
  if (lastSpace > maxLen * 0.7) {
    return `${truncated.slice(0, lastSpace)}...`;
  }
  return `${truncated}...`;
}

export class AgentOrchestrator {
  private state: AgentState = "IDLE";
  private planner: TaskPlanner;
  private verificationEngine: VerificationEngine;
  private repairEngine: RepairEngine;
  private interactionManager?: InteractionManager;
  private memoryEngine?: MemoryEngine;
  private subagentManager: SubagentManager;
  private requestManager?: ModelRequestManager;
  private workingSetManager: WorkingSetManager;

  constructor(
    private model: ModelProvider,
    private registry: ToolRegistry,
    private executor: ToolExecutor,
    private diffEngine: DiffEngine,
    options?: {
      planner?: TaskPlanner;
      verificationEngine?: VerificationEngine;
      repairEngine?: RepairEngine;
      interactionManager?: InteractionManager;
      memoryEngine?: MemoryEngine;
      subagentManager?: SubagentManager;
      requestManagerConfig?: RequestManagerConfig;
      workingSetManager?: WorkingSetManager;
    }
  ) {
    this.planner = options?.planner || new TaskPlanner();
    this.verificationEngine = options?.verificationEngine || new VerificationEngine();
    this.repairEngine = options?.repairEngine || new RepairEngine();
    this.interactionManager = options?.interactionManager;
    this.memoryEngine = options?.memoryEngine;
    this.subagentManager = options?.subagentManager || new SubagentManager();
    this.workingSetManager = options?.workingSetManager || new WorkingSetManager();
    // requestManager is lazily initialized per-task in runWithContract
  }

  /** A registered tool's origin, when it is not one of COMU's own. */
  private originOf(name: string): { kind: "mcp"; server: string; tool: string } | undefined {
    try {
      return this.registry.get(name).origin;
    } catch {
      return undefined;
    }
  }

  public getWorkingSet(): WorkingSet {
    return this.workingSetManager.get();
  }

  /** The provider this orchestrator was constructed with. Used by the kernel for tool-free CHAT turns. */
  public getModel(): ModelProvider {
    return this.model;
  }

  /** The interaction manager, when the host wired one. The kernel uses it to ask for clarification. */
  public getInteractionManager(): InteractionManager | undefined {
    return this.interactionManager;
  }

  public getWorkingSetManager(): WorkingSetManager {
    return this.workingSetManager;
  }

  public getState(): AgentState {
    return this.state;
  }

  public transition(ctx: OrchestratorContext, newState: AgentState, message?: string, contract?: any) {
    const from = this.state;
    const to = newState;

    // Transition map
    const validTransitions: Record<AgentState, AgentState[]> = {
      IDLE: ["STARTING"],
      STARTING: ["CLASSIFYING", "ANALYZING", "CANCELLED", "FAILED"],
      CLASSIFYING: ["ANALYZING", "PLANNING", "THINKING", "WAITING_FOR_USER", "COMPLETED", "CANCELLED", "FAILED"],
      ANALYZING: ["PLANNING", "CANCELLED", "FAILED", "LIMIT_REACHED"],
      PLANNING: ["THINKING", "COMPLETED", "CANCELLED", "FAILED", "LIMIT_REACHED"],
      THINKING: ["TOOL_CALLING", "OBSERVING", "VERIFYING", "THINKING", "WAITING_FOR_USER", "COMPLETED", "CANCELLED", "FAILED", "LIMIT_REACHED"],
      TOOL_CALLING: ["WAITING_FOR_USER", "OBSERVING", "CANCELLED", "FAILED", "LIMIT_REACHED"],
      OBSERVING: ["VERIFYING", "THINKING", "COMPLETED", "CANCELLED", "FAILED", "LIMIT_REACHED"],
      VERIFYING: ["DIAGNOSING", "THINKING", "VERIFYING", "COMPLETED", "CANCELLED", "FAILED", "LIMIT_REACHED"],
      DIAGNOSING: ["REPAIRING", "FAILED", "CANCELLED", "LIMIT_REACHED"],
      REPAIRING: ["VERIFYING", "THINKING", "FAILED", "CANCELLED", "LIMIT_REACHED"],
      WAITING_FOR_USER: ["CLASSIFYING", "ANALYZING", "THINKING", "TOOL_CALLING", "OBSERVING", "CANCELLED", "FAILED", "LIMIT_REACHED"],
      COMPLETED: [],
      FAILED: [],
      CANCELLED: [],
      LIMIT_REACHED: []
    };

    if (!validTransitions[from]?.includes(to)) {
      throw new Error(`Invalid state transition from ${from} to ${to}`);
    }

    if (contract) {
      if (to === "TOOL_CALLING" && (contract.mode === "CHAT" || contract.mode === "PLAN")) {
        throw new Error(`Invalid state transition: ${contract.mode} mode cannot enter TOOL_CALLING`);
      }
      if (to === "REPAIRING" && contract.mode !== "AGENT") {
        throw new Error(`Invalid state transition: ${contract.mode} mode cannot enter REPAIRING`);
      }
    }

    this.state = to;
    ctx.onEvent({
      type: "agent.status",
      eventId: `evt-${Date.now()}-${Math.random().toString(36).substring(2)}`,
      taskId: ctx.taskId,
      timestamp: new Date().toISOString(),
      status: message || to,
      // Published alongside the message so a consumer never has to infer the state from wording.
      state: to
    });
  }

  public async run(ctx: OrchestratorContext): Promise<AgentResult> {
    const { AgentKernel } = await import("./agent_kernel.js");
    const kernel = new AgentKernel(this);
    return kernel.handle({
      taskId: ctx.taskId,
      runId: ctx.taskId,
      mode: ctx.mode,
      autonomy: ctx.autonomy,
      systemPrompt: ctx.systemPrompt,
      userPrompt: ctx.userPrompt,
      session: ctx.session,
      checkpoint: ctx.checkpoint,
      diagnostics: ctx.diagnostics,
      repoMap: ctx.repoMap,
      sandbox: ctx.sandbox,
      offeredTools: ctx.offeredTools,
      review: ctx.review,
      acceptanceTests: ctx.acceptanceTests,
      workspaceRoot: ctx.workspaceRoot,
      workspaceId: ctx.workspaceId,
      limits: ctx.limits,
      abortSignal: ctx.abortSignal,
      onEvent: ctx.onEvent,
      gitConfig: ctx.gitConfig,
      hasHumanObserver: ctx.hasHumanObserver
    });
  }

  public async runWithContract(ctx: OrchestratorContext, contract: TaskContract): Promise<AgentResult> {
    const startTime = Date.now();
    let steps = 0;
    let toolCallsCount = 0;

    ctx.onEvent({
      type: "task.started",
      eventId: newEventId(),
      taskId: ctx.taskId,
      timestamp: new Date().toISOString()
    });

    this.transition(ctx, "STARTING", "Initializing task", contract);

    // How this task's commands are confined, recorded once: which sandbox, whether it has the
    // network, or why there is none.
    if (ctx.sandbox) {
      const s = ctx.sandbox;
      ctx.onEvent({
        type: "task.sandbox",
        eventId: newEventId("sandbox"),
        taskId: ctx.taskId,
        timestamp: new Date().toISOString(),
        sandbox: s.kind,
        ...("reason" in s ? { reason: s.reason } : { network: s.network, hidden: s.hidden.length })
      } as AgentEvent);
    }

    const changeSet: ChangeSet = this.diffEngine.createChangeSet(ctx.taskId);

    // Model-originated tool calls run with exactly the capabilities the contract grants.
    const toolCtx: ToolContext = {
      taskId: ctx.taskId,
      workspace: { rootPath: ctx.workspaceRoot },
      limits: { maxResults: 100, maxBytes: 1000000 },
      permissions: permissionsFromContract(contract),
      // One cancellation mechanism, always present: an orchestrator context without a signal gets
      // one that never aborts rather than a tool silently losing the ability to stop.
      abortSignal: ctx.abortSignal ?? neverAborted(),
      // Every command the task runs, the model's and the checks', in the task's sandbox. The
      // verification context below inherits it, and so do workers.
      ...(ctx.sandbox ? { sandbox: ctx.sandbox } : {})
    };

    // Verification, workspace-integrity checks and git governance are runtime-authoritative:
    // the runtime decides to run them, not the model, so they are not bound by the model's contract.
    // They still never write files and never reach the network.
    const runtimeToolCtx: ToolContext = {
      ...toolCtx,
      permissions: { capabilities: { read: "ALLOW", write: "DENY", execute: "ALLOW", network: "DENY" } }
    };

    // Human approval gate. Time spent waiting for a human is excluded from the execution budget.
    const autonomy: TaskAutonomy = ctx.autonomy || "ask";
    let waitingMs = 0;
    const elapsedMs = () => Date.now() - startTime - waitingMs;
    const approvalGate = new ApprovalGate({
      taskId: ctx.taskId,
      autonomy,
      workspaceRoot: ctx.workspaceRoot,
      interactionManager: this.interactionManager,
      onEvent: ctx.onEvent,
      abortSignal: ctx.abortSignal,
      hasHumanObserver: ctx.hasHumanObserver,
      observerGraceMs: ctx.limits.approvalObserverGraceMs,
      timeoutMs: ctx.limits.approvalTimeoutMs ?? 10 * 60 * 1000,
      createUnifiedDiff: (path, original, proposed) => this.diffEngine.createUnifiedDiff(path, original, proposed),
      ...(ctx.sandbox ? { sandbox: ctx.sandbox.kind } : {})
    });

    // CHAT and PLAN never enter TOOL_CALLING (state-machine invariant): offer no tools at all.
    const toolsEnabled = contract.mode !== "CHAT" && contract.mode !== "PLAN";
    const validateContract = (toolName: string, capabilities: ToolCapability[]) =>
      validateTaskContract(contract, toolName, capabilities);

    if (ctx.abortSignal?.aborted) {
      this.transition(ctx, "CANCELLED", "Task was cancelled");
      ctx.onEvent({
        type: "task.cancelled",
        eventId: newEventId(),
        taskId: ctx.taskId,
        timestamp: new Date().toISOString()
      });
      return { status: "cancelled", steps: 0, changeSet };
    }

    // ==========================================
    // Phase 1: Task Analysis, Memory & Planning
    // ==========================================
    this.transition(ctx, "ANALYZING", "Analyzing task and workspace requirements");

    let memoryContext = "";
    if (this.memoryEngine) {
      try {
        const memRes = await this.memoryEngine.query({
          workspaceId: ctx.workspaceId || ctx.workspaceRoot,
          text: ctx.userPrompt,
          limit: 5
        });

        if (memRes.entries.length > 0) {
          ctx.onEvent({
            type: "memory.retrieved",
            eventId: newEventId(),
            taskId: ctx.taskId,
            timestamp: new Date().toISOString(),
            query: { workspaceId: ctx.workspaceId || ctx.workspaceRoot, text: ctx.userPrompt },
            count: memRes.entries.length,
            topMatches: memRes.entries.map((e: any, idx: number) => ({
              id: e.id,
              type: e.type,
              score: memRes.explanations[idx]?.matchScore || 1.0
            }))
          });

          memoryContext = memRes.entries
            .map((e: any) => `[VERIFIED PROJECT ${e.type} (${e.trustLevel})]: ${e.content}`)
            .join("\n");
        }
      } catch {
        // Memory query failure does not block execution
      }
    }

    /*
     * The plan is the model's own, written with update_plan as it works, the way Codex, OpenCode and
     * Claude Code keep one. COMU used to choose a template (investigate, implement, validate) before
     * reading anything and drive the loop by it: each time the model stopped, the next step began
     * with nothing new said, and a feature request worded like a bug report got a repair plan.
     */
    let modelPlan: TaskPlan | undefined;
    const currentPlan = (): TaskPlan | undefined => (modelPlan ? JSON.parse(JSON.stringify(modelPlan)) : undefined);
    /** Takes the model's plan as the to-do list and tells the host. */
    const adoptPlan = (next: TaskPlan) => {
      const first = !modelPlan;
      modelPlan = next;
      ctx.onEvent(
        first
          ? { type: "plan.created", eventId: newEventId(), taskId: ctx.taskId, timestamp: new Date().toISOString(), planId: next.planId, planVersion: next.version, plan: next }
          : { type: "plan.updated", eventId: newEventId(), taskId: ctx.taskId, timestamp: new Date().toISOString(), planId: next.planId, planVersion: next.version, plan: next, mutationReason: "The plan was updated" }
      );
    };
    this.transition(ctx, "PLANNING", "Reading the task");

    const initialPrompt = memoryContext
      ? `${ctx.userPrompt}\n\n[SUPPLEMENTARY PROJECT KNOWLEDGE - Active workspace files remain authoritative]:\n${memoryContext}`
      : ctx.userPrompt;

    // Earlier turns go in as the messages they were, so a correction in this turn lands against what
    // the model actually said last time rather than against a description of it.
    const messages: ModelMessage[] = [...sessionHistory(ctx.session), { role: "user", content: initialPrompt }];
    // Where the current request sits. Compaction never shortens it, and may move it forward by
    // dropping earlier session turns in front of it.
    let requestIndex = messages.length - 1;

    /*
     * The tools the model is offered: a small, distinct set, as the agents that code well offer.
     * Every definition is sent on every request, and a small model chooses worse among many
     * overlapping tools (list_directory, get_workspace_tree and find_files; write_file and
     * create_file; four run_* checks the shell already runs). The rest stay registered: the
     * runtime's verification still runs the checks, and a host may still offer them (offeredTools).
     */
    const offered = offeredToolNames(ctx.userPrompt, ctx.offeredTools);
    // Defence in depth: a read-only task is never even offered a mutating tool. Enforcement below
    // catches the model naming one anyway.
    const tools: ToolDefinition[] = toolsEnabled
      ? this.registry
          .getAll()
          .filter(t => toolAllowedByContract(contract, t))
          .filter(t => offered.has(t.name) || t.name.startsWith("mcp__"))
          .map(t => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema
          }))
      : [];
    if (toolsEnabled) tools.push(UPDATE_PLAN_TOOL);

    // Workers, when the request asks for them: research always, verification where commands may run,
    // and implementation (in a private copy, applied by the lead agent) where files may change.
    if (toolsEnabled && contract.allowedCapabilities.includes("read") && offered.has("delegate_subtask")) {
      const workerTypes: SubagentType[] = ["RESEARCH"];
      if (contract.allowedCapabilities.includes("execute")) workerTypes.push("VERIFICATION");
      if (contract.allowedCapabilities.includes("write")) workerTypes.push("IMPLEMENTATION");
      tools.push(delegateToolDefinition(workerTypes));
      if (workerTypes.includes("IMPLEMENTATION")) tools.push(APPLY_WORKER_CHANGES);
    }

    let lastVerification: VerificationResult | undefined;
    /** How many tool calls had been made when lastVerification was taken. */
    let verifiedAtToolCall: number | undefined;
    /*
     * The last verification, while it still describes the workspace: no tool has run since it was
     * taken. Any tool may have changed what it saw, so after one the answer is that there is no
     * current verification.
     */
    const currentVerification = () =>
      lastVerification && verifiedAtToolCall === toolCallsCount ? lastVerification : undefined;
    let lastDiagnosis: FailureDiagnosis | undefined;
    let lastAssistantText: string | undefined;
    /** Rounds of "the checks failed, fix it" given back to the model. */
    let checkRounds = 0;
    let reviewed = false;
    // Whether the one review (below, when the model stops) is still to come.
    const reviewDue = () =>
      ctx.review !== false &&
      !reviewed &&
      // No review on the last request the budget allows, or near the end of its time: it would need more.
      steps < ctx.limits.maxSteps &&
      (ctx.limits.maxExecutionTimeMs < MIN_TIME_FOR_BUDGET_NOTES || ctx.limits.maxExecutionTimeMs - elapsedMs() > TIME_NOTE_MS) &&
      toolsEnabled &&
      contract.expectedMutation &&
      changeSet.changes.size > 0 &&
      currentVerification()?.status !== "FAILED";
    // Answers that were nothing but a finished plan, and whether the next request goes without tools.
    let finishedPlanAnswers = 0;
    let reportNext = false;
    // Findings already said in a write's result, and how often: each at most twice before the review.
    const noticedAtWrite = new Map<string, number>();
    // Changes to each code file since the last test run (see untestedChangesNote), and how often it was said.
    const changesSinceTests = new Map<string, number>();
    let oneOffSinceTests = 0;
    let untestedNotes = 0;
    // Each test command's runs in this task, and how often each note about them has been given.
    const testRuns = new TestRunHistory();
    let regressionNotes = 0;
    let stuckNotes = 0;
    let sharedErrorNotes = 0;
    let topLevelNotes = 0;
    // The output line formats the request gives, and how often each misfit line has been named.
    const formats = lineFormats(ctx.userPrompt);
    // The formats some command's output has fitted: one never printed is named in the review.
    const formatsPrinted = new Set<string>();
    const formatNoted = new Map<string, number>();
    // Each command run, with the changed files as they were then: a program never run since its last change is named in the review.
    const commandsRun: Array<{ command: string; contents: Map<string, string | undefined> }> = [];
    const workspacePath = (path: string) => (isAbsolute(path) ? relativePath(ctx.workspaceRoot, path).split("\\").join("/") : path);
    // The last command that ran tests, with what each changed file held when it ran.
    let lastTestRun: { command: string; outcome: TestOutcome; contents: Map<string, string | undefined> } | undefined;
    // Calls since the last change to a file (see STALL_NOTE_AT), and the change they are counted from.
    let idleCalls = 0;
    let changeMark = "";
    let stallNoted = false;
    let stallWithdrawn = false;
    const changeSignature = () =>
      Array.from(changeSet.changes.values())
        .map(c => `${c.path}@${c.newHash ?? c.newContent.length}`)
        .join("|");
    /** The last few tool calls, to notice the model repeating one that is not working. */
    const recentCalls: string[] = [];
    /** Model answers in a row that only updated the plan. */
    let planOnlyStreak = 0;
    let truncatedInARow = 0;
    // The end of the budget (budgetNote, timeNote): said once each; the last request given once.
    let timeNoted = false;
    let lastRequestGiven = false;
    // Answers that announced a step without taking it (see announcesAction).
    let announcedNotes = 0;

    // Where things are in the repository, ranked for this request, when the host asks for a map. A
    // task that only talks is not given one.
    const repoMap = toolsEnabled ? await mapForTask(ctx, this.model.getCapabilities?.().maxContextTokens) : undefined;

    // What the model is told about where it is and what it may do, built from what this task can
    // actually do. Anything the host adds follows it.
    const systemPrompt = [
      buildTaskSystemPrompt({
        workspaceRoot: ctx.workspaceRoot,
        autonomy,
        tools: tools.map(t => t.name),
        expectedMutation: contract.expectedMutation,
        session: ctx.session,
        projectRules: loadProjectRules(ctx.workspaceRoot),
        repoMap,
        sandbox: ctx.sandbox
      }),
      ctx.systemPrompt?.trim()
    ]
      .filter(Boolean)
      .join("\n\n");

    /*
     * What verification means for this task comes from the contract, not the prompt (decision
     * 0017). A task expected to change code also records its required checks once, before anything
     * is changed: a check that passed then and passes after is not evidence of the change.
     */
    const verification: TaskVerificationContext = {
      requirement: { expectedMutation: contract.expectedMutation, verificationRequired: contract.verificationRequired }
    };
    if (contract.expectedMutation && contract.verificationRequired && !ctx.abortSignal?.aborted) {
      verification.baseline = await this.verificationEngine.runVerification({
        taskId: ctx.taskId,
        workspaceRoot: ctx.workspaceRoot,
        changedFiles: [],
        requirement: verification.requirement,
        toolExecutor: this.executor,
        toolContext: runtimeToolCtx,
        abortSignal: ctx.abortSignal
      });
    }

    // ==========================================
    // Phase 2: the loop. The model works with its tools until it stops calling them.
    // ==========================================
    while (true) {
      if (ctx.abortSignal?.aborted) {
        this.transition(ctx, "CANCELLED", "Task was cancelled");
        ctx.onEvent({
          type: "task.cancelled",
          eventId: newEventId(),
          taskId: ctx.taskId,
          timestamp: new Date().toISOString()
        });
        return { status: "cancelled", steps, changeSet, plan: currentPlan() };
      }

      if (steps >= ctx.limits.maxSteps) {
        this.transition(ctx, "LIMIT_REACHED", `Max steps (${ctx.limits.maxSteps}) reached`);
        ctx.onEvent({
          type: "agent.limit_reached",
          limit: "maxSteps",
          eventId: newEventId(),
          taskId: ctx.taskId,
          timestamp: new Date().toISOString()
        });
        return { status: "limit_reached", steps, changeSet, plan: currentPlan() };
      }

      if (elapsedMs() > ctx.limits.maxExecutionTimeMs) {
        this.transition(ctx, "LIMIT_REACHED", "Max execution time reached");
        ctx.onEvent({
          type: "agent.limit_reached",
          limit: "maxExecutionTimeMs",
          eventId: newEventId(),
          taskId: ctx.taskId,
          timestamp: new Date().toISOString()
        });
        return { status: "limit_reached", steps, changeSet, plan: currentPlan() };
      }

      // Step execution via Model (through ModelRequestManager reliability boundary)
      this.transition(ctx, "THINKING", "Thinking...");
      steps++;

      /*
       * The end of the budget, said before it comes. Cut off at the step limit, a task ends as failed
       * with no report, however close it was: the blind js-template passed 7 of 8 hidden tests and
       * spent its last 18 calls deleting files it had already deleted and running the tests again.
       * With BUDGET_NOTE_AT requests left the model is told to finish; the last request goes without
       * tools, so it writes its report.
       */
      if (toolsEnabled && ctx.limits.maxSteps >= MIN_STEPS_FOR_BUDGET_NOTES && changeSet.changes.size > 0) {
        const after = ctx.limits.maxSteps - steps;
        if (after === BUDGET_NOTE_AT) messages.push({ role: "user", content: budgetNote(after) });
        if (after === 0 && !lastRequestGiven) {
          lastRequestGiven = true;
          reportNext = true;
          messages.push({ role: "user", content: LAST_REQUEST_NOTE });
        }
      }
      // And for time: the blind py-args and py-cron ran out of it mid-edit, py-cron's module broken.
      if (toolsEnabled && ctx.limits.maxExecutionTimeMs >= MIN_TIME_FOR_BUDGET_NOTES && changeSet.changes.size > 0) {
        const left = ctx.limits.maxExecutionTimeMs - elapsedMs();
        if (left <= TIME_NOTE_MS && !timeNoted) {
          timeNoted = true;
          messages.push({ role: "user", content: timeNote(left) });
        }
        if (left <= LAST_REQUEST_MS && !lastRequestGiven) {
          lastRequestGiven = true;
          reportNext = true;
          messages.push({ role: "user", content: LAST_REQUEST_NOTE });
        }
      }

      // Initialize requestManager lazily per-task to bind onEvent
      if (!this.requestManager) {
        this.requestManager = new ModelRequestManager(this.model, ctx.onEvent, {
          modelRequestTimeoutMs: ctx.limits.modelRequestTimeoutMs
        });
      }

      /*
       * The conversation is resent whole with every request, so a result a later call repeated (the
       * same command run again, a file read again in full) is replaced by a note before asking.
       * Nothing is lost, and a provider that limits tokens per minute answers sooner.
       */
      const superseded = pruneSuperseded(messages);
      if (superseded.pruned > 0) messages.splice(0, messages.length, ...superseded.messages);

      /*
       * Then keep it to a working size whatever the window: past it, old tool output (not the newest
       * stretch of it) becomes a note naming the call. A 128k window let requests grow to 68k
       * tokens of results the model had moved past; see pruneToWorkingSize.
       */
      if (ctx.limits.workingContextTokens !== 0) {
        const working = pruneToWorkingSize(messages, { protectIndex: requestIndex, workingTokens: ctx.limits.workingContextTokens });
        if (working.compacted) {
          messages.splice(0, messages.length, ...working.messages);
          ctx.onEvent({
            type: "context.compacted",
            eventId: newEventId("ctx"),
            taskId: ctx.taskId,
            timestamp: new Date().toISOString(),
            tokensBefore: working.tokensBefore,
            tokensAfter: working.tokensAfter,
            budgetTokens: ctx.limits.workingContextTokens ?? WORKING_CONVERSATION_TOKENS,
            elided: working.elided,
            reason: "working"
          });
        }
      }

      /*
       * Fit the conversation to the model's window before asking. Without this a long task grew
       * until the provider refused it, and a local model with a 32k window lost its prompt within
       * a few files. Deterministic and oldest-first; see @comu/context-engine compaction.
       */
      const contextWindow = this.model.getCapabilities?.().maxContextTokens;
      if (contextWindow && contextWindow > 0) {
        const compaction = compactMessages(messages, {
          budgetTokens: conversationBudget(contextWindow, systemPrompt, tools),
          protectIndex: requestIndex
        });
        if (compaction.compacted) {
          messages.splice(0, messages.length, ...compaction.messages);
          requestIndex -= compaction.dropped;
          ctx.onEvent({
            type: "context.compacted",
            eventId: newEventId("ctx"),
            taskId: ctx.taskId,
            timestamp: new Date().toISOString(),
            tokensBefore: compaction.tokensBefore,
            tokensAfter: compaction.tokensAfter,
            budgetTokens: conversationBudget(contextWindow, systemPrompt, tools),
            elided: compaction.elided
          });
        }
      }

      let response;
      try {
        response = await this.requestManager.execute(
          ctx.taskId,
          ctx.taskId, // runId
          {
            prompt: ctx.userPrompt,
            systemPrompt,
            messages,
            tools: stallWithdrawn || reportNext ? [] : tools
          },
          ctx.abortSignal
        );
      } catch (err: any) {
        // Provider cancellation -> task cancellation, not failure
        if (err instanceof ProviderCancelledError || ctx.abortSignal?.aborted) {
          this.transition(ctx, "CANCELLED", "Task was cancelled");
          ctx.onEvent({
            type: "task.cancelled",
            eventId: newEventId(),
            taskId: ctx.taskId,
            timestamp: new Date().toISOString()
          });
          return { status: "cancelled", steps, changeSet, plan: currentPlan() };
        }
        // Provider failure -> clean task failure (never DIAGNOSING/REPAIRING)
        this.transition(ctx, "FAILED", `Provider Error: ${err.message}`);
        ctx.onEvent({
          type: "task.failed",
          error: err.message,
          // A retired model is the person's to replace; the host refreshes the models it offers.
          payload:
            err instanceof ModelUnavailableError
              ? { code: "MODEL_UNAVAILABLE", message: err.message, providerId: err.providerId, modelId: err.modelId }
              : { code: "PROVIDER_ERROR", message: err.message },
          eventId: newEventId(),
          taskId: ctx.taskId,
          timestamp: new Date().toISOString()
        });
        return { status: "failed", error: err.message, finalText: spokenText(lastAssistantText), steps, changeSet, plan: currentPlan() };
      }

      // "finish", "attempt_completion", "submit": the model saying it is done the way another harness
      // taught it to. Taken as done, with what it said in the call as its final message.
      // Tools withdrawn for going round in circles, or for the report: a call made anyway is not run.
      if ((stallWithdrawn || reportNext) && response.toolCalls?.length) response = { ...response, toolCalls: [] };
      reportNext = false;
      const finishing = finishCall(response.toolCalls, name => this.registry.has(name));
      if (finishing) response = { ...response, text: response.text?.trim() ? response.text : finishing, toolCalls: [] };

      /*
       * An answer that is nothing but a plan with every step done is the model saying it has
       * finished (rounds 10 to 13: up to twenty such answers in a task, one request each, before it
       * wrote its report). While the review is still to come it is taken as the model stopping, as
       * the review asks for the final report. After that, the second such answer gets one request
       * without tools, for the report.
       */
      if (toolsEnabled && response.toolCalls?.length && response.toolCalls.every(tc => tc.name === UPDATE_PLAN_TOOL.name)) {
        const finished = planFinished(response.toolCalls.map(tc => planFromModel(ctx.taskId, ctx.userPrompt, tc.arguments, modelPlan)), modelPlan);
        if (finished && reviewDue()) {
          if (finished !== modelPlan && !(modelPlan && samePlan(modelPlan, finished))) adoptPlan(finished);
          response = { ...response, toolCalls: [] };
        } else if (finished && ++finishedPlanAnswers >= 2) {
          reportNext = true;
        }
      }

      if (response.text && response.text !== "Default completion") {
        lastAssistantText = response.text;
      } else if (!lastAssistantText && response.text) {
        lastAssistantText = response.text;
      }

      messages.push({
        role: "assistant",
        content: response.text,
        toolCalls: response.toolCalls
      });

      // Cut off at the output limit while still thinking, before any call or any word to the person:
      // the provider stopped it, not the model. (A long final report that is cut off still ends.)
      // An empty answer the provider did not mark is treated the same: saying nothing is not "done".
      if (!response.toolCalls?.length && !response.text?.trim() && toolsEnabled && truncatedInARow < MAX_TRUNCATED_IN_A_ROW && !lastRequestGiven) {
        truncatedInARow++;
        messages.push({
          role: "user",
          content: response.truncated ? TRUNCATED_NOTE : lostCallSuspected(response) ? lostCallNote(response.usage!.completionTokens) : EMPTY_ANSWER_NOTE
        });
        continue;
      }
      /*
       * Still nothing after being asked again MAX_TRUNCATED_IN_A_ROW times, and nothing changed: the
       * task did not happen, whatever the loop below would make of an empty answer. It used to end
       * as completed with an empty report (sealed2's js-glob: four answers cut off while reasoning,
       * no file touched). With changes made, the checks and the gate decide as for any ending.
       */
      if (!response.toolCalls?.length && !response.text?.trim() && toolsEnabled && truncatedInARow >= MAX_TRUNCATED_IN_A_ROW && changeSet.changes.size === 0) {
        const message = `The model gave no answer that could be used: ${truncatedInARow + 1} answers in a row came back empty or cut off at the output limit while it was still reasoning, and nothing was changed.`;
        this.transition(ctx, "FAILED", message);
        ctx.onEvent({
          type: "task.failed",
          error: message,
          payload: { code: "NO_ANSWER", message },
          eventId: newEventId(),
          taskId: ctx.taskId,
          timestamp: new Date().toISOString()
        });
        return { status: "failed", error: message, steps, changeSet, plan: currentPlan() };
      }
      truncatedInARow = 0;

      // An answer that only announces its next step is not a report: ask for the step, twice at most.
      if (!response.toolCalls?.length && toolsEnabled && announcedNotes < 2 && !lastRequestGiven && announcesAction(response.text)) {
        announcedNotes++;
        messages.push({ role: "user", content: ANNOUNCED_NOTE });
        continue;
      }

      /*
       * The model stopped calling tools: it says it is done. A task that changed files is checked
       * with the project's own checks before it is believed. When they fail, the failure goes back
       * to the model to fix, as a person would hand it back, a bounded number of times; it is not
       * the end of the task. Only then does the completion gate judge it.
       */
      if (!response.toolCalls || response.toolCalls.length === 0) {
        // Also when nothing changed: the gate would run the same checks and fail the task on them,
        // and a model that stopped early should hear that before the task ends, not after.
        const mustCheck = toolsEnabled && contract.expectedMutation && contract.verificationRequired;
        if (mustCheck && !currentVerification()) {
          this.transition(ctx, "VERIFYING", "Running the project's checks");
          ctx.onEvent({
            type: "verification.started",
            eventId: newEventId(),
            taskId: ctx.taskId,
            timestamp: new Date().toISOString(),
            verificationId: `vrun-${Date.now()}`
          });
          lastVerification = await this.verificationEngine.runVerification({
            taskId: ctx.taskId,
            workspaceRoot: ctx.workspaceRoot,
            changedFiles: Array.from(changeSet.changes.keys()),
            changeSet,
            requirement: verification.requirement,
            baseline: verification.baseline,
            toolExecutor: this.executor,
            toolContext: runtimeToolCtx,
            abortSignal: ctx.abortSignal
          });
          verifiedAtToolCall = toolCallsCount;
          ctx.onEvent({
            type: "verification.completed",
            eventId: newEventId(),
            taskId: ctx.taskId,
            timestamp: new Date().toISOString(),
            verificationId: lastVerification.verificationId,
            result: lastVerification
          });

          const failed = lastVerification.checks.find(c => c.status === "FAILED");
          const rounds = ctx.limits.maxRepairAttempts ?? 3;
          // Once the budget's last request is spent there is nothing left to repair with: the report
          // stands, and the gate gives the task the checks' result. Handed back, the blind py-cron
          // went on calling tools after its report until the time limit stopped it with none.
          if (lastVerification.status === "FAILED" && failed && checkRounds < rounds && !lastRequestGiven) {
            checkRounds++;
            this.transition(ctx, "DIAGNOSING", `Diagnosing failure in ${failed.name}`);
            lastDiagnosis = Diagnostician.diagnose(ctx.taskId, failed);
            ctx.onEvent({
              type: "diagnosis.created",
              eventId: newEventId(),
              taskId: ctx.taskId,
              timestamp: new Date().toISOString(),
              diagnosisId: lastDiagnosis.diagnosisId,
              diagnosis: lastDiagnosis
            });
            this.transition(ctx, "REPAIRING", `Fixing the failure in ${failed.name}`);
            messages.push({
              role: "user",
              content: checksFailedMessage(lastVerification, lastDiagnosis, checkRounds, rounds, changeSet.changes.size === 0)
            });
            // A failure handed back is new work: the tools come back and the count starts again.
            idleCalls = 0;
            stallNoted = false;
            stallWithdrawn = false;
            continue;
          }
        }

        /*
         * One review before the work is handed over (decision 0025): the request and the whole diff
         * go back to the model, which fixes what it finds or confirms with its final report. Not
         * after checks that are still failing, which have had their rounds; that would be a fourth
         * repair round under another name. A change the review makes is checked again when the
         * model next stops, because the verification is then stale.
         */
        if (reviewDue()) {
          reviewed = true;
          this.transition(ctx, "VERIFYING", "Reviewing the change against the request");
          const diffs = Array.from(changeSet.changes.values()).map(change => ({
            path: change.path,
            diff: this.diffEngine.createUnifiedDiff(change.path, change.originalContent ?? "", change.newContent)
          }));
          const files = Array.from(changeSet.changes.values())
            .filter(change => typeof change.newContent === "string")
            .map(change => ({
              path: isAbsolute(change.path) ? relativePath(ctx.workspaceRoot, change.path).split("\\").join("/") : change.path,
              content: change.newContent as string
            }));
          // A command COMU runs on its own, in a copy: only one it may run without asking.
          const mayRunQuietly = (command: string): boolean => {
            try {
              const tool = this.registry.get("execute_command");
              if (!approvalGate.requiresApproval(tool, { command })) return true;
              return approvalGate.findGrant(approvalGate.buildPayload(tool, { command }, { exists: false, content: undefined })) !== undefined;
            } catch {
              return false;
            }
          };
          const leftovers = await this.renameLeftovers(ctx.userPrompt, runtimeToolCtx);
          const unpassed = await this.unpassedParameters(changeSet, ctx.workspaceRoot, runtimeToolCtx);
          const extraArguments: string[] = [];
          for (const change of changeSet.changes.values()) {
            if (typeof change.newContent !== "string") continue;
            const path = isAbsolute(change.path) ? relativePath(ctx.workspaceRoot, change.path).split("\\").join("/") : change.path;
            extraArguments.push(...(await this.extraArguments(path, change.originalContent ?? "", change.newContent, runtimeToolCtx)));
            extraArguments.push(...stubDefaultFindings(ctx.userPrompt, path, change.originalContent ?? "", change.newContent));
            extraArguments.push(...lenientParseFindings(ctx.userPrompt, path, change.originalContent ?? "", change.newContent));
            extraArguments.push(...lostEntryPointFindings(path, change.originalContent ?? "", change.newContent));
          }
          messages.push({
            role: "user",
            content: reviewMessage(ctx.userPrompt, diffs, [
              ...interfaceFindings(ctx.userPrompt, files),
              ...speedFindings(ctx.userPrompt, files),
              ...leftovers,
              ...unpassed,
              ...extraArguments,
              ...unrunEntryPoints(ctx.userPrompt, files, commandsRun),
              ...(await this.untestedRequirements(ctx.userPrompt, files, changeSet, ctx.workspaceRoot, runtimeToolCtx)),
              ...(await this.testsPassingOnOldCode(ctx.userPrompt, ctx.workspaceRoot, changeSet, lastTestRun, workspacePath, mayRunQuietly, runtimeToolCtx)),
              ...(await this.acceptanceFindings(ctx, changeSet, lastTestRun, workspacePath, mayRunQuietly, runtimeToolCtx)),
              ...[unseenFormatsFinding(formats.map(f => f.text).filter(text => !formatsPrinted.has(text)))].filter((f): f is string => f !== undefined)
            ])
          });
          // The review may need to run something; a model that had its tools withdrawn gets a few
          // calls back for it, not a fresh budget.
          if (stallWithdrawn) {
            stallWithdrawn = false;
            idleCalls = STALL_WITHDRAW_AT - 6;
          }
          continue;
        }

        return await this.evaluateCompletionGate(
          ctx,
          currentPlan(),
          changeSet,
          currentVerification(),
          startTime + waitingMs,
          steps,
          runtimeToolCtx,
          lastAssistantText,
          verification,
          lastDiagnosis
        );
      }
      // A mode without tools (PLAN, CHAT) never enters TOOL_CALLING. If the model produced tool
      // calls anyway, answer each with an error and let it continue in text.
      if (!toolsEnabled) {
        for (const tc of response.toolCalls) {
          const error = `TOOLS_UNAVAILABLE: Tools cannot be executed in ${contract.mode} mode. Respond in text.`;
          ctx.onEvent({
            type: "tool.completed",
            tool: tc.name,
            target: describeToolTarget(tc.name, tc.arguments),
            toolCallId: tc.id,
            result: { error },
            eventId: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            taskId: ctx.taskId,
            timestamp: new Date().toISOString()
          });
          messages.push({ role: "tool", content: `ERROR: ${error}`, toolCallId: tc.id });
        }
        this.transition(ctx, "OBSERVING", "Observing results");
        continue;
      }

      /*
       * A model that answers with nothing but plan updates is not working. Some small models keep
       * rewriting the to-do list instead of doing it (eighty updates in a row on the benchmark); after
       * three such answers in a row the tool is withdrawn for the rest of the task.
       */
      planOnlyStreak = response.toolCalls.every(tc => tc.name === UPDATE_PLAN_TOOL.name) ? planOnlyStreak + 1 : 0;
      if (planOnlyStreak >= 3) {
        const at = tools.findIndex(t => t.name === UPDATE_PLAN_TOOL.name);
        if (at >= 0) tools.splice(at, 1);
      }

      // Execute tool calls
      this.transition(ctx, "TOOL_CALLING", "Executing tools...", contract);

      /*
       * apply_worker_changes becomes the writes it stands for, each an ordinary write_file or
       * create_file below: approved, checkpointed, recorded and checked like the lead agent's own.
       * Their results are gathered into one answer to the original call.
       */
      const calls: Array<{ tc: { id: string; name: string; arguments: any }; group?: ApplicationGroup }> = [];
      const groupsDone: ApplicationGroup[] = [];
      for (const tc of response.toolCalls) {
        if (tc.name !== "apply_worker_changes") {
          calls.push({ tc });
          continue;
        }
        const allowedToWrite = validateContract("write_file", ["write"]).valid;
        const plan = allowedToWrite
          ? await planApplication(this.subagentManager.proposalFor(ctx.taskId, String(tc.arguments?.worker ?? "")), tc.arguments ?? {}, ctx.workspaceRoot, tc.id)
          : { calls: [], notes: ["CONTRACT_REJECTED: this task may not change files."] };
        const group: ApplicationGroup = { toolCallId: tc.id, worker: String(tc.arguments?.worker ?? ""), notes: plan.notes, results: [], expected: plan.calls.length };
        if (plan.calls.length === 0) groupsDone.push(group);
        for (const call of plan.calls) calls.push({ tc: call, group });
      }
      for (const group of groupsDone) messages.push({ role: "tool", content: applicationSummary(group), toolCallId: group.toolCallId });

      // Workers asked for in this response start together, up to the manager's limit at once; each
      // result is read below in the order the calls were made. If the loop leaves early, the
      // workers it started are stopped and their ends recorded before anything else.
      const workersStop = new AbortController();
      const stopWorkers = () => workersStop.abort();
      if (ctx.abortSignal?.aborted) workersStop.abort();
      else ctx.abortSignal?.addEventListener("abort", stopWorkers, { once: true });
      const workerRuns = new Map<string, Promise<SubagentResult>>();
      const workersRead = new Set<string>();
      if (toolCallsCount + calls.length <= ctx.limits.maxToolCalls) {
        for (const { tc } of calls) {
          if (tc.name === "delegate_subtask" && !this.delegationRejection(tc, validateContract)) {
            workerRuns.set(tc.id, this.runWorker(ctx, tc, toolCtx, workersStop.signal));
          }
        }
      }

      try {
      for (const { tc, group } of calls) {
        toolCallsCount++;
        if (toolCallsCount > ctx.limits.maxToolCalls) {
          this.transition(ctx, "LIMIT_REACHED", `Max tool calls (${ctx.limits.maxToolCalls}) reached`);
          ctx.onEvent({
            type: "agent.limit_reached",
            limit: "maxToolCalls",
            eventId: newEventId(),
            taskId: ctx.taskId,
            timestamp: new Date().toISOString()
          });
          return { status: "limit_reached", steps, changeSet, plan: currentPlan() };
        }

        // The model's own plan: shown to the person as the to-do list, never run as a tool.
        if (tc.name === UPDATE_PLAN_TOOL.name) {
          const next = planFromModel(ctx.taskId, ctx.userPrompt, tc.arguments, modelPlan);
          const doneNote = reportNext ? PLAN_REPORT_NOTE : PLAN_DONE_NOTE;
          if (typeof next === "string") {
            // A finished plan has nothing left to update: the error only sent the model back to retry it.
            const finished = planFinished([], modelPlan);
            messages.push({ role: "tool", content: finished ? `The plan is unchanged. ${doneNote}` : `ERROR: ${next}`, toolCallId: tc.id });
            continue;
          }
          // A plan that says what the last one said is not progress: say so, and move nothing.
          const allDone = next.steps.length > 0 && next.steps.every(step => step.status === "COMPLETED");
          if (modelPlan && samePlan(modelPlan, next)) {
            messages.push({ role: "tool", content: allDone ? `The plan is unchanged. ${doneNote}` : "The plan is unchanged. Do the next step of the work now; update the plan only when a step's status changes.", toolCallId: tc.id });
            continue;
          }
          adoptPlan(next);
          messages.push({ role: "tool", content: allDone ? `Plan updated. ${doneNote}` : planOnlyStreak >= 2 ? `Plan updated. ${PLAN_WITHDRAWN_NOTE}` : "Plan updated. Continue with the work.", toolCallId: tc.id });
          continue;
        }

        recentCalls.push(callKey(tc.name, tc.arguments));
        if (recentCalls.length > 6) recentCalls.shift();

        // Where the tool comes from, when it is not COMU's own: the thread names an MCP server's tool as such.
        const origin = this.originOf(tc.name);
        ctx.onEvent({
          type: "tool.started",
          tool: tc.name,
          target: describeToolTarget(tc.name, tc.arguments),
          ...(origin ? { origin } : {}),
          toolCallId: tc.id,
          eventId: newEventId(),
          taskId: ctx.taskId,
          timestamp: new Date().toISOString()
        });

        let toolResultStr = "";
        let result: any;
        try {
          if (tc.name === "delegate_subtask") {
            const rejection = this.delegationRejection(tc, validateContract);
            if (rejection) throw new Error(rejection);
            // The manager records the worker's start and end; its usage is bounded by its own
            // budgets and the task's worker totals, not counted against the lead agent's.
            const subResult = await (workerRuns.get(tc.id) ?? this.runWorker(ctx, tc, toolCtx, workersStop.signal));
            workersRead.add(tc.id);
            result = subResult;
            toolResultStr = workerResultForModel(subResult);
          } else {
            const isMutating = tc.name === "create_file" || tc.name === "write_file" || tc.name === "edit_file";
            // What the file was at the start of the turn: the change record and the undo checkpoint.
            let baselineContent: string | undefined;
            let baselineHash: string | undefined;
            let baselineExists = false;
            /*
             * What the file is right now, before this call. The approval card's diff is this call's
             * change, so it is taken against this; and a call that fails is judged by whether it left
             * this as it found it. Measuring either against the start of the turn made every failed
             * edit to a file already edited in the turn look like corruption and end the task.
             */
            let currentContent: string | undefined;
            let currentHash: string | undefined;
            let currentExists = false;
            // Whether the file was there before this write: what makes it a creation or an edit.
            let existedBefore = true;
            // What the editor knew about the file before this write, to tell new problems from old.
            const diagnosticsBefore = isMutating && ctx.diagnostics ? ctx.diagnostics.current(String(tc.arguments?.path ?? "")) : undefined;
            let diagnosticsNote: string | undefined;
            let noticedNote: string | undefined;
            // The file after a write, for the answer to show the lines the write changed.
            let writtenContent: string | undefined;

            if (isMutating) {
              const targetPath = tc.arguments.path as string;
              const existingRecord = changeSet.changes.get(targetPath);
              try {
                const readRes = (await this.executor.execute("read_file", { path: targetPath }, toolCtx)) as any;
                currentContent = readRes.content;
                currentHash = readRes.hash;
                currentExists = true;
              } catch {
                currentExists = false;
              }

              if (!existingRecord || existingRecord.originalContent === undefined) {
                baselineContent = currentContent;
                baselineHash = currentHash;
                baselineExists = currentExists;
                existedBefore = baselineExists || (typeof targetPath === "string" && existsSync(resolvePath(ctx.workspaceRoot, targetPath)));
                // The turn's first change to this file: record what it was before the write happens.
                // A failed read is not proof of absence (a file over the read limit fails too), so
                // existence is checked on its own; a restore must never delete a file that existed.
                if (ctx.checkpoint && typeof targetPath === "string") {
                  const existed = existedBefore;
                  ctx.checkpoint({
                    path: targetPath,
                    existed,
                    ...(baselineExists && baselineHash ? { hash: baselineHash } : {}),
                    ...(existed && !baselineExists ? { unreadable: true } : {}),
                    capturedAt: new Date().toISOString()
                  });
                }
              } else {
                baselineContent = existingRecord.originalContent;
                baselineHash = existingRecord.originalHash;
                baselineExists = true;
              }
            }

            if (ctx.abortSignal?.aborted) {
              this.transition(ctx, "CANCELLED", "Task was cancelled");
              ctx.onEvent({
                type: "task.cancelled",
                eventId: newEventId(),
                taskId: ctx.taskId,
                timestamp: new Date().toISOString()
              });
              return { status: "cancelled", steps, changeSet, plan: currentPlan() };
            }

            let toolError: any = null;

            // Human approval gate (autonomy 'ask', or tools marked requiresApproval: "always").
            // The baseline read above supplies the pre-mutation content for the diff.
            let registeredTool:
              | { name: string; capabilities: ToolCapability[]; requiresApproval?: "always" | "byAutonomy"; origin?: { kind: "mcp"; server: string; tool: string } }
              | undefined;
            try {
              registeredTool = this.registry.get(tc.name);
            } catch {
              registeredTool = undefined; // unknown tool: processModelToolCall reports it
            }
            if (registeredTool && approvalGate.requiresApproval(registeredTool, tc.arguments)) {
              const payload = approvalGate.buildPayload(registeredTool, tc.arguments, { exists: currentExists, content: currentContent });
              const covered = approvalGate.findGrant(payload);
              if (!covered) {
                this.transition(ctx, "WAITING_FOR_USER", `Waiting for approval: ${payload.summary}`);
              }
              const waitStart = Date.now();
              let decision;
              try {
                decision = await approvalGate.decide(payload);
              } catch (e: any) {
                waitingMs += Date.now() - waitStart;
                if (ctx.abortSignal?.aborted || /cancel/i.test(e?.message || "")) {
                  this.transition(ctx, "CANCELLED", "Task was cancelled");
                  ctx.onEvent({
                    type: "task.cancelled",
                    eventId: newEventId(),
                    taskId: ctx.taskId,
                    timestamp: new Date().toISOString()
                  });
                  return { status: "cancelled", steps, changeSet, plan: currentPlan() };
                }
                decision = { approved: false, reason: "DENIED", message: e?.message || String(e) };
              }
              waitingMs += Date.now() - waitStart;
              if (!covered) {
                this.transition(ctx, "TOOL_CALLING", "Executing tools...", contract);
              }
              if (!decision.approved) {
                toolError = new Error(`APPROVAL_DENIED: ${decision.message} You may propose a different approach or ask the user how to proceed.`);
              }
            }

            // The single enforcement point for model-originated calls: parse, contract, permissions, execute.
            if (!toolError) {
              try {
                const outcome = await this.executor.processModelToolCall(tc, validateContract, toolCtx);
                if (outcome.type === "success") {
                  result = outcome.result;
                } else {
                  toolError = new Error(outcome.error || `Tool ${tc.name} returned ${outcome.type}`);
                }
              } catch (e) {
                toolError = e;
              }
            }

            if (ctx.abortSignal?.aborted || (toolError && (toolError.name === "AbortError" || String(toolError).includes("COMMAND_CANCELLED") || String(toolError).includes("CANCELLED")))) {
              this.transition(ctx, "CANCELLED", "Task was cancelled");
              ctx.onEvent({
                type: "task.cancelled",
                eventId: newEventId(),
                taskId: ctx.taskId,
                timestamp: new Date().toISOString()
              });
              return { status: "cancelled", steps, changeSet, plan: currentPlan() };
            }

            if (isMutating) {
              const targetPath = tc.arguments.path as string;
              let finalContent: string | undefined;
              let finalHash: string | undefined;
              let finalExists = false;

              try {
                const readRes = (await this.executor.execute("read_file", { path: targetPath }, toolCtx)) as any;
                finalContent = readRes.content;
                writtenContent = finalContent;
                finalHash = readRes.hash;
                finalExists = true;
              } catch {
                finalExists = false;
              }

              if (toolError) {
                /*
                 * A failed call goes back to the model as an error, as every agent loop does; it never
                 * ends the task. If the file changed all the same (a partial write), the change is
                 * recorded like any other, so undo and the change list still cover it, and the model
                 * is told to read the file before going on.
                 */
                const changed = currentExists !== finalExists || currentHash !== finalHash;
                if (changed && finalExists && finalContent !== undefined) {
                  this.diffEngine.recordChange(changeSet, targetPath, existedBefore ? "MODIFY" : "CREATE", finalContent, baselineContent, baselineHash, finalHash);
                  throw new Error(`${toolError.message} The file changed anyway: read ${targetPath} again before changing it further.`);
                }
                if (changed) {
                  throw new Error(`${toolError.message} ${targetPath} may have been left part-written and could not be read back: check it before going on.`);
                }
                throw toolError;
              } else {
                // Any write to a path that was not there creates the file, whichever tool wrote it:
                // the approval said "Create", and the change says so too.
                const operation = existedBefore ? "MODIFY" : "CREATE";
                const newContent = finalContent || tc.arguments.content || "edited";
                this.diffEngine.recordChange(
                  changeSet,
                  targetPath,
                  operation,
                  newContent,
                  baselineContent,
                  baselineHash,
                  finalHash
                );
                // Counted against what was actually on disk, from the same diff the approval card
                // would have shown. A write that happened without an approval is otherwise the one
                // change nothing can report the size of.
                const counts = ApprovalGate.countChanges(
                  this.diffEngine.createUnifiedDiff(targetPath, baselineContent ?? "", newContent)
                );
                ctx.onEvent({
                  type: "change.created",
                  path: targetPath,
                  operation,
                  additions: counts.additions,
                  deletions: counts.deletions,
                  ...(finalHash ? { hash: finalHash } : {}),
                  eventId: newEventId(),
                  taskId: ctx.taskId,
                  timestamp: new Date().toISOString()
                });

                /*
                 * What COMU can see is wrong with the file against the request, said as it is
                 * written rather than only in the review. Round 8's js-lru wrote a default-only
                 * export, then spent fifteen minutes on its own failing tests and never stopped, so
                 * the review that would have named the export never came.
                 */
                {
                  const rel = isAbsolute(targetPath) ? relativePath(ctx.workspaceRoot, targetPath).split("\\").join("/") : targetPath;
                  const file = [{ path: rel, content: newContent }];
                  const argumentFindings = await this.extraArguments(rel, baselineContent ?? "", newContent, runtimeToolCtx);
                  const fresh = [...interfaceFindings(ctx.userPrompt, file), ...speedFindings(ctx.userPrompt, file), ...argumentFindings, ...stubDefaultFindings(ctx.userPrompt, rel, baselineContent ?? "", newContent), ...lenientParseFindings(ctx.userPrompt, rel, baselineContent ?? "", newContent), ...lostEntryPointFindings(rel, baselineContent ?? "", newContent)].filter(f => (noticedAtWrite.get(f) ?? 0) < 2);
                  for (const f of fresh) noticedAtWrite.set(f, (noticedAtWrite.get(f) ?? 0) + 1);
                  if (fresh.length > 0) noticedNote = `COMU checked this file against the request and found:\n${fresh.map(f => `- ${f}`).join("\n")}`;
                  if (!isTestPath(rel)) {
                    const changes = (changesSinceTests.get(rel) ?? 0) + 1;
                    changesSinceTests.set(rel, changes);
                    // Said from the fifth change, once one-off commands are what checks it, and again
                    // from the tenth: at most twice in a task.
                    if (changes >= UNTESTED_CHANGES_NOTE_AT * (untestedNotes + 1) && oneOffSinceTests >= 2 && untestedNotes < 2) {
                      untestedNotes++;
                      const note = untestedChangesNote(rel, changes, ctx.userPrompt);
                      noticedNote = noticedNote ? `${noticedNote}\n\n${note}` : note;
                    }
                  }
                }

                /*
                 * What the editor's language services say about the file now. The model hears it
                 * in this tool result, while it can still act on it, instead of from verification
                 * at the end of the task. A host that cannot supply diagnostics supplies no source,
                 * and nothing waits.
                 */
                if (ctx.diagnostics) {
                  const after = await ctx.diagnostics.afterWrite(targetPath, finalHash, ctx.abortSignal);
                  if (after) {
                    const items = compareDiagnostics(diagnosticsBefore, after);
                    diagnosticsNote = describeDiagnostics(targetPath, items);
                    if (items.length > 0) {
                      const errors = items.filter(d => d.severity === "error").length;
                      ctx.onEvent({
                        type: "diagnostics.reported",
                        path: targetPath,
                        errors,
                        warnings: items.length - errors,
                        introduced: items.filter(d => d.introduced).length,
                        items: orderForReading(items).slice(0, MAX_LISTED_DIAGNOSTICS),
                        eventId: newEventId("diag"),
                        taskId: ctx.taskId,
                        timestamp: new Date().toISOString()
                      });
                    }
                  }
                }
              }
            } else if (toolError) {
              throw toolError;
            }

            toolResultStr = formatToolResult(tc.name, tc.arguments, result, isMutating ? { ...(currentExists ? { before: currentContent } : {}), after: writtenContent } : {});
            if (diagnosticsNote) toolResultStr = `${toolResultStr}\n\n${diagnosticsNote}`;
            if (noticedNote) toolResultStr = `${toolResultStr}\n\n${noticedNote}`;
            /*
             * What this test run says against the earlier runs of the same command: tests that
             * passed and fail again, with what changed since (regressionNote), and tests no change
             * has made pass (stuckTestsNote). Each is said on every run it holds for, since the same
             * command's earlier result is elided once it runs again (pruneSuperseded).
             */
            if (tc.name === "execute_command" && result && typeof result === "object") {
              await this.syncCommandChanges(changeSet, toolCtx);
              const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
              if (commandsRun.length < 400) {
                commandsRun.push({
                  command: String(tc.arguments?.command ?? ""),
                  contents: new Map(Array.from(changeSet.changes.values()).map(change => [workspacePath(change.path), change.newContent] as const))
                });
              }
              const outcome = testOutcome(output);
              const command = (describeToolTarget(tc.name, tc.arguments) ?? "").replace(/\s+/g, " ");
              if (!outcome) oneOffSinceTests++;
              if (outcome && command) {
                changesSinceTests.clear();
                oneOffSinceTests = 0;
                if (typeof tc.arguments?.command === "string") {
                  lastTestRun = { command: tc.arguments.command, outcome, contents: commandsRun[commandsRun.length - 1]?.contents ?? new Map() };
                }
                const files = new Map(Array.from(changeSet.changes.values()).map(change => [change.path, change.newContent] as const));
                const run = testRuns.record(command, outcome, files);
                const notes: string[] = [];
                if (output.trim().length > MAX_COMMAND_OUTPUT && outcome.failed.length > 0) {
                  notes.push(`The output above was cut. COMU read all of it: ${outcome.passed.length} passed, ${outcome.failed.length} failed:\n${outcome.failed.slice(0, 15).map(n => `- ${n}`).join("\n")}${outcome.failed.length > 15 ? `\n- and ${outcome.failed.length - 15} more` : ""}`);
                }
                if (run.regressed.length > 0 && run.bestFiles && regressionNotes < MAX_TEST_NOTES) {
                  regressionNotes++;
                  const then = run.bestFiles;
                  const diffs = Array.from(files)
                    .map(([path, content]) => {
                      const before = then.get(path) ?? changeSet.changes.get(path)?.originalContent ?? "";
                      const shown = isAbsolute(path) ? relativePath(ctx.workspaceRoot, path).split("\\").join("/") : path;
                      return before === content ? undefined : { path: shown, diff: this.diffEngine.createUnifiedDiff(shown, before, content) };
                    })
                    .filter((d): d is { path: string; diff: string } => d !== undefined);
                  notes.push(regressionNote(command, run.regressed, diffs));
                }
                const topLevel = topLevelAssertionFile(outcome, output);
                const shared = sharedError(outcome);
                if (topLevel && topLevelNotes < MAX_TEST_NOTES) {
                  topLevelNotes++;
                  notes.push(topLevelAssertionNote(topLevel));
                } else if (shared && sharedErrorNotes < MAX_TEST_NOTES) {
                  sharedErrorNotes++;
                  notes.push(sharedErrorNote(shared, outcome.failed.length));
                } else if (run.stuck.length > 0 && stuckNotes < MAX_TEST_NOTES) {
                  stuckNotes++;
                  const shown = (path: string) => (isAbsolute(path) ? relativePath(ctx.workspaceRoot, path).split("\\").join("/") : path);
                  const changed = (run.recentlyChanged ?? []).map(shown);
                  // Named only when every change went to code and a test file written in this task stayed the same.
                  const ownTests = changed.some(isTestPath) ? [] : (run.recentlyUnchanged ?? []).filter(path => changeSet.changes.get(path)?.operation === "CREATE").map(shown).filter(isTestPath);
                  notes.push(stuckTestsNote(command, run.stuck, run.stuckRuns, { changed, ownTests }));
                }
                if (notes.length > 0) toolResultStr = `${toolResultStr}\n\n${notes.join("\n\n")}`;
              }
              // Lines printed in a format the request gives, but not exactly: each said at most twice.
              if (formats.length > 0) {
                for (const seen of formatsSeen(formats, output)) formatsPrinted.add(seen);
                const fresh = formatMismatches(formats, output).filter(m => (formatNoted.get(m.line) ?? 0) < 2);
                for (const m of fresh) formatNoted.set(m.line, (formatNoted.get(m.line) ?? 0) + 1);
                if (fresh.length > 0) toolResultStr = `${toolResultStr}\n\n${formatMismatchNote(fresh)}`;
              }
            }
          }
          ctx.onEvent({
            type: "tool.completed",
            tool: tc.name,
            target: describeToolTarget(tc.name, tc.arguments),
            ...(origin ? { origin } : {}),
            toolCallId: tc.id,
            result,
            eventId: newEventId(),
            taskId: ctx.taskId,
            timestamp: new Date().toISOString()
          });

          // Update working set tracking
          if (tc.name === "read_file" && result) {
            const content = typeof result === "string" ? result : result.content || "";
            const isTruncated = typeof result === "object" ? !!result.truncated : false;
            this.workingSetManager.addInspectedFile({ path: tc.arguments?.path, content, isTruncated });
          } else if (tc.name === "search_text" && result?.matches) {
            this.workingSetManager.addSearchResults(
              result.matches.map((m: any) => ({
                file: m.file || m.path,
                line: m.line || 1,
                content: m.lineContent || m.text || ""
              }))
            );
          } else if ((tc.name === "create_file" || tc.name === "write_file" || tc.name === "edit_file") && tc.arguments?.path) {
            this.workingSetManager.addModifiedFile({
              path: tc.arguments.path,
              source: "COMU_CHANGE",
              timestamp: new Date().toISOString()
            });
          }
        } catch (e: any) {
          toolResultStr = `ERROR: ${e.message}`;
          ctx.onEvent({
            type: "tool.completed",
            tool: tc.name,
            target: describeToolTarget(tc.name, tc.arguments),
            ...(origin ? { origin } : {}),
            toolCallId: tc.id,
            result: { error: e.message },
            eventId: newEventId(),
            taskId: ctx.taskId,
            timestamp: new Date().toISOString()
          });
        }

        if (group) {
          group.results.push({ path: String(tc.arguments?.path ?? ""), outcome: toolResultStr });
          if (group.results.length === group.expected) messages.push({ role: "tool", content: applicationSummary(group), toolCallId: group.toolCallId });
        } else {
          messages.push({
            role: "tool",
            content: repeatCount(recentCalls) >= 3 ? `${toolResultStr}\n\n${REPEAT_NOTE}` : toolResultStr,
            toolCallId: tc.id
          });
        }
      }
      } finally {
        ctx.abortSignal?.removeEventListener("abort", stopWorkers);
        if ([...workerRuns.keys()].some(id => !workersRead.has(id))) {
          workersStop.abort();
          await Promise.allSettled(workerRuns.values());
        }
      }

      /*
       * No progress: once something has changed, calls that change nothing are counted. A note at
       * STALL_NOTE_AT, and at STALL_WITHDRAW_AT the next request goes without tools, so the model
       * has to write its report. Plan updates are bookkeeping and do not count.
       */
      if (changeSet.changes.size > 0) {
        const mark = changeSignature();
        if (mark !== changeMark) {
          changeMark = mark;
          idleCalls = 0;
          stallNoted = false;
        } else {
          idleCalls += response.toolCalls.filter(tc => tc.name !== UPDATE_PLAN_TOOL.name).length;
        }
        const last = messages[messages.length - 1];
        if (idleCalls >= STALL_WITHDRAW_AT && !stallWithdrawn) {
          stallWithdrawn = true;
          if (last?.role === "tool") last.content = `${last.content}\n\n${STALL_WITHDRAWN_NOTE}`;
        } else if (idleCalls >= STALL_NOTE_AT && !stallNoted) {
          stallNoted = true;
          if (last?.role === "tool") last.content = `${last.content}\n\n${stallNote(idleCalls)}`;
        }
      }

      this.transition(ctx, "OBSERVING", "Observing results");
    }
  }

  /** Why a delegate_subtask call cannot run, or undefined when it can. */
  private delegationRejection(tc: { arguments: any }, validateContract: (tool: string, caps: ToolCapability[]) => { valid: boolean; reason?: string }): string | undefined {
    const workerType = tc.arguments?.type as SubagentType;
    const workerCaps = SubagentManager.getWorkerCapabilities(workerType)?.allowedCapabilities as ToolCapability[] | undefined;
    if (!workerCaps) return `CONTRACT_REJECTED: Unknown worker type '${String(tc.arguments?.type)}'.`;
    const delegation = validateContract("delegate_subtask", workerCaps);
    if (!delegation.valid) return `CONTRACT_REJECTED: ${delegation.reason}`;
    if (typeof tc.arguments?.goal !== "string" || !tc.arguments.goal.trim()) return "INVALID_ARGUMENTS: a worker needs a goal.";
    return undefined;
  }

  /** One worker, with a map focused on its goal when the task has one. */
  private async runWorker(ctx: OrchestratorContext, tc: { arguments: any }, toolCtx: ToolContext, signal: AbortSignal): Promise<SubagentResult> {
    const goal = String(tc.arguments.goal);
    const scope = Array.isArray(tc.arguments?.paths) ? tc.arguments.paths.filter((p: unknown): p is string => typeof p === "string") : undefined;
    const orientation = await mapForWorker(ctx, goal, scope, this.model.getCapabilities?.().maxContextTokens);
    return this.subagentManager.executeSubagent({
      parentTaskId: ctx.taskId,
      type: tc.arguments.type as SubagentType,
      depth: 1,
      goal,
      parentSignal: signal,
      model: this.model,
      registry: this.registry,
      executor: this.executor,
      toolContext: toolCtx,
      onEvent: ctx.onEvent,
      ...(scope && scope.length > 0 ? { scope } : {}),
      ...(orientation ? { orientation } : {})
    });
  }

  /**
   * Where the names a request renames are still written, searched once before the review. Round
   * 7's py-rename left `def test_calc_total` in the tests after renaming calc_total everywhere
   * else; the review asked about leftovers, and the model did not search.
   */
  private async renameLeftovers(request: string, toolCtx: any): Promise<string[]> {
    const findings: string[] = [];
    for (const old of renamedNames(request)) {
      try {
        const res = (await this.executor.execute("search_text", { query: old, caseSensitive: true }, toolCtx)) as any;
        const hits = Array.isArray(res?.matches) ? res.matches : [];
        const finding = renameLeftoverFinding(old, hits, res?.truncated === true);
        if (finding) findings.push(finding);
      } catch {
        // No search tool in this registry, or the search failed: the review asks about leftovers anyway.
      }
    }
    return findings;
  }

  /**
   * Parameters the change added to a function that no call passes, found with the search tool.
   * js-cli-flag, rounds 5 and 9: `cleanup(dir, days, onDelete, dryRun = false)`, and the command
   * still called `cleanup(dir, days, onDelete)`, so --dry-run deleted the files.
   */
  /**
   * Calls a change added that pass more arguments than the function takes, found by reading the
   * one definition of each called name in the workspace (decision 0025). JavaScript drops the extra
   * arguments without an error: in round 14, js-cli-flag's entry point passed `options.dryRun` to a
   * `cleanup()` that never took it, so the dry run deleted the files.
   */
  private async extraArguments(path: string, before: string, after: string, toolCtx: any): Promise<string[]> {
    const calls = addedCalls(path, before, after);
    const findings: string[] = [];
    for (const name of [...new Set(calls.map(c => c.name))].slice(0, 8)) {
      try {
        const escaped = name.replace(/\$/g, "\\$");
        const res = (await this.executor.execute(
          "search_text",
          { query: `(function\\s*\\*?\\s*${escaped}\\s*\\(|(const|let|var)\\s+${escaped}\\s*=)`, isRegex: true, caseSensitive: true },
          toolCtx
        )) as any;
        const files = [...new Set((Array.isArray(res?.matches) ? res.matches : []).map((m: any) => String(m.path ?? m.file ?? "")).filter(Boolean))] as string[];
        if (files.length !== 1 || !/\.(m|c)?(j|t)sx?$/.test(files[0])) continue;
        const read = (await this.executor.execute("read_file", { path: files[0] }, toolCtx)) as any;
        const params = typeof read?.content === "string" ? declaredParameters(read.content, name) : undefined;
        if (!params) continue;
        for (const call of calls.filter(c => c.name === name)) {
          const finding = extraArgumentFinding({ path, ...call }, files[0], params);
          if (finding) {
            findings.push(finding);
            break;
          }
        }
      } catch {
        // No search or read tool here: the review still asks for each requirement to be run.
      }
    }
    return findings;
  }

  /**
   * Functions the request names that the change added or rewrote, and exact text the request gives
   * that the changed code writes, in a project that has tests, when no test file mentions them
   * (decision 0025). The test files are found and read as they are now, the model's own included.
   */
  private async untestedRequirements(
    request: string,
    files: ReadonlyArray<{ path: string; content: string }>,
    changeSet: any,
    workspaceRoot: string,
    toolCtx: any
  ): Promise<string[]> {
    const changed: Array<{ path: string; name: string; added: boolean }> = [];
    for (const change of changeSet.changes.values()) {
      if (typeof change.newContent !== "string") continue;
      const path = isAbsolute(change.path) ? relativePath(workspaceRoot, change.path).split("\\").join("/") : change.path;
      for (const fn of changedRequestedFunctions(request, path, change.originalContent ?? "", change.newContent)) changed.push({ path, ...fn });
    }
    const texts = requestedTexts(request);
    if (changed.length === 0 && texts.length === 0) return [];
    let tests: string[];
    try {
      const found = (await this.executor.execute("find_files", { pattern: "**/*.{py,js,mjs,cjs,ts,mts,cts,jsx,tsx}" }, toolCtx)) as any;
      tests = (Array.isArray(found?.files) ? found.files : []).map(String).filter(isTestPath);
    } catch {
      return [];
    }
    // A project with no tests is not asked for them here; the request says whether it wants some.
    if (tests.length === 0) return [];
    const testTexts = files.filter(f => isTestPath(f.path)).map(f => f.content);
    for (const path of tests.slice(0, 40)) {
      try {
        const read = (await this.executor.execute("read_file", { path }, toolCtx)) as any;
        if (typeof read?.content === "string") testTexts.push(read.content);
      } catch {
        // Unreadable: the others still count.
      }
    }
    const findings: string[] = [];
    for (const fn of changed) {
      const word = new RegExp(`(?<![\\w$])${fn.name.replace(/\$/g, "\\$")}(?![\\w$])`);
      if (testTexts.some(text => word.test(text))) continue;
      findings.push(untestedFunctionFinding(fn.path, fn.name, fn.added, request));
      if (findings.length === 3) break;
    }
    if (texts.length > 0) findings.push(...untestedTextFindings(request, files, testTexts));
    return findings;
  }

  /**
   * Tests the model added for a reported problem that pass on the code as it was (decision 0025).
   * The last test command, if it ran on the code as it is now, is run again in a scratch copy of the
   * workspace with each changed code file put back as it was and the test files kept; any test it
   * added that passes there too is named. Only a command COMU may run without asking is run, and
   * only for a request that reports something broken.
   */
  private async testsPassingOnOldCode(
    request: string,
    workspaceRoot: string,
    changeSet: any,
    run: { command: string; outcome: TestOutcome; contents: Map<string, string | undefined> } | undefined,
    workspacePath: (path: string) => string,
    mayRun: (command: string) => boolean,
    toolCtx: any
  ): Promise<string[]> {
    if (!run || !reportsBugs(request)) return [];
    const changes = Array.from(changeSet.changes.values()).map((change: any) => ({
      path: workspacePath(change.path),
      before: change.originalContent as string | undefined,
      after: change.newContent as string | undefined,
      created: change.operation === "CREATE"
    }));
    // The run must be of the files as they are now.
    if (changes.some(c => run.contents.get(c.path) !== c.after)) return [];
    const testFiles = changes.filter(c => isTestPath(c.path) && typeof c.after === "string").map(c => ({ before: c.before ?? "", after: c.after as string }));
    const added = addedTests(run.outcome.passed, testFiles);
    const code = changes.filter(c => !isTestPath(c.path));
    if (added.length === 0 || code.length === 0 || !mayRun(fullOutputCommand(run.command))) return [];
    let copy: ScratchCopy | undefined;
    try {
      copy = await createScratchCopy(workspaceRoot);
      // Dependencies are not copied; the copy uses the project's own.
      for (const dir of ["node_modules", ".venv", "venv"]) {
        if (existsSync(joinPath(workspaceRoot, dir))) await fsp.symlink(joinPath(workspaceRoot, dir), joinPath(copy.root, dir), "dir");
      }
      for (const c of code) {
        const target = joinPath(copy.root, c.path);
        if (c.created || typeof c.before !== "string") {
          await fsp.rm(target, { force: true });
        } else {
          await fsp.mkdir(dirname(target), { recursive: true });
          await fsp.writeFile(target, c.before);
        }
      }
      const command = fullOutputCommand(run.command).split(workspaceRoot).join(copy.root);
      const res = (await this.executor.execute("execute_command", { command }, { ...toolCtx, workspace: { ...toolCtx.workspace, rootPath: copy.root } })) as any;
      const outcome = testOutcome(`${res?.stdout ?? ""}\n${res?.stderr ?? ""}`);
      if (!outcome) return [];
      const still = added.filter(name => outcome.passed.includes(name));
      return still.length > 0 ? [passesOnOldCodeFinding(run.command, still)] : [];
    } catch {
      // No copy, or the command could not run there: the review goes on without this.
      return [];
    } finally {
      await copy?.remove().catch(() => undefined);
    }
  }

  /**
   * Files COMU is tracking that a command the model ran has changed (`sed -i`, `echo >> file`), taken
   * into the change set as the task's own changes. Without this the completion gate saw a file that
   * no longer matched COMU's record and failed the task as changed from outside: in 10 benchmark
   * runs, 8 of them on work that passed every hidden test (the blind ts-router added a trailing
   * newline with `echo "" >> src/router.ts`). A change made by anyone else between commands is still
   * caught at the gate.
   */
  private async syncCommandChanges(changeSet: any, toolCtx: any): Promise<void> {
    for (const record of Array.from(changeSet.changes.values()) as any[]) {
      if (!record.newHash) continue;
      try {
        const read = (await this.executor.execute("read_file", { path: record.path }, toolCtx)) as any;
        if (typeof read?.content !== "string" || !read.hash || read.truncated || read.hash === record.newHash) continue;
        this.diffEngine.recordChange(changeSet, record.path, record.operation, read.content, record.originalContent, record.originalHash, read.hash);
      } catch {
        // Gone or unreadable: the gate reports it.
      }
    }
  }

  /**
   * Acceptance tests written from the request alone (decision 0028, acceptance.ts). When the last
   * test command ran on the code as it is now and COMU may run it without asking, a separate request
   * with no tools and none of the conversation writes a test file from the request, imitating one of
   * the model's test files; it runs in a scratch copy with that command, and its failing tests are
   * named in the review. Anything that goes wrong on the way leaves the review as it was.
   */
  private async acceptanceFindings(
    ctx: OrchestratorContext,
    changeSet: any,
    run: { command: string; outcome: TestOutcome; contents: Map<string, string | undefined> } | undefined,
    workspacePath: (path: string) => string,
    mayRun: (command: string) => boolean,
    toolCtx: any
  ): Promise<string[]> {
    if (!run || ctx.acceptanceTests !== true) return [];
    const changes = Array.from(changeSet.changes.values()).map((change: any) => ({
      path: workspacePath(change.path),
      after: change.newContent as string | undefined
    }));
    if (changes.some(c => run.contents.get(c.path) !== c.after)) return [];
    const source = (c: { path: string; after: string | undefined }): c is { path: string; after: string } =>
      typeof c.after === "string" && /\.(py|[cm]?[jt]sx?)$/.test(c.path);
    const tests = changes.filter(source).filter(c => isTestPath(c.path));
    const code = changes.filter(source).filter(c => !isTestPath(c.path));
    if (tests.length === 0 || code.length === 0) return [];
    const style = tests.find(t => commandNamesTest(run.command, t.path)) ?? tests[0];
    const newPath = acceptancePath(style.path);
    if (changes.some(c => c.path === newPath) || existsSync(joinPath(ctx.workspaceRoot, newPath))) return [];
    const command = acceptanceCommand(run.command, style.path, newPath);
    if (!mayRun(command)) return [];
    this.transition(ctx, "VERIFYING", "Writing tests from the request");
    let file: string | undefined;
    try {
      // Its own channel, so its answer is never shown as the assistant's; its tokens are counted as usual.
      const manager = new ModelRequestManager(this.model, ctx.onEvent, {
        modelRequestTimeoutMs: ctx.limits.modelRequestTimeoutMs,
        streamChannel: "subagent",
        subagentId: "acceptance-tests"
      });
      const prompt = acceptancePrompt({
        request: ctx.userPrompt,
        code: code.map(c => ({ path: c.path, content: c.after })),
        testFile: { path: style.path, content: style.after },
        newPath
      });
      file = await writeAcceptanceFile(
        messages => manager.execute(ctx.taskId, ctx.taskId, { prompt, systemPrompt: ACCEPTANCE_SYSTEM_PROMPT, messages, tools: [], maxTokens: ACCEPTANCE_MAX_TOKENS }, ctx.abortSignal),
        prompt
      );
    } catch {
      return [];
    }
    if (!file) return [];
    let copy: ScratchCopy | undefined;
    try {
      copy = await createScratchCopy(ctx.workspaceRoot);
      for (const dir of ["node_modules", ".venv", "venv"]) {
        if (existsSync(joinPath(ctx.workspaceRoot, dir))) await fsp.symlink(joinPath(ctx.workspaceRoot, dir), joinPath(copy.root, dir), "dir");
      }
      const target = joinPath(copy.root, newPath);
      await fsp.mkdir(dirname(target), { recursive: true });
      await fsp.writeFile(target, file);
      const inCopy = command.split(ctx.workspaceRoot).join(copy.root);
      const res = (await this.executor.execute("execute_command", { command: inCopy }, { ...toolCtx, workspace: { ...toolCtx.workspace, rootPath: copy.root } })) as any;
      const output = `${res?.stdout ?? ""}\n${res?.stderr ?? ""}`.split(copy.root).join(ctx.workspaceRoot);
      const outcome = testOutcome(output);
      if (!outcome) return [];
      const finding = acceptanceFinding({ path: newPath, file, command, outcome, output });
      return finding ? [finding] : [];
    } catch {
      return [];
    } finally {
      await copy?.remove().catch(() => undefined);
    }
  }

  private async unpassedParameters(changeSet: any, workspaceRoot: string, toolCtx: any): Promise<string[]> {
    const findings: string[] = [];
    for (const change of changeSet.changes.values()) {
      if (typeof change.newContent !== "string" || typeof change.originalContent !== "string") continue;
      const path = isAbsolute(change.path) ? relativePath(workspaceRoot, change.path).split("\\").join("/") : change.path;
      for (const fn of addedParameters(path, change.originalContent, change.newContent).slice(0, 4)) {
        try {
          const escaped = fn.name.replace(/\$/g, "\\$");
          const res = (await this.executor.execute("search_text", { query: `(^|[^\\w$])${escaped}\\s*\\(`, isRegex: true, caseSensitive: true }, toolCtx)) as any;
          const calls = (Array.isArray(res?.matches) ? res.matches : []).filter(
            (m: any) => typeof m.preview === "string" && !/^\s*(export\s+)?(async\s+)?(function\b|def\b|(static\s+)?[A-Za-z_$][\w$]*\s*\([^)]*\)\s*\{)/.test(m.preview)
          );
          const finding = unpassedParameterFinding(path, fn, calls);
          if (finding) findings.push(finding);
        } catch {
          // No search tool here: the review still asks for each requirement to be run.
        }
      }
    }
    return findings;
  }

  private async evaluateCompletionGate(
    ctx: OrchestratorContext,
    plan: TaskPlan | undefined,
    changeSet: ChangeSet,
    currentVerification: VerificationResult | undefined,
    startTime: number,
    steps: number,
    toolCtx: any,
    finalText: string | undefined,
    verification: TaskVerificationContext,
    diagnosis?: FailureDiagnosis
  ): Promise<AgentResult> {
    this.transition(ctx, "VERIFYING", "Evaluating completion gate and workspace integrity");

    /*
     * The gate judges the workspace as it stands. A verification taken since the last tool call is
     * already that judgement, whatever it said, and is used as it is: running the same checks over
     * the same files again is the same work twice, and it reached every interface as a second,
     * identical row. Without one (no VALIDATE step ran, or something ran after it) the checks run
     * here, and that includes after a pass: a pass from before a later change is not a pass of it.
     */
    let lastVerification = currentVerification;
    if (!lastVerification) {
      const changedFiles = Array.from(changeSet.changes.keys());
      lastVerification = await this.verificationEngine.runVerification({
        taskId: ctx.taskId,
        workspaceRoot: ctx.workspaceRoot,
        changedFiles,
        changeSet,
        requirement: verification.requirement,
        baseline: verification.baseline,
        toolExecutor: this.executor,
        toolContext: toolCtx,
        abortSignal: ctx.abortSignal
      });

      ctx.onEvent({
        type: "verification.completed",
        eventId: newEventId(),
        taskId: ctx.taskId,
        timestamp: new Date().toISOString(),
        verificationId: lastVerification.verificationId,
        result: lastVerification
      });
    }

    /*
     * Checks that could not run (no test runner installed, no checks configured) leave the change
     * unchecked, which is what the task reports: completed, not verified, with the reason. It used to
     * end the task as failed, so work that was right was reported to the person as a failure.
     */
    if (lastVerification.status === "UNAVAILABLE") {
      lastVerification = { ...lastVerification, status: "NOT_VERIFIED", notVerifiedReason: describeVerificationStop(lastVerification).message };
    }

    // Verify Workspace Integrity
    const workspaceIntegrity: WorkspaceIntegrityResult =
      await WorkspaceIntegrityVerifier.verifyIntegrity(changeSet, this.executor, toolCtx);

    const implementationComplete = true;
    // "Nothing was checked" may complete, but only as itself: the result and the task.completed
    // event carry NOT_VERIFIED, so no consumer can read it as verified.
    const requiredVerificationPassed = lastVerification.status === "PASSED" || lastVerification.status === "NOT_VERIFIED";
    const noCriticalFailures = !lastVerification.checks.some(c => c.required && c.status === "FAILED");
    const workspaceIntegrityVerified = workspaceIntegrity.status === "VERIFIED";
    const noPendingInteraction = !this.interactionManager?.getPendingInteraction(ctx.taskId);
    const withinLimits = steps <= ctx.limits.maxSteps && Date.now() - startTime <= ctx.limits.maxExecutionTimeMs;
    const changeSetValid = changeSet.status !== "FAILED";
    const executionStateKnown = true;

    const passesCompletionGate =
      implementationComplete &&
      requiredVerificationPassed &&
      noCriticalFailures &&
      workspaceIntegrityVerified &&
      noPendingInteraction &&
      withinLimits &&
      changeSetValid &&
      executionStateKnown;

    if (passesCompletionGate) {
      // Completing is not the same as verifying. Only verified work is committed as "verified task
      // changes" or remembered as a verified lesson.
      const verified = lastVerification.status === "PASSED";

      // Git Governance Flow
      let gitCommitResult: any;
      let gitPushResult: any;

      if (verified && changeSet && changeSet.changes.size > 0) {
        const changedFiles = Array.from(changeSet.changes.keys());
        const commitMessageProposal = `feat(${changedFiles[0]?.split("/").pop()?.split(".")[0] || "core"}): complete verified task changes`;

        ctx.onEvent({
          type: "git.commit.proposed",
          eventId: newEventId(),
          taskId: ctx.taskId,
          timestamp: new Date().toISOString(),
          message: commitMessageProposal,
          files: changedFiles
        });

        if (ctx.gitConfig?.autoCommitVerifiedTasks) {
          try {
            const stageRes = (await this.executor.execute(
              "git_stage_files",
              { files: changedFiles },
              toolCtx
            )) as any;
            if (stageRes && stageRes.success) {
              ctx.onEvent({
                type: "git.stage.completed",
                eventId: newEventId(),
                taskId: ctx.taskId,
                timestamp: new Date().toISOString(),
                stagedFiles: stageRes.stagedFiles || changedFiles,
                matchesChangeSet: true
              });

              const commitRes = (await this.executor.execute(
                "git_commit",
                { message: commitMessageProposal },
                toolCtx
              )) as any;
              if (commitRes && commitRes.success) {
                gitCommitResult = commitRes;
                ctx.onEvent({
                  type: "git.commit.completed",
                  eventId: newEventId(),
                  taskId: ctx.taskId,
                  timestamp: new Date().toISOString(),
                  commitHash: commitRes.commitHash || "HEAD",
                  message: commitMessageProposal,
                  branch: commitRes.branch || "main",
                  fileCount: changedFiles.length
                });
              }
            }
          } catch {
            // Git failure does not invalidate completion gate
          }
        }
      }

      // Memory Recording Flow
      if (this.memoryEngine) {
        try {
          await this.memoryEngine.recordEpisode({
            episodeId: `ep-${ctx.taskId}-${Date.now()}`,
            taskId: ctx.taskId,
            workspaceId: ctx.workspaceId || ctx.workspaceRoot,
            goal: ctx.userPrompt,
            summary: finalText || `Task completed in ${steps} steps`,
            changes: Array.from(changeSet.changes.entries()).map(([path, record]) => ({
              path,
              operation: record.operation
            })),
            verificationStatus: lastVerification.status,
            outcome: "COMPLETED",
            createdAt: new Date().toISOString(),
            evidenceReferences: [lastVerification.verificationId]
          });

          if (verified && changeSet.changes.size > 0) {
            const changedFiles = Array.from(changeSet.changes.keys());
            const lessonContent = `Task '${ctx.userPrompt.slice(0, 80)}' verified across: ${changedFiles.join(", ")}`;
            const recorded = await this.memoryEngine.record({
              workspaceId: ctx.workspaceId || ctx.workspaceRoot,
              type: "LESSON",
              content: lessonContent,
              source: "VERIFICATION",
              trustLevel: "TASK_VERIFIED",
              confidence: 0.9,
              status: "ACTIVE",
              scope: {
                workspaceId: ctx.workspaceId || ctx.workspaceRoot,
                files: changedFiles
              },
              evidence: {
                taskId: ctx.taskId,
                files: changedFiles,
                verificationIds: [lastVerification.verificationId]
              }
            });

            ctx.onEvent({
              type: "memory.recorded",
              eventId: newEventId(),
              taskId: ctx.taskId,
              timestamp: new Date().toISOString(),
              entry: recorded
            });
          }
        } catch {
          // Memory persistence failure does not block completion
        }
      }

      const cleanFinalText = finalText ? finalText.replace(/<(think|thought)>[\s\S]*?<\/\1>/gi, "").trim() : undefined;

      this.transition(ctx, "COMPLETED", verified ? "Task verified and completed" : "Task completed, not verified");
      ctx.onEvent({
        type: "task.completed",
        eventId: newEventId(),
        taskId: ctx.taskId,
        timestamp: new Date().toISOString(),
        finalText: cleanFinalText,
        verification: lastVerification.status
      });
      return {
        status: "completed",
        finalText: cleanFinalText,
        steps,
        changeSet,
        plan,
        verificationResult: lastVerification,
        workspaceIntegrity,
        gitCommitResult,
        gitPushResult
      };
    } else {
      let gateFailureReason = "Completion gate invariant check failed.";
      let gateFailureCode = "COMPLETION_GATE_FAILED";
      if (!requiredVerificationPassed) {
        ({ code: gateFailureCode, message: gateFailureReason } = describeVerificationStop(lastVerification));
      } else if (!workspaceIntegrityVerified) {
        gateFailureReason = `Workspace integrity verification failed: ${workspaceIntegrity.details || "conflict detected"}`;
      }

      if (this.memoryEngine) {
        try {
          await this.memoryEngine.recordEpisode({
            episodeId: `ep-${ctx.taskId}-${Date.now()}`,
            taskId: ctx.taskId,
            workspaceId: ctx.workspaceId || ctx.workspaceRoot,
            goal: ctx.userPrompt,
            summary: gateFailureReason,
            changes: Array.from(changeSet.changes.entries()).map(([path, record]) => ({
              path,
              operation: record.operation
            })),
            verificationStatus: lastVerification ? lastVerification.status : "FAILED",
            outcome: "FAILED",
            createdAt: new Date().toISOString()
          });
        } catch {
          // Ignore memory recording failure on task failure
        }
      }

      this.transition(ctx, "FAILED", gateFailureReason);
      ctx.onEvent({
        type: "task.failed",
        error: gateFailureReason,
        payload: { code: gateFailureCode, message: gateFailureReason },
        eventId: newEventId(),
        taskId: ctx.taskId,
        timestamp: new Date().toISOString()
      });
      return {
        status: "failed",
        error: gateFailureReason,
        finalText: spokenText(finalText),
        steps,
        changeSet,
        plan,
        verificationResult: lastVerification,
        ...(diagnosis ? { diagnosis } : {}),
        workspaceIntegrity
      };
    }
  }
}

/** The writes one apply_worker_changes call stands for, and what came of each. */
interface ApplicationGroup {
  toolCallId: string;
  worker: string;
  notes: string[];
  results: Array<{ path: string; outcome: string }>;
  expected: number;
}

/** The answer to an apply_worker_changes call: each file applied or why not, and what was left. */
function applicationSummary(group: ApplicationGroup): string {
  const applied = group.results.filter(r => !r.outcome.startsWith("ERROR:"));
  const failed = group.results.filter(r => r.outcome.startsWith("ERROR:"));
  const lines = [`Worker ${group.worker}: applied ${applied.length} of ${group.results.length} file${group.results.length === 1 ? "" : "s"} to the workspace.`];
  for (const r of applied) lines.push(`- ${r.path}: applied.`);
  for (const r of failed) lines.push(`- ${r.path}: not applied: ${r.outcome.slice("ERROR: ".length)}`);
  for (const note of group.notes) lines.push(`- ${note}`);
  if (group.results.length === 0 && group.notes.length === 0) lines.push("Nothing to apply.");
  return lines.join("\n");
}
