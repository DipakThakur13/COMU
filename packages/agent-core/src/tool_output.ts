/**
 * What a tool's result looks like to the model.
 *
 * The tools return structured results, which the interface renders and the event log keeps. The
 * model used to receive the same structures as JSON: a file came back as one escaped string with
 * `\n` for every line break and no line numbers, wrapped in a hash, a size and a line count. A model
 * has to un-escape that before it can copy text into an edit, and every byte of it was sent again on
 * every later request. Agents that code well (OpenCode, Codex, Claude Code) answer in text a person
 * would read: numbered lines, `path:line: text` matches, a command's exit code and the end of its
 * output. This is that text. The structured result is untouched; only the model's copy changes.
 */

/** Longest command output, in characters, a model gets back; the end is kept, where errors are. */
export const MAX_COMMAND_OUTPUT = 16_000;
/** Longest line shown from a file; minified files would otherwise flood the context. */
const MAX_LINE = 2000;
/** Most search matches listed. */
const MAX_MATCHES = 200;
/** Most files listed by find or list. */
const MAX_FILES = 500;
/** Anything else, as JSON, is cut here. */
const MAX_OTHER = 20_000;

export interface ToolOutputContext {
  /** The file as it was before a write, and after it: lets an edit's answer show the lines it changed. */
  before?: string;
  after?: string;
}

export function formatToolResult(tool: string, args: any, result: unknown, context: ToolOutputContext = {}): string {
  if (typeof result === "string") return result;
  const r = (result ?? {}) as Record<string, any>;
  switch (tool) {
    case "read_file":
      if (typeof r.content === "string") return formatRead(String(args?.path ?? r.path ?? ""), r);
      break;
    case "list_directory":
      if (Array.isArray(result)) return formatListing(result as Array<{ name: string; isDirectory?: boolean }>);
      break;
    case "get_workspace_tree":
      if (typeof r.tree === "string") return r.truncated ? `${r.tree}\n(tree truncated)` : r.tree;
      break;
    case "find_files":
      if (Array.isArray(r.files)) return formatFiles(r.files as string[], !!r.truncated);
      break;
    case "search_text":
      if (Array.isArray(r.matches)) return formatMatches(r.matches, !!r.truncated);
      break;
    case "edit_file":
      if (r.success) return formatEdit(String(args?.path ?? ""), r, context);
      break;
    case "write_file":
    case "create_file":
      if (r.success !== false) return formatWrite(tool, String(args?.path ?? ""), args?.content, context);
      break;
    case "execute_command":
      if ("exitCode" in r || "stdout" in r) return formatCommand(r);
      break;
  }
  const json = JSON.stringify(result);
  return json.length > MAX_OTHER ? `${json.slice(0, MAX_OTHER)}… (${json.length - MAX_OTHER} more characters)` : json;
}

function formatRead(path: string, r: Record<string, any>): string {
  const lines = String(r.content).split(/\r?\n/);
  const first = typeof r.startLine === "number" && r.startLine > 0 ? r.startLine : 1;
  const total = typeof r.lineCount === "number" ? r.lineCount : lines.length;
  const body = lines.map((line, i) => `${first + i}: ${line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)}… (line cut)` : line}`).join("\n");
  const last = first + lines.length - 1;
  if (first === 1 && last >= total) return `${body}\n(end of ${path}, ${total} line${total === 1 ? "" : "s"})`;
  const more = last < total ? `; read from startLine ${last + 1} for more` : "";
  return `${body}\n(lines ${first}-${last} of ${total} in ${path}${more})`;
}

function formatListing(entries: Array<{ name: string; isDirectory?: boolean }>): string {
  if (entries.length === 0) return "(empty folder)";
  const names = entries.map(e => (e.isDirectory ? `${e.name}/` : e.name)).sort();
  return names.slice(0, MAX_FILES).join("\n") + (names.length > MAX_FILES ? `\n(${names.length - MAX_FILES} more)` : "");
}

function formatFiles(files: string[], truncated: boolean): string {
  if (files.length === 0) return "No files match.";
  const shown = files.slice(0, MAX_FILES).join("\n");
  return files.length > MAX_FILES || truncated ? `${shown}\n(more files match; narrow the pattern)` : shown;
}

function formatMatches(matches: Array<{ path?: string; file?: string; line?: number; preview?: string; lineContent?: string; text?: string }>, truncated: boolean): string {
  if (matches.length === 0) return "No matches.";
  const lines = matches.slice(0, MAX_MATCHES).map(m => {
    const text = String(m.preview ?? m.lineContent ?? m.text ?? "").replace(/\r?\n$/, "");
    return `${m.path ?? m.file ?? "?"}:${m.line ?? "?"}: ${text.length > 300 ? `${text.slice(0, 300)}…` : text}`;
  });
  const note = matches.length > MAX_MATCHES || truncated ? `\n(more matches; narrow the search with path or include)` : "";
  return `${matches.length}${truncated ? "+" : ""} match${matches.length === 1 ? "" : "es"}:\n${lines.join("\n")}${note}`;
}

/** The lines an edit changed, with a little context, numbered as read_file numbers them. */
export function changedRegion(before: string, after: string, context = 3, maxLines = 40): string | undefined {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  if (start === a.length && start === b.length) return undefined;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }
  const from = Math.max(0, start - context);
  const to = Math.min(b.length - 1, endB + context);
  const shown = b.slice(from, to + 1).map((line, i) => `${from + i + 1}: ${line}`);
  if (shown.length > maxLines) return `${shown.slice(0, maxLines).join("\n")}\n(… ${shown.length - maxLines} more changed lines)`;
  return shown.join("\n");
}

function formatEdit(path: string, r: Record<string, any>, context: ToolOutputContext): string {
  const n = typeof r.replacements === "number" ? r.replacements : 1;
  const adapted = Array.isArray(r.matchedBy) && r.matchedBy.some((m: string) => m !== "exact") ? " (oldText matched after allowing for whitespace or indentation differences; check the result)" : "";
  const head = `Edited ${path}: ${n} replacement${n === 1 ? "" : "s"}${adapted}.`;
  if (context.before === undefined || context.after === undefined) return head;
  const region = changedRegion(context.before, context.after);
  return region ? `${head} The changed lines now read:\n${region}` : head;
}

function formatWrite(tool: string, path: string, content: unknown, context: ToolOutputContext): string {
  const text = typeof content === "string" ? content : context.after ?? "";
  // A final newline ends the last line; it does not start another.
  const lines = text === "" ? 0 : text.replace(/\r?\n$/, "").split(/\r?\n/).length;
  const verb = context.before === undefined ? "Created" : "Wrote";
  return `${verb} ${path} (${lines} line${lines === 1 ? "" : "s"}).`;
}

function formatCommand(r: Record<string, any>): string {
  const out = `${r.stdout ?? ""}${r.stderr ? `${r.stdout ? "\n" : ""}${r.stderr}` : ""}`.replace(/\s+$/, "");
  const shown = out.length > MAX_COMMAND_OUTPUT ? `…(${out.length - MAX_COMMAND_OUTPUT} characters cut from the start)\n${out.slice(-MAX_COMMAND_OUTPUT)}` : out;
  const parts = [`Exit code ${r.exitCode ?? "unknown"}`, shown || "(no output)"];
  if (r.sandboxNote) parts.push(String(r.sandboxNote));
  return parts.join("\n");
}
