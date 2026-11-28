import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { reverseUnifiedDiff } from "@comu/diff-engine";
import { resolveAndVerifyPath } from "@comu/tool-filesystem";
import type { Session, Turn, TurnChange, UndoneFile } from "@comu/session-store";

/**
 * Undoing a turn: putting every file it changed back as it was before it.
 *
 * The session keeps each file's diff and hashes, not its earlier content (credentials are redacted
 * from what it keeps, and file content stays out of the app data directory). So a file is rebuilt by
 * reversing the turn's diff against the file as the turn left it, and only written if two hashes
 * prove it:
 *
 *   before: the file on disk still has the hash the turn left it with, so nothing (a person, a
 *           later turn) has changed it since, and the reverse applies to exactly the text it was
 *           made from;
 *   after:  the rebuilt content has the hash the file had before the turn.
 *
 * A file the turn created is deleted, and only a file the checkpoint says did not exist before:
 * an undo never deletes a file that was there before the turn.
 *
 * All or nothing. If any file cannot be undone, nothing is written and every reason is reported.
 */

export type UndoRefusal = "NOTHING_TO_UNDO" | "UNKNOWN_TURN" | "ALREADY_UNDONE" | "NO_CHANGES" | "NOT_RESTORABLE";

export interface UndoFilePlan {
  path: string;
  /** restore: rebuild the earlier content. delete: the turn created it. none: already as it was. */
  action: "restore" | "delete" | "none";
  ok: boolean;
  /** Why this file cannot be undone, in a sentence a person can act on. */
  reason?: string;
}

/** The plan with what executing it needs. Content never leaves the runtime. */
interface ExecutableFile extends UndoFilePlan {
  content?: string;
  /** The hash the file must still have when it is written: the turn's result. */
  expectHash?: string;
}

export interface UndoPlan {
  ok: boolean;
  code?: UndoRefusal;
  reason?: string;
  taskId?: string;
  userMessage?: string;
  files: ExecutableFile[];
}

const REDACTED = "[redacted credential]";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** The turn to undo: the one named, or the most recent turn that changed files and is not undone. */
function chooseTurn(session: Session, taskId?: string): { turn?: Turn; code?: UndoRefusal; reason?: string } {
  if (taskId) {
    const turn = session.turns.find(t => t.taskId === taskId);
    if (!turn) return { code: "UNKNOWN_TURN", reason: "That turn is not in this workspace's session." };
    if (turn.undone) return { code: "ALREADY_UNDONE", reason: "That turn has already been undone." };
    if (turn.changes.length === 0) return { code: "NO_CHANGES", reason: "That turn did not change any files, so there is nothing to undo." };
    return { turn };
  }
  const turn = [...session.turns].reverse().find(t => t.changes.length > 0 && !t.undone);
  return turn ? { turn } : { code: "NOTHING_TO_UNDO", reason: "No turn in this session has changes left to undo." };
}

function readWorkspaceFile(workspaceRoot: string, relative: string): { exists: boolean; content?: string; error?: string } {
  let absolute: string;
  try {
    absolute = resolveAndVerifyPath(relative, workspaceRoot);
  } catch (e: any) {
    return { exists: false, error: e?.message || "outside the workspace" };
  }
  if (!existsSync(absolute)) return { exists: false };
  if (!statSync(absolute).isFile()) return { exists: true, error: "it is no longer a file" };
  return { exists: true, content: readFileSync(absolute, "utf8") };
}

export function planUndo(session: Session, workspaceRoot: string, taskId?: string): UndoPlan {
  const chosen = chooseTurn(session, taskId);
  if (!chosen.turn) return { ok: false, code: chosen.code, reason: chosen.reason, taskId, files: [] };
  const turn = chosen.turn;
  const later = session.turns.slice(session.turns.indexOf(turn) + 1).filter(t => !t.undone);

  const files = turn.changes.map(change => planFile(change, turn, later, workspaceRoot));
  const ok = files.every(f => f.ok);
  return {
    ok,
    ...(ok ? {} : { code: "NOT_RESTORABLE" as const, reason: summariseRefusal(files) }),
    taskId: turn.taskId,
    userMessage: turn.userMessage,
    files
  };
}

function planFile(change: TurnChange, turn: Turn, later: Turn[], workspaceRoot: string): ExecutableFile {
  const refuse = (reason: string, action: UndoFilePlan["action"] = "restore"): ExecutableFile => ({ path: change.path, action, ok: false, reason });

  const laterTurn = later.find(t => t.changes.some(c => c.path === change.path));
  if (laterTurn) {
    return refuse(`a later request changed it again (${JSON.stringify(laterTurn.userMessage.slice(0, 60))}); undo that one first`);
  }

  const checkpoint = turn.checkpoint?.find(e => e.path === change.path);
  if (checkpoint?.unreadable) return refuse("it was too large to read before the turn, so its earlier content was never recorded");
  // The checkpoint is the authority on whether the file existed; the operation is not (write_file
  // to a new path records MODIFY with no original).
  const existedBefore = checkpoint ? checkpoint.existed : change.operation === "CREATE" ? false : change.originalHash ? true : undefined;
  if (existedBefore === undefined) return refuse("COMU has no record of whether it existed before the turn");
  const action: UndoFilePlan["action"] = existedBefore ? "restore" : "delete";

  if (!change.newHash) return refuse("the turn did not record what it left the file as", action);

  const current = readWorkspaceFile(workspaceRoot, change.path);
  if (current.error) return refuse(current.error, action);
  if (!current.exists) {
    return existedBefore
      ? refuse("it has been deleted since the turn", action)
      : { path: change.path, action: "none", ok: true };
  }
  if (sha256(current.content!) !== change.newHash) {
    return refuse("it has changed since the turn, by hand or by another tool; undoing would discard that", action);
  }
  if (!existedBefore) return { path: change.path, action: "delete", ok: true, expectHash: change.newHash };

  const originalHash = change.originalHash ?? checkpoint?.hash;
  if (!originalHash) return refuse("COMU has no record of its content before the turn");
  if (change.diffTruncated || !change.diff) {
    return refuse("its change was too large to keep in full in the session, so it cannot be rebuilt exactly");
  }
  if (change.diff.includes(REDACTED)) {
    return refuse("its change contained something shaped like a credential, which the session does not keep, so it cannot be rebuilt exactly");
  }
  const restored = reverseUnifiedDiff(change.diff, current.content!);
  if (restored === undefined) return refuse("its recorded change no longer applies to the file");
  if (sha256(restored) !== originalHash) return refuse("rebuilding it did not reproduce its earlier content exactly");
  return { path: change.path, action: "restore", ok: true, content: restored, expectHash: change.newHash };
}

function summariseRefusal(files: UndoFilePlan[]): string {
  const blocked = files.filter(f => !f.ok);
  const first = blocked[0];
  const more = blocked.length > 1 ? ` (and ${blocked.length - 1} more file${blocked.length > 2 ? "s" : ""})` : "";
  return `This turn cannot be undone: ${first.path}: ${first.reason}${more}. Nothing was changed.`;
}

/** The plan without file content, for a caller to show. */
export function describePlan(plan: UndoPlan) {
  return {
    ok: plan.ok,
    ...(plan.code ? { code: plan.code } : {}),
    ...(plan.reason ? { reason: plan.reason } : {}),
    ...(plan.taskId ? { taskId: plan.taskId } : {}),
    ...(plan.userMessage !== undefined ? { userMessage: plan.userMessage } : {}),
    files: plan.files.map(({ path, action, ok, reason }) => ({ path, action, ok, ...(reason ? { reason } : {}) }))
  };
}

export class UndoExecutionError extends Error {
  constructor(message: string, public readonly rolledBack: boolean) {
    super(message);
    this.name = "UndoExecutionError";
  }
}

/**
 * Carries out a plan that is ok. Every file is checked again first, immediately before any write,
 * so a change made since planning still stops the undo. If a write fails part-way, the files already
 * written are put back as the turn left them.
 */
export function executeUndo(workspaceRoot: string, plan: UndoPlan): UndoneFile[] {
  if (!plan.ok) throw new UndoExecutionError(plan.reason ?? "The undo plan is not executable.", true);

  const steps = plan.files.map(file => {
    const absolute = resolveAndVerifyPath(file.path, workspaceRoot);
    if (file.action === "none") return { file, absolute, before: undefined as string | undefined };
    const now = readWorkspaceFile(workspaceRoot, file.path);
    if (!now.exists || now.content === undefined || sha256(now.content) !== file.expectHash) {
      throw new UndoExecutionError(`${file.path} changed while the undo was being prepared. Nothing was changed.`, true);
    }
    return { file, absolute, before: now.content };
  });

  const done: typeof steps = [];
  try {
    for (const step of steps) {
      if (step.file.action === "restore") writeFileSync(step.absolute, step.file.content!, "utf8");
      else if (step.file.action === "delete") unlinkSync(step.absolute);
      done.push(step);
    }
  } catch (e: any) {
    let rolledBack = true;
    for (const step of done.reverse()) {
      try {
        if (step.before !== undefined) writeFileSync(step.absolute, step.before, "utf8");
      } catch {
        rolledBack = false;
      }
    }
    throw new UndoExecutionError(
      `Undo failed while writing: ${e?.message || e}. ${rolledBack ? "Every file was put back as the turn left it." : "Some files could not be put back; check the working tree."}`,
      rolledBack
    );
  }

  return steps.map(({ file }) => ({
    path: file.path,
    action: file.action === "restore" ? "restored" : file.action === "delete" ? "deleted" : "absent"
  }));
}
