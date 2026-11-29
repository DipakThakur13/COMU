import { promises as fs } from "node:fs";
import path from "node:path";
import type { SubagentResult, SubagentType } from "@comu/protocol";
import type { ToolDefinition } from "@comu/model-core";
import { rebaseChange } from "@comu/diff-engine";
import type { StoredProposal } from "./subagent_manager.js";

/**
 * The lead agent's side of workers: the tools it is offered, what it reads back, and how an
 * implementation worker's proposal reaches the workspace.
 *
 * A proposal is applied by turning each of its files into an ordinary write_file or create_file
 * call that goes down the lead agent's own write path: the approval card (with the real diff), the
 * checkpoint that makes it undoable, the change record, the editor's diagnostics. Nothing about a
 * worker's change skips anything a change of the lead agent's own would go through.
 */

/** Diffs of a proposal shown to the lead agent are cut to this, in total. */
const MAX_PROPOSAL_DIFF_CHARS = 12_000;
const MAX_SUMMARY_CHARS = 6_000;

export function delegateToolDefinition(allowedTypes: SubagentType[]): ToolDefinition {
  const describe: Record<SubagentType, string> = {
    RESEARCH: "RESEARCH reads and searches to answer a question",
    VERIFICATION: "VERIFICATION runs the project's checks and reports what failed",
    IMPLEMENTATION:
      "IMPLEMENTATION makes a change in a private copy of the workspace and returns it as a proposal: nothing reaches the workspace until you apply it with apply_worker_changes"
  };
  return {
    name: "delegate_subtask",
    description: [
      "Hands a self-contained piece of work to a supervised worker agent and returns its report.",
      `Types: ${allowedTypes.map(t => describe[t]).join("; ")}.`,
      "Workers run in parallel: call this several times in one response for independent pieces (up to 4 run at once), such as researching three modules, or changing separate files. Give each a complete, specific goal: a worker sees only its goal and the repository, not this conversation."
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: allowedTypes, description: "The kind of worker" },
        goal: { type: "string", description: "What the worker should do or find out, completely: it knows nothing else about the task" },
        ...(allowedTypes.includes("IMPLEMENTATION")
          ? {
              paths: {
                type: "array",
                items: { type: "string" },
                description: "IMPLEMENTATION only: the files or folders it may change. Give each parallel worker different paths so their proposals do not overlap."
              }
            }
          : {})
      },
      required: ["type", "goal"]
    }
  };
}

export const APPLY_WORKER_CHANGES: ToolDefinition = {
  name: "apply_worker_changes",
  description:
    "Applies an IMPLEMENTATION worker's proposed changes to the workspace, each file as a normal change (approved, recorded and undoable like your own edits). A file changed since the worker started is merged when the edits do not overlap, and reported as a conflict when they do. Review the proposal first; apply only what is right, or nothing.",
  inputSchema: {
    type: "object",
    properties: {
      worker: { type: "string", description: "The worker's id (subagentId) from delegate_subtask's result" },
      paths: { type: "array", items: { type: "string" }, description: "Only these files of the proposal (default: all of them)" }
    },
    required: ["worker"]
  }
};

/** A worker's result as the lead agent reads it: JSON, with a proposal's diffs and what to do next. */
export function workerResultForModel(result: SubagentResult): string {
  const out: Record<string, unknown> = {
    subagentId: result.subagentId,
    type: result.type,
    status: result.status,
    summary: clip(result.summary, MAX_SUMMARY_CHARS),
    usage: result.usage,
    ...(result.error ? { error: result.error } : {})
  };
  if (result.proposal && result.proposal.files.length > 0) {
    let budget = MAX_PROPOSAL_DIFF_CHARS;
    out.proposal = {
      applied: false,
      files: result.proposal.files.map(f => {
        const diff = budget > 0 ? clip(f.diff, budget) : "(diff not shown: read the proposal by applying a single path, or ask the worker for less)";
        budget -= f.diff.length;
        return { path: f.path, operation: f.operation, additions: f.additions, deletions: f.deletions, diff };
      }),
      next: `Not yet in the workspace. Review the diffs; to apply them call apply_worker_changes with worker "${result.subagentId}" (and paths for only some files). To discard them, do nothing.`
    };
  }
  return JSON.stringify(out);
}

export interface PlannedApplication {
  /** The writes to make, in order, as ordinary tool calls. */
  calls: Array<{ id: string; name: "write_file" | "create_file"; arguments: { path: string; content: string } }>;
  /** What will not be applied, and why: unknown worker, conflicts, files already as proposed. */
  notes: string[];
}

/**
 * Turns "apply worker X's proposal" into the writes to make. Each proposed file is compared with the
 * file in the workspace now: unchanged since the worker started, it gets the proposal; changed, the
 * worker's edits are carried onto it if they do not overlap; otherwise it is a conflict and left
 * alone. Nothing is written here.
 */
export async function planApplication(
  proposal: StoredProposal | undefined,
  args: { worker?: unknown; paths?: unknown },
  workspaceRoot: string,
  callId: string
): Promise<PlannedApplication> {
  const notes: string[] = [];
  const calls: PlannedApplication["calls"] = [];
  if (!proposal) {
    notes.push(`No proposal from worker "${String(args.worker ?? "")}" in this task: use the subagentId from an IMPLEMENTATION worker's result.`);
    return { calls, notes };
  }
  const wanted = Array.isArray(args.paths) ? new Set(args.paths.filter((p): p is string => typeof p === "string").map(p => p.replace(/\\/g, "/").replace(/^\.\//, ""))) : undefined;
  if (wanted) {
    for (const p of wanted) if (!proposal.files.some(f => f.path === p)) notes.push(`${p}: not in this proposal.`);
  }
  let n = 0;
  for (const file of proposal.files) {
    if (wanted && !wanted.has(file.path)) continue;
    const full = path.join(workspaceRoot, file.path);
    let current: string | undefined;
    try {
      current = await fs.readFile(full, "utf8");
    } catch {
      current = undefined;
    }
    let content: string | undefined;
    if (file.base === undefined) {
      if (current === undefined) content = file.content;
      else if (current === file.content) notes.push(`${file.path}: already as proposed.`);
      else notes.push(`${file.path}: CONFLICT: the worker created it, but a different file by that name exists now. Read both and decide.`);
    } else if (current === undefined) {
      notes.push(`${file.path}: CONFLICT: the file is gone since the worker started.`);
    } else if (current === file.content) {
      notes.push(`${file.path}: already as proposed.`);
    } else {
      content = rebaseChange(file.base, file.content, current);
      if (content === undefined) {
        notes.push(`${file.path}: CONFLICT: it changed since the worker started, in the lines the worker changed. Read it and make the worker's change by hand if it still applies.`);
      } else if (current !== file.base) {
        notes.push(`${file.path}: changed since the worker started; the worker's edits were carried onto it.`);
      }
    }
    if (content !== undefined) {
      n++;
      calls.push({ id: `${callId}:${n}`, name: file.base === undefined ? "create_file" : "write_file", arguments: { path: file.path, content } });
    }
  }
  return { calls, notes };
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n[cut to ${max} characters]` : text;
}
