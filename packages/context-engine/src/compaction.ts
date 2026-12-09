/**
 * Fitting a conversation into a model's context window.
 *
 * A task's conversation only grew: every file read and every command's output stayed in it for the
 * rest of the task, and the session's earlier turns were carried in front of it. A long task on a
 * large model eventually had its request refused; on a local model with a 32k window it happened
 * within a few files. Agents that handle this (OpenCode, Cline, Codex) all compact, and the common
 * complaint about them is that compaction loses the detail that mattered.
 *
 * So this compacts deterministically, in stages from least to most lossy, oldest first, and stops
 * as soon as the conversation fits:
 *
 *   1. Old tool results become a one-line note naming the tool and what it was called on. A tool
 *      result is the largest and the most recoverable thing in a conversation: the model can run
 *      the tool again, and the note tells it how.
 *   2. Large arguments of old tool calls (a whole file passed to write_file) are shortened. What was
 *      written is on disk.
 *   3. Long old messages keep their beginning and end.
 *   4. Whole earlier turns of the session are dropped, oldest first, in user/assistant pairs.
 *
 * Never touched: the current request (the protected index), anything after it within the most
 * recent `keepRecent` messages, and the pairing of a tool call with its result, which providers
 * require. Nothing here calls a model, so compaction costs nothing and cannot invent a summary.
 */

export interface CompactableMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | Array<{ type: string; text?: string; [key: string]: unknown }>;
  toolCalls?: Array<{ id: string; name: string; arguments: any }>;
  toolCallId?: string;
}

export interface CompactionOptions {
  /** Tokens the messages must fit in. */
  budgetTokens: number;
  /** Index of the message that states the current request. It and its position are kept. */
  protectIndex?: number;
  /** The most recent messages are never shortened. Default 6. */
  keepRecent?: number;
  /**
   * Only the recoverable stages: old tool results and old tool arguments, which the model can get
   * back by running the tool again or reading the file. Earlier turns and messages are left whole.
   */
  recoverableOnly?: boolean;
  /** Why, in the note left behind. Default "to fit the context window". */
  reason?: string;
}

export interface CompactionResult<M extends CompactableMessage> {
  messages: M[];
  compacted: boolean;
  tokensBefore: number;
  tokensAfter: number;
  /** Messages shortened or dropped. */
  elided: number;
  /** Messages dropped from the front. The protected message is now at protectIndex - dropped. */
  dropped: number;
  /** True when even the most aggressive stage could not reach the budget. */
  overBudget: boolean;
}

/** Characters per token. Code tokenises denser than prose, so this errs towards overestimating. */
const CHARS_PER_TOKEN = 3.5;
/** Per-message framing the provider adds (role, separators). */
const MESSAGE_OVERHEAD = 4;
const ELIDED_MARK = "[COMU: elided";

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

function textOf(m: CompactableMessage): string {
  if (typeof m.content === "string") return m.content;
  return m.content.map(p => (typeof p.text === "string" ? p.text : "")).join("\n");
}

export function estimateMessageTokens(m: CompactableMessage): number {
  let chars = textOf(m).length;
  if (Array.isArray(m.content)) chars += m.content.filter(p => p.type !== "text").length * 3000; // an image
  if (m.toolCalls) chars += JSON.stringify(m.toolCalls).length;
  return Math.ceil(chars / CHARS_PER_TOKEN) + MESSAGE_OVERHEAD;
}

export function estimateConversationTokens(messages: CompactableMessage[]): number {
  return messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
}

/**
 * The tokens a conversation may use: the window, less the system prompt and tool definitions that
 * are sent with every request, less room for the reply.
 */
export function conversationBudget(contextWindow: number, systemPrompt: string, tools: unknown[] | undefined): number {
  const reply = Math.max(1024, Math.floor(contextWindow * 0.2));
  const fixed = estimateTokens(systemPrompt) + (tools && tools.length ? estimateTokens(JSON.stringify(tools)) : 0);
  return Math.max(0, contextWindow - reply - fixed);
}

const TARGET_KEYS = ["path", "pattern", "query", "url", "directory", "executable", "goal"];

function describeCall(call: { name: string; arguments: any } | undefined): string {
  if (!call) return "a tool";
  const args = call.arguments && typeof call.arguments === "object" ? call.arguments : {};
  const key = TARGET_KEYS.find(k => typeof args[k] === "string" && args[k]);
  const target = key ? ` ${JSON.stringify(String(args[key]).slice(0, 120))}` : "";
  return `${call.name}${target}`;
}

function shorten(text: string, head: number, tail: number, what: string): string {
  if (text.length <= head + tail + 80) return text;
  const cut = text.length - head - tail;
  return `${text.slice(0, head)}\n${ELIDED_MARK} ${cut} characters of ${what} to fit the context window]\n${text.slice(text.length - tail)}`;
}

export function compactMessages<M extends CompactableMessage>(input: M[], options: CompactionOptions): CompactionResult<M> {
  const keepRecent = Math.max(0, options.keepRecent ?? 6);
  const reason = options.reason ?? "to fit the context window";
  const protectIndex = options.protectIndex ?? -1;
  const messages = input.map(m => ({ ...m }));
  const tokensBefore = estimateConversationTokens(messages);
  let total = tokensBefore;
  /** Original indices of messages shortened or dropped. */
  const touched = new Set<number>();
  let dropped = 0;

  const result = (overBudget: boolean): CompactionResult<M> => ({
    messages,
    compacted: touched.size > 0,
    tokensBefore,
    tokensAfter: total,
    elided: touched.size,
    dropped,
    overBudget
  });
  if (total <= options.budgetTokens) return result(false);

  const firstRecent = Math.max(0, messages.length - keepRecent);
  const mayShorten = (i: number) => i < firstRecent && i !== protectIndex;
  const replace = (i: number, next: M) => {
    total += estimateMessageTokens(next) - estimateMessageTokens(messages[i]);
    messages[i] = next;
    touched.add(i);
  };

  const calls = new Map<string, { name: string; arguments: any }>();
  for (const m of messages) for (const c of m.toolCalls ?? []) calls.set(c.id, c);

  // 1. Old tool results become a note.
  for (let i = 0; i < messages.length && total > options.budgetTokens; i++) {
    const m = messages[i];
    if (m.role !== "tool" || !mayShorten(i)) continue;
    const text = textOf(m);
    if (text.length < 240 || text.startsWith(ELIDED_MARK)) continue;
    const call = m.toolCallId ? calls.get(m.toolCallId) : undefined;
    replace(i, {
      ...m,
      content: `${ELIDED_MARK} the result of ${describeCall(call)} (${text.length} characters) ${reason}. Run the tool again if you need it.]`
    });
  }

  // 2. Large arguments of old tool calls are shortened.
  for (let i = 0; i < messages.length && total > options.budgetTokens; i++) {
    const m = messages[i];
    if (!m.toolCalls || !mayShorten(i)) continue;
    let changed = false;
    const toolCalls = m.toolCalls.map(c => {
      if (!c.arguments || typeof c.arguments !== "object") return c;
      const args: Record<string, unknown> = { ...c.arguments };
      for (const [k, v] of Object.entries(args)) {
        const size = typeof v === "string" ? v.length : v && typeof v === "object" ? JSON.stringify(v).length : 0;
        if (size > 400 && !TARGET_KEYS.includes(k)) {
          args[k] = `${ELIDED_MARK} ${size} characters]`;
          changed = true;
        }
      }
      return changed ? { ...c, arguments: args } : c;
    });
    if (changed) replace(i, { ...m, toolCalls });
  }

  if (options.recoverableOnly) return result(total > options.budgetTokens);

  // 3. Long old messages keep their beginning and end.
  for (let i = 0; i < messages.length && total > options.budgetTokens; i++) {
    const m = messages[i];
    if ((m.role !== "user" && m.role !== "assistant") || !mayShorten(i) || typeof m.content !== "string") continue;
    const next = shorten(m.content, 600, 300, m.role === "user" ? "an earlier message" : "an earlier reply");
    if (next !== m.content) replace(i, { ...m, content: next });
  }

  // 4. Whole earlier turns, before the current request, oldest first, in pairs.
  const limit = protectIndex >= 0 ? protectIndex : 0;
  while (total > options.budgetTokens && dropped + 1 < limit) {
    const pair = messages.slice(0, 2);
    if (pair.length < 2 || pair.some(m => m.role === "tool" || m.toolCalls?.length)) break;
    for (const m of pair) total -= estimateMessageTokens(m);
    touched.add(dropped).add(dropped + 1);
    messages.splice(0, 2);
    dropped += 2;
  }

  return result(total > options.budgetTokens);
}

/**
 * The conversation a task works with, kept to a working size however large the window.
 *
 * Every request resends the conversation whole. A model with a 128k window let a task's requests
 * grow to 68k tokens, mostly old file reads and test runs it had moved past; against a provider
 * that limits tokens per minute each of those requests waited its turn, and the task ran out of
 * time. OpenCode prunes the same way: the newest tool output is kept whole, and once the
 * conversation passes the working size, older results (oldest first) become a one-line note
 * naming the call, which the model can make again. Nothing else is touched: the request, the
 * model's own messages and earlier turns stay as they are, and a result inside the protected tail
 * is never shortened.
 */
export const WORKING_CONVERSATION_TOKENS = 32_000;
export const PROTECTED_TOOL_OUTPUT_TOKENS = 16_000;

export function pruneToWorkingSize<M extends CompactableMessage>(
  messages: M[],
  options: { protectIndex?: number; workingTokens?: number; protectTokens?: number } = {}
): CompactionResult<M> {
  const workingTokens = options.workingTokens ?? WORKING_CONVERSATION_TOKENS;
  const protectTokens = options.protectTokens ?? PROTECTED_TOOL_OUTPUT_TOKENS;
  // The tail kept whole: at least the last six messages, and back until it holds protectTokens of tool output.
  let keepRecent = Math.min(messages.length, 6);
  let toolTokens = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "tool") toolTokens += estimateMessageTokens(m);
    if (toolTokens > protectTokens) break;
    keepRecent = Math.max(keepRecent, messages.length - i);
  }
  return compactMessages(messages, {
    budgetTokens: workingTokens,
    protectIndex: options.protectIndex,
    keepRecent,
    recoverableOnly: true,
    reason: "to keep each request small"
  });
}

/**
 * Tool results that a later call has made stale, replaced with a note. Lossless: what the result
 * said is in the later one.
 *
 * Unlike compaction this runs on every request, whatever the window, because a conversation is
 * resent whole each time: a file read four times and a test run ten times were sent four and ten
 * times over on every later request. Against a provider that limits tokens per minute that is time
 * as well as money; one task spent most of its fifteen minutes waiting on the limit while resending
 * the same outputs.
 *
 * A result is superseded by a later call of the same tool with the same arguments, for tools that
 * look rather than change (a read, a search, a listing) and for commands, whose latest output is the
 * current one; and a read of a file by a later read of the whole of it. An edit made twice keeps
 * both results: the first one says it worked, and that is not in the second.
 */
const RESTATED_BY_REPEATING = new Set(["read_file", "list_directory", "find_files", "search_text", "list_symbols", "get_workspace_tree", "git_diff", "execute_command"]);

export function pruneSuperseded<M extends CompactableMessage>(messages: M[]): { messages: M[]; pruned: number } {
  const calls = new Map<string, { name: string; arguments: any }>();
  for (const m of messages) for (const c of m.toolCalls ?? []) calls.set(c.id, c);

  const keyOf = (call: { name: string; arguments: any }) => `${call.name}\u0000${stableJson(call.arguments)}`;
  const pathOf = (call: { name: string; arguments: any }) =>
    call.arguments && typeof call.arguments === "object" && typeof call.arguments.path === "string" ? samePath(call.arguments.path) : undefined;
  const wholeRead = (call: { name: string; arguments: any }) =>
    call.name === "read_file" && call.arguments?.startLine == null && call.arguments?.endLine == null ? pathOf(call) : undefined;

  // What later messages cover, walking back from the end: a result is stale if a later one says it
  // again, and a file's content is stale once a later whole read or whole write states it.
  const laterKeys = new Set<string>();
  const laterWhole = new Set<string>();
  const out = messages.slice();
  let pruned = 0;
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    if (m.role === "assistant" && m.toolCalls?.length) {
      let changed = false;
      const toolCalls = m.toolCalls
        .slice()
        .reverse()
        .map(call => {
          const path = pathOf(call);
          if (path === undefined || !WRITES.has(call.name)) return call;
          const next = laterWhole.has(path) ? withoutContent(call) : call;
          if (next !== call) changed = true;
          if (call.name !== "edit_file") laterWhole.add(path);
          return next;
        })
        .reverse();
      if (changed) {
        out[i] = { ...m, toolCalls };
        pruned++;
      }
      continue;
    }
    if (m.role !== "tool" || !m.toolCallId) continue;
    const call = calls.get(m.toolCallId);
    if (!call) continue;
    const key = keyOf(call);
    const path = call.name === "read_file" ? pathOf(call) : undefined;
    const text = typeof m.content === "string" ? m.content : undefined;
    const stale = (RESTATED_BY_REPEATING.has(call.name) && laterKeys.has(key)) || (path !== undefined && laterWhole.has(path));
    if (stale && text !== undefined && text.length >= 200 && !text.startsWith(ELIDED_MARK)) {
      out[i] = { ...m, content: `${ELIDED_MARK} the result of ${describeCall(call)}: the same call was made again later, or the file was read or written whole since, and that is below.]` };
      pruned++;
    }
    laterKeys.add(key);
    const whole = wholeRead(call);
    if (whole !== undefined) laterWhole.add(whole);
  }
  return { messages: out, pruned };
}

/** Tools whose arguments carry a file's text. create_file and write_file state all of it. */
const WRITES = new Set(["write_file", "create_file", "edit_file"]);

/**
 * A write's arguments with the file's text replaced by a note, once a later whole read or write has
 * stated the file again; the call itself, and the path it names, stay. Small texts are kept.
 */
function withoutContent(call: { id: string; name: string; arguments: any }): typeof call {
  const args = call.arguments as Record<string, unknown>;
  if (call.name === "edit_file") {
    // Each edit keeps its shape; only long texts become notes, so the call still reads as an edit.
    if (!Array.isArray(args.edits) || JSON.stringify(args.edits).length < 400) return call;
    const note = (text: unknown) =>
      typeof text === "string" && text.length >= 200 && !text.startsWith(ELIDED_MARK)
        ? `${ELIDED_MARK} ${text.length} characters: the file was read or written whole since, below]`
        : text;
    const edits = args.edits.map(e => (e && typeof e === "object" ? { ...e, oldText: note(e.oldText), newText: note(e.newText) } : e));
    return { ...call, arguments: { ...args, edits } };
  }
  const content = args.content;
  if (typeof content !== "string" || content.length < 400 || content.startsWith(ELIDED_MARK)) return call;
  return { ...call, arguments: { ...args, content: `${ELIDED_MARK} ${content.length} characters: the file was read or written whole since, below]` } };
}

/** A path as the model may write it, `./src/a.js` or `src//a.js`, in one form. */
function samePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/^(\.\/)+/, "");
}

/** JSON with object keys in order, so the same arguments in another order are the same call. */
function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.keys(value as object)
    .sort()
    .map(k => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`)
    .join(",")}}`;
}
