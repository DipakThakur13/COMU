import { isAbsolute, posix, relative } from "node:path";
import type { ReportedDiagnostic, WorkspaceDiagnosticsReport } from "@comu/protocol";
import type { DiagnosticsSource } from "@comu/agent-core";

/**
 * The editor's diagnostics, as the extension reports them, waited on by the tasks that need them.
 *
 * The runtime cannot run VS Code's language services; the extension can read what they report. It
 * pushes diagnostics here as they change (POST /v1/workspace/diagnostics), and when a task changes
 * a file it opens that file so its language service analyses it. A task that has just written a
 * file waits, briefly, for a report about exactly the content it wrote:
 *
 *  - Only a report whose contentHash is the hash of what was written counts. Diagnostics of the
 *    file as it was a moment ago are worse than none: they describe code that no longer exists.
 *  - Once one arrives, a short quiet period lets the rest arrive: TypeScript publishes syntax
 *    errors and semantic errors in separate passes, and the first alone would read as "fine".
 *  - Nothing waits for a workspace no extension has reported for. A benchmark, a CLI run, a test:
 *    none of them has an editor, and none of them should pay for one.
 */

interface FileState {
  at: number;
  contentHash?: string;
  diagnostics: ReportedDiagnostic[];
}

export interface DiagnosticsHubOptions {
  /** How long a task waits for the first report about what it wrote. */
  firstReportTimeoutMs?: number;
  /** How long it then waits for the reports to stop changing. */
  settleMs?: number;
}

/** Bounds on what one report may carry, so a misbehaving client cannot fill the runtime's memory. */
const MAX_FILES_PER_REPORT = 500;
const MAX_DIAGNOSTICS_PER_FILE = 100;
const MAX_MESSAGE_CHARS = 1000;

export class DiagnosticsHub {
  private readonly workspaces = new Map<string, Map<string, FileState>>();
  private readonly listeners = new Set<(root: string, path: string) => void>();
  private readonly firstReportTimeoutMs: number;
  private readonly settleMs: number;

  constructor(options: DiagnosticsHubOptions = {}) {
    this.firstReportTimeoutMs = options.firstReportTimeoutMs ?? 4000;
    this.settleMs = options.settleMs ?? 400;
  }

  /** Whether an editor has reported for this workspace, and so will answer for its files. */
  isLive(root: string): boolean {
    return this.workspaces.has(root);
  }

  report(root: string, files: WorkspaceDiagnosticsReport["files"]): void {
    let workspace = this.workspaces.get(root);
    if (!workspace) {
      workspace = new Map();
      this.workspaces.set(root, workspace);
    }
    const now = Date.now();
    for (const file of files.slice(0, MAX_FILES_PER_REPORT)) {
      const path = normalisePath(root, file.path);
      if (!path) continue;
      workspace.set(path, {
        at: now,
        ...(file.contentHash ? { contentHash: file.contentHash } : {}),
        diagnostics: sanitise(file.diagnostics)
      });
      for (const listener of this.listeners) listener(root, path);
    }
  }

  /** The source a task in this workspace reads, or undefined when no editor is reporting for it. */
  sourceFor(root: string): DiagnosticsSource | undefined {
    if (!this.isLive(root)) return undefined;
    return {
      current: path => this.workspaces.get(root)?.get(normalisePath(root, path))?.diagnostics,
      afterWrite: (path, contentHash, signal) => this.waitFor(root, normalisePath(root, path), contentHash, signal)
    };
  }

  private waitFor(root: string, path: string, contentHash: string | undefined, signal?: AbortSignal): Promise<ReportedDiagnostic[] | undefined> {
    // Without the hash of what was written there is no way to tell a fresh report from a stale one.
    if (!contentHash || !path || signal?.aborted) return Promise.resolve(undefined);

    return new Promise(resolve => {
      let latest: ReportedDiagnostic[] | undefined;
      let settle: ReturnType<typeof setTimeout> | undefined;
      const finish = () => {
        clearTimeout(deadline);
        if (settle) clearTimeout(settle);
        this.listeners.delete(listener);
        signal?.removeEventListener("abort", onAbort);
        resolve(latest);
      };
      const check = () => {
        const state = this.workspaces.get(root)?.get(path);
        if (!state || state.contentHash !== contentHash) return;
        latest = state.diagnostics;
        if (settle) clearTimeout(settle);
        settle = setTimeout(finish, this.settleMs);
      };
      const listener = (r: string, p: string) => {
        if (r === root && p === path) check();
      };
      const onAbort = () => {
        latest = undefined;
        finish();
      };
      const deadline = setTimeout(finish, this.firstReportTimeoutMs);
      this.listeners.add(listener);
      signal?.addEventListener("abort", onAbort, { once: true });
      // A report about this exact content may already be here.
      check();
    });
  }
}

/** Workspace-relative, forward slashes, no leading "./": the key both sides agree on. */
export function normalisePath(root: string, raw: string): string {
  if (typeof raw !== "string" || !raw.trim()) return "";
  const p = raw.trim();
  const rel = isAbsolute(p) ? relative(root, p) : p;
  const normal = posix.normalize(rel.split("\\").join("/")).replace(/^\.\//, "");
  return normal.startsWith("../") || normal === ".." ? "" : normal;
}

function sanitise(list: unknown): ReportedDiagnostic[] {
  if (!Array.isArray(list)) return [];
  const out: ReportedDiagnostic[] = [];
  for (const d of list.slice(0, MAX_DIAGNOSTICS_PER_FILE)) {
    if (!d || (d.severity !== "error" && d.severity !== "warning") || typeof d.message !== "string") continue;
    out.push({
      severity: d.severity,
      message: d.message.slice(0, MAX_MESSAGE_CHARS),
      line: Number.isFinite(d.line) && d.line > 0 ? Math.floor(d.line) : 1,
      column: Number.isFinite(d.column) && d.column > 0 ? Math.floor(d.column) : 1,
      ...(typeof d.source === "string" && d.source ? { source: d.source.slice(0, 40) } : {}),
      ...(typeof d.code === "string" || typeof d.code === "number" ? { code: String(d.code).slice(0, 40) } : {})
    });
  }
  return out;
}
