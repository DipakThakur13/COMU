import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ApprovalPayload, TaskPlan } from "@comu/protocol";

/**
 * COMU's events and questions in the Agent Client Protocol's terms (version 1), and the editor's
 * prompts in COMU's. Pure: what crosses the wire is decided here and tested here; the agent only
 * moves it.
 *
 * Paths: ACP wants absolute paths; COMU's events carry workspace-relative ones.
 */

export type ToolKind = "read" | "edit" | "delete" | "move" | "search" | "execute" | "think" | "fetch" | "switch_mode" | "other";
export type ToolCallStatus = "pending" | "in_progress" | "completed" | "failed";

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string; uri?: string | null }
  | { type: "audio"; data: string; mimeType: string }
  | { type: "resource_link"; uri: string; name: string; title?: string | null; description?: string | null; mimeType?: string | null }
  | { type: "resource"; resource: { uri: string; text?: string; blob?: string; mimeType?: string | null } };

export type ToolCallContent =
  | { type: "content"; content: { type: "text"; text: string } }
  | { type: "diff"; path: string; oldText?: string | null; newText: string };

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

const KINDS: Record<string, ToolKind> = {
  read_file: "read",
  list_directory: "read",
  get_workspace_tree: "read",
  list_symbols: "read",
  git_status: "read",
  git_diff: "read",
  search_text: "search",
  find_files: "search",
  edit_file: "edit",
  write_file: "edit",
  create_file: "edit",
  apply_worker_changes: "edit",
  execute_command: "execute",
  run_tests: "execute",
  run_typecheck: "execute",
  run_lint: "execute",
  git_stage_files: "execute",
  git_commit: "execute",
  git_create_branch: "execute",
  git_push: "execute",
  delegate_subtask: "think",
  web_docs: "fetch"
};

export function toolKind(tool: string): ToolKind {
  return KINDS[tool] ?? "other";
}

/** The tools whose target is a file or folder in the workspace. */
const FILE_TOOLS = new Set(["read_file", "list_directory", "list_symbols", "edit_file", "write_file", "create_file"]);

/** A tool call's title as the panel would say it: "Read src/a.ts", "Run npm test". */
export function toolTitle(tool: string, target?: string): string {
  const t = target ? ` ${target}` : "";
  switch (tool) {
    case "read_file":
      return `Read${t}`;
    case "list_directory":
    case "get_workspace_tree":
      return target ? `List ${target}` : "List the workspace";
    case "list_symbols":
      return `Outline${t}`;
    case "search_text":
      return target ? `Search "${target}"` : "Search";
    case "find_files":
      return target ? `Find ${target}` : "Find files";
    case "edit_file":
      return `Edit${t}`;
    case "write_file":
    case "create_file":
      return `Write${t}`;
    case "execute_command":
      return target ? `Run ${target}` : "Run a command";
    case "run_tests":
      return "Run the tests";
    case "run_typecheck":
      return "Typecheck";
    case "run_lint":
      return "Lint";
    case "delegate_subtask":
      return target ? `Worker: ${target}` : "Start a worker";
    case "apply_worker_changes":
      return "Apply a worker's changes";
    case "web_docs":
      return target ? `Read docs: ${target}` : "Read documentation";
    default:
      if (tool.startsWith("git_")) return `Git ${tool.slice(4).replace(/_/g, " ")}${t}`;
      if (tool.startsWith("mcp__")) {
        const [, server, name] = tool.split("__");
        return `${name ?? tool} (${server})${t}`;
      }
      return `${tool.replace(/_/g, " ")}${t}`;
  }
}

/** The file a tool call is about, absolute, for the editor to follow. */
export function toolLocations(tool: string, target: string | undefined, cwd: string): Array<{ path: string }> {
  if (!target || !FILE_TOOLS.has(tool)) return [];
  return [{ path: path.resolve(cwd, target) }];
}

const PLAN_STATUS: Record<string, "pending" | "in_progress" | "completed"> = {
  PENDING: "pending",
  RUNNING: "in_progress",
  BLOCKED: "pending",
  COMPLETED: "completed",
  FAILED: "completed",
  SKIPPED: "completed"
};

/** COMU's plan as ACP plan entries. A step that failed or was skipped is no longer pending. */
export function planEntries(plan: TaskPlan): Array<{ content: string; priority: "high" | "medium" | "low"; status: "pending" | "in_progress" | "completed" }> {
  return (plan.steps ?? []).map(step => ({
    content: step.title || step.description || step.id,
    priority: "medium" as const,
    status: PLAN_STATUS[String(step.status)] ?? "pending"
  }));
}

/**
 * The editor's prompt as the text COMU's task starts from. A file the person attached by
 * reference is named so the agent reads it; one attached with its content is quoted, since that
 * content may be an unsaved buffer. Images and audio cannot be read, and the prompt says so
 * rather than dropping them silently.
 */
export function promptText(blocks: ContentBlock[], cwd: string): string {
  const parts: string[] = [];
  for (const block of blocks ?? []) {
    switch (block.type) {
      case "text":
        parts.push(block.text);
        break;
      case "resource_link":
        parts.push(`(Attached: ${displayPath(block.uri, cwd)})`);
        break;
      case "resource": {
        const where = displayPath(block.resource.uri, cwd);
        if (typeof block.resource.text === "string") parts.push(`Attached ${where}, as the editor has it:\n\`\`\`\n${block.resource.text}\n\`\`\``);
        else parts.push(`(Attached ${where}, which is not text.)`);
        break;
      }
      case "image":
      case "audio":
        parts.push(`(An ${block.type} was attached; COMU cannot read ${block.type === "image" ? "images" : "audio"}.)`);
        break;
    }
  }
  return parts.join("\n\n").trim();
}

/** A file URI or path, relative to the workspace when it is inside it. */
export function displayPath(uri: string, cwd: string): string {
  let file = uri;
  if (uri.startsWith("file://")) {
    try {
      file = fileURLToPath(uri);
    } catch {
      return uri;
    }
  }
  if (!path.isAbsolute(file)) return file;
  const rel = path.relative(cwd, file);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.split(path.sep).join("/") : file;
}

/**
 * The answers an approval offers, as ACP permission options.
 *
 * Yes, the narrow "don't ask again" grants, and No. The broadest grants (every write) are left
 * out: COMU asks a second time before granting one, and a permission prompt has no second time.
 */
export function permissionOptions(payload: ApprovalPayload | undefined): PermissionOption[] {
  const options: PermissionOption[] = [{ optionId: "approve", name: "Yes", kind: "allow_once" }];
  for (const scope of payload?.scopes ?? []) {
    if (scope.key === "writes:*" || scope.key === "dir:/") continue;
    options.push({ optionId: `scope:${scope.key}`, name: scopeName(scope.key), kind: "allow_always" });
  }
  options.push({ optionId: "deny", name: "No", kind: "reject_once" });
  return options;
}

function scopeName(key: string): string {
  if (key.startsWith("file:")) return "Yes, and don't ask again for this file";
  if (key.startsWith("dir:")) return `Yes, and don't ask again for ${key.slice(4)}`;
  if (key.startsWith("cmd-outside:")) return "Yes, and don't ask again for this command outside the sandbox";
  if (key.startsWith("cmd:")) return "Yes, and don't ask again for this command";
  if (key.startsWith("tool:")) return "Yes, and don't ask again for this tool";
  return `Yes, and don't ask again (${key})`;
}

/** The editor's chosen option as COMU's answer to the approval. */
export function approvalResponse(outcome: { outcome: string; optionId?: string } | undefined):
  | { type: "APPROVE" }
  | { type: "APPROVE_SESSION"; scopeKey: string }
  | { type: "DENY" } {
  if (outcome?.outcome !== "selected" || !outcome.optionId) return { type: "DENY" };
  if (outcome.optionId === "approve") return { type: "APPROVE" };
  if (outcome.optionId.startsWith("scope:")) return { type: "APPROVE_SESSION", scopeKey: outcome.optionId.slice(6) };
  return { type: "DENY" };
}

/**
 * What an approval is about, for the editor to show: a file as before-and-after (the editor draws
 * the diff), or the diff itself as text when the before-and-after cannot be had (a diff cut short,
 * or a file that changed since), or the exact command.
 */
export function approvalContent(
  payload: ApprovalPayload | undefined,
  cwd: string,
  before: string | undefined,
  apply: (diff: string, content: string) => string | undefined
): ToolCallContent[] {
  if (!payload) return [];
  const file = payload.file;
  if (file) {
    const abs = path.resolve(cwd, file.path);
    if (file.operation === "CREATE" && typeof file.content === "string" && !file.truncated) {
      return [{ type: "diff", path: abs, oldText: null, newText: file.content }];
    }
    const after = before !== undefined && !file.truncated ? apply(file.diff, before) : undefined;
    if (before !== undefined && after !== undefined) return [{ type: "diff", path: abs, oldText: before, newText: after }];
    return [{ type: "content", content: { type: "text", text: `\`\`\`diff\n${file.diff}\n\`\`\`` } }];
  }
  if (payload.command) {
    const c = payload.command;
    const where = c.outsideSandbox ? "\nOutside the sandbox: it can read and change anything your account can, and reach the network." : c.sandbox ? "\nIn the sandbox: only the workspace is writable." : "";
    return [{ type: "content", content: { type: "text", text: `\`\`\`\n${c.shell ?? [c.executable, ...c.args].join(" ")}\n\`\`\`\nin ${c.cwd}${where}` } }];
  }
  return [{ type: "content", content: { type: "text", text: payload.summary } }];
}

/** A failed tool call's reason, from its result. */
export function toolError(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined;
  const error = (result as { error?: unknown }).error;
  if (error) return typeof error === "string" ? error : String(error);
  const exit = (result as { exitCode?: unknown }).exitCode;
  if (typeof exit === "number" && exit !== 0) {
    const r = result as { stderr?: unknown; stdout?: unknown };
    const last = [r.stderr, r.stdout]
      .map(s => (typeof s === "string" ? s.trim().split(/\r?\n/).filter(Boolean).pop() : undefined))
      .find(Boolean);
    return `exit ${exit}${last ? `: ${last}` : ""}`;
  }
  return undefined;
}
