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
      content: `${ELIDED_MARK} the result of ${describeCall(call)} (${text.length} characters) to fit the context window. Run the tool again if you need it.]`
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
