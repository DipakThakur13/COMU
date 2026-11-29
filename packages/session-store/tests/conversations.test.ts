import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ConversationNotFoundError,
  MAX_SAVED_CONVERSATIONS,
  appendTurn,
  buildTurnContext,
  currentConversation,
  listConversations,
  loadSession,
  readConversation,
  resumeConversation,
  sessionFilePath,
  startNewConversation,
  type Turn
} from "../src/index.js";

let baseDir: string;
let root: string;

const turn = (userMessage: string, endedAt = "2026-11-29T10:01:00.000Z"): Turn => ({
  turnId: `turn-${Math.random().toString(36).slice(2)}`,
  taskId: `task-${Math.random().toString(36).slice(2)}`,
  userMessage,
  mode: "AGENT",
  status: "completed",
  finalText: "Done.",
  changes: [],
  filesRead: [],
  tools: [],
  verification: "NONE",
  startedAt: endedAt,
  endedAt
});

beforeEach(() => {
  baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-conv-store-"));
  root = fs.mkdtempSync(path.join(os.tmpdir(), "comu-conv-ws-"));
});
afterEach(() => {
  fs.rmSync(baseDir, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});

describe("a folder's conversations", () => {
  it("starts a new one with no history, keeping the one before", () => {
    const first = appendTurn(root, turn("build a CRM for a furniture business"), { baseDir });
    const fresh = startNewConversation(root, { baseDir });
    expect(fresh.sessionId).not.toBe(first.sessionId);
    expect(fresh.turns).toEqual([]);
    // The next turn starts clean: nothing of the CRM in its context.
    expect(buildTurnContext(loadSession(root, { baseDir }))).toBeUndefined();

    const list = listConversations(root, { baseDir });
    expect(list.map(c => [c.title, c.current, c.turns])).toEqual(
      expect.arrayContaining([
        ["New conversation", true, 0],
        ["build a CRM for a furniture business", false, 1]
      ])
    );
  });

  it("resumes an earlier one with its history, and keeps the one it leaves", () => {
    const crm = appendTurn(root, turn("build a CRM"), { baseDir });
    startNewConversation(root, { baseDir });
    const docs = appendTurn(root, turn("write the README"), { baseDir });

    const back = resumeConversation(root, crm.sessionId, { baseDir });
    expect(back.sessionId).toBe(crm.sessionId);
    expect(loadSession(root, { baseDir }).turns.map(t => t.userMessage)).toEqual(["build a CRM"]);
    expect(buildTurnContext(loadSession(root, { baseDir }))?.history[0]).toEqual({ role: "user", content: "build a CRM" });
    // Turns go on into the resumed conversation.
    appendTurn(root, turn("add orders"), { baseDir });
    expect(loadSession(root, { baseDir }).turns).toHaveLength(2);

    const list = listConversations(root, { baseDir });
    expect(list.find(c => c.sessionId === docs.sessionId)).toMatchObject({ current: false, title: "write the README" });
    expect(list.find(c => c.sessionId === crm.sessionId)).toMatchObject({ current: true, turns: 2 });
  });

  it("reads any of the folder's conversations without making it current", () => {
    const crm = appendTurn(root, turn("build a CRM"), { baseDir });
    const fresh = startNewConversation(root, { baseDir });
    expect(readConversation(root, crm.sessionId, { baseDir }).turns[0].userMessage).toBe("build a CRM");
    expect(readConversation(root, fresh.sessionId, { baseDir }).turns).toEqual([]);
    expect(loadSession(root, { baseDir }).sessionId).toBe(fresh.sessionId);
    expect(() => readConversation(root, "session-2-ff", { baseDir })).toThrow(ConversationNotFoundError);
  });

  it("keeps an empty conversation it leaves, for a thread still open on it, but does not list it", () => {
    const crm = appendTurn(root, turn("build a CRM"), { baseDir });
    const threadA = startNewConversation(root, { baseDir });
    // A second new thread before the first said anything: the first thread's conversation stays.
    startNewConversation(root, { baseDir });
    expect(resumeConversation(root, threadA.sessionId, { baseDir }).sessionId).toBe(threadA.sessionId);
    resumeConversation(root, crm.sessionId, { baseDir });
    expect(listConversations(root, { baseDir }).map(c => c.sessionId)).toEqual([crm.sessionId]);
    expect(resumeConversation(root, crm.sessionId, { baseDir }).sessionId).toBe(crm.sessionId);
  });

  it("refuses a conversation that is not this folder's, and an id that could name another file", () => {
    expect(() => resumeConversation(root, "session-1-abcdef", { baseDir })).toThrow(ConversationNotFoundError);
    expect(() => resumeConversation(root, "../../etc/passwd", { baseDir })).toThrow(ConversationNotFoundError);
    const other = fs.mkdtempSync(path.join(os.tmpdir(), "comu-conv-other-"));
    const theirs = appendTurn(other, turn("their work"), { baseDir });
    startNewConversation(other, { baseDir });
    expect(() => resumeConversation(root, theirs.sessionId, { baseDir })).toThrow(ConversationNotFoundError);
    fs.rmSync(other, { recursive: true, force: true });
  });

  it("gives the current conversation one id from its first read on", () => {
    const a = currentConversation(root, { baseDir });
    const b = currentConversation(root, { baseDir });
    expect(a.sessionId).toBe(b.sessionId);
    expect(fs.existsSync(sessionFilePath(root, { baseDir }))).toBe(true);
    expect(appendTurn(root, turn("hello"), { baseDir }).sessionId).toBe(a.sessionId);
  });

  it(`keeps at most ${MAX_SAVED_CONVERSATIONS} earlier conversations`, () => {
    for (let i = 0; i < MAX_SAVED_CONVERSATIONS + 3; i++) {
      appendTurn(root, turn(`task ${i}`), { baseDir });
      startNewConversation(root, { baseDir });
    }
    const saved = fs.readdirSync(path.join(path.dirname(sessionFilePath(root, { baseDir })), "sessions"));
    expect(saved).toHaveLength(MAX_SAVED_CONVERSATIONS);
  });
});
