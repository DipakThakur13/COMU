import fs from "node:fs";
import path from "node:path";
import type { Session } from "./types.js";
import { loadSession, newSession, normaliseRoot, sessionFilePath, writeSession, type StoreOptions } from "./store.js";

/**
 * A folder's conversations: the current one, and the earlier ones it can go back to.
 *
 * The current conversation stays where a folder's session has always been
 * (`<key>/session.json`), so everything that reads or writes "the session" keeps meaning the
 * current conversation. Starting a new one moves the current file, whole, to
 * `<key>/sessions/<sessionId>.json`; resuming moves it back. A move is a rename, so a crash leaves
 * either the old arrangement or the new, never a conversation half in both.
 *
 * What a conversation is, its turns, history and undo, does not change: the next turn's context is
 * built from the current conversation only, so a new one starts with no history, and undo puts back
 * the current conversation's turns.
 */

/** Earlier conversations kept per folder; past this the least recently used go. */
export const MAX_SAVED_CONVERSATIONS = 50;

export interface ConversationSummary {
  sessionId: string;
  /** What it was first asked, on one line; "New conversation" before anything was. */
  title: string;
  createdAt: string;
  updatedAt: string;
  turns: number;
  current: boolean;
}

export class ConversationNotFoundError extends Error {}

/** Ids are minted by newSession; nothing else names a file, so nothing can reach outside the folder. */
const SESSION_ID = /^session-[0-9]+-[0-9a-f]+$/;

function savedDir(workspaceRoot: string, options: StoreOptions): string {
  return path.join(path.dirname(sessionFilePath(workspaceRoot, options)), "sessions");
}

function savedFile(workspaceRoot: string, sessionId: string, options: StoreOptions): string {
  if (!SESSION_ID.test(sessionId)) throw new ConversationNotFoundError(`There is no conversation ${sessionId}.`);
  return path.join(savedDir(workspaceRoot, options), `${sessionId}.json`);
}

function readSession(file: string, workspaceRoot: string): Session | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Session;
    return parsed.version === 1 && parsed.workspaceRoot === normaliseRoot(workspaceRoot) && typeof parsed.sessionId === "string" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function summary(session: Session, current: boolean): ConversationSummary {
  const first = session.turns.find(t => t.userMessage?.trim())?.userMessage.trim().split("\n")[0] ?? "";
  return {
    sessionId: session.sessionId,
    title: first ? (first.length > 80 ? `${first.slice(0, 79)}…` : first) : "New conversation",
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    turns: session.turns.length,
    current
  };
}

/**
 * Puts the current conversation aside and makes the given session the current one. An empty one
 * is kept too: an editor may hold a thread open on it, and that thread's next message must find
 * it. Lists leave earlier empty ones out, and pruning removes them in time.
 */
function replaceCurrent(workspaceRoot: string, next: { from: string } | { session: Session }, options: StoreOptions): void {
  const currentFile = sessionFilePath(workspaceRoot, options);
  const current = fs.existsSync(currentFile) ? readSession(currentFile, workspaceRoot) : undefined;
  if (current) {
    fs.mkdirSync(savedDir(workspaceRoot, options), { recursive: true, mode: 0o700 });
    fs.renameSync(currentFile, savedFile(workspaceRoot, current.sessionId, options));
  }
  if ("from" in next) fs.renameSync(next.from, currentFile);
  else writeSession(currentFile, next.session);
  prune(workspaceRoot, options);
}

/**
 * The folder's current conversation, saved if it was not yet, so its id stays the same from now
 * on. (Read before its first turn, a folder's conversation is a new one each time.) For the
 * store's writer, the runtime.
 */
export function currentConversation(workspaceRoot: string, options: StoreOptions = {}): Session {
  const file = sessionFilePath(workspaceRoot, options);
  const existing = fs.existsSync(file) ? readSession(file, workspaceRoot) : undefined;
  if (existing) return existing;
  const session = loadSession(workspaceRoot, options);
  writeSession(file, session);
  return session;
}

/** A new, empty conversation for the folder, made current; the one before it is kept. */
export function startNewConversation(workspaceRoot: string, options: StoreOptions = {}): Session {
  const fresh = newSession(workspaceRoot);
  replaceCurrent(workspaceRoot, { session: fresh }, options);
  return fresh;
}

/** Makes an earlier conversation the current one again; the one before it is kept. */
export function resumeConversation(workspaceRoot: string, sessionId: string, options: StoreOptions = {}): Session {
  const current = loadSession(workspaceRoot, { ...options, readOnly: true });
  if (current.sessionId === sessionId) return current;
  const file = savedFile(workspaceRoot, sessionId, options);
  const saved = fs.existsSync(file) ? readSession(file, workspaceRoot) : undefined;
  if (!saved) throw new ConversationNotFoundError(`There is no conversation ${sessionId} in this folder.`);
  replaceCurrent(workspaceRoot, { from: file }, options);
  return saved;
}

/** A conversation of the folder, current or earlier, read without changing anything. */
export function readConversation(workspaceRoot: string, sessionId: string, options: StoreOptions = {}): Session {
  const currentFile = sessionFilePath(workspaceRoot, options);
  const current = fs.existsSync(currentFile) ? readSession(currentFile, workspaceRoot) : undefined;
  if (current?.sessionId === sessionId) return current;
  const file = savedFile(workspaceRoot, sessionId, options);
  const saved = fs.existsSync(file) ? readSession(file, workspaceRoot) : undefined;
  if (!saved) throw new ConversationNotFoundError(`There is no conversation ${sessionId} in this folder.`);
  return saved;
}

/** The folder's conversations, most recently used first, the current one marked. */
export function listConversations(workspaceRoot: string, options: StoreOptions = {}): ConversationSummary[] {
  const out: ConversationSummary[] = [];
  const currentFile = sessionFilePath(workspaceRoot, options);
  const current = fs.existsSync(currentFile) ? readSession(currentFile, workspaceRoot) : undefined;
  if (current) out.push(summary(current, true));
  const dir = savedDir(workspaceRoot, options);
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!name.endsWith(".json")) continue;
    const saved = readSession(path.join(dir, name), workspaceRoot);
    // An earlier conversation nothing was ever said in is nothing to go back to.
    if (saved && saved.sessionId !== current?.sessionId && saved.turns.length > 0) out.push(summary(saved, false));
  }
  return out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

/** Past MAX_SAVED_CONVERSATIONS, the earlier conversations used least recently are deleted. */
function prune(workspaceRoot: string, options: StoreOptions): void {
  const dir = savedDir(workspaceRoot, options);
  if (!fs.existsSync(dir)) return;
  const files = fs
    .readdirSync(dir)
    .filter(n => n.endsWith(".json"))
    .map(n => ({ file: path.join(dir, n), at: fs.statSync(path.join(dir, n)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
  for (const old of files.slice(MAX_SAVED_CONVERSATIONS)) fs.rmSync(old.file, { force: true });
}
