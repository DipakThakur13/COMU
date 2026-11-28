import { describe, it, expect } from "vitest";
import type { AgentEvent } from "@comu/protocol";
import { createInitialSessionState, reduceEvent, restoredTurn, type SessionState } from "../src/index.js";

let n = 0;
const ev = (taskId: string, type: string, extra: Record<string, unknown> = {}): AgentEvent =>
  ({ type, taskId, eventId: `u${++n}`, timestamp: "2026-11-28T10:00:00.000Z", ...extra }) as unknown as AgentEvent;

function changeTurn(state: SessionState, taskId: string): SessionState {
  let s = reduceEvent(state, ev(taskId, "turn.started", { turnId: `turn-${taskId}`, prompt: `change for ${taskId}` }));
  s = reduceEvent(s, ev(taskId, "task.started"));
  s = reduceEvent(s, ev(taskId, "change.created", { path: "src/a.ts", operation: "MODIFY", additions: 2, deletions: 1 }));
  return reduceEvent(s, ev(taskId, "task.completed", { finalText: "Changed it.", verification: "PASSED" }));
}

const undone = (taskId: string) =>
  ev(taskId, "turn.undone", { turnId: `turn-${taskId}`, files: [{ path: "src/a.ts", action: "restored" }] });

describe("an undone turn in the thread", () => {
  it("marks the live turn undone and empties its change list, since none of it is on disk", () => {
    let s = changeTurn(createInitialSessionState(), "t1");
    expect(s.changes).toHaveLength(1);
    s = reduceEvent(s, undone("t1"));
    expect(s.undone?.files).toEqual([{ path: "src/a.ts", action: "restored" }]);
    expect(s.changes).toEqual([]);
  });

  it("carries the mark when the turn is filed into the thread", () => {
    let s = changeTurn(createInitialSessionState(), "t1");
    s = reduceEvent(s, undone("t1"));
    s = changeTurn(s, "t2");
    expect(s.turns[0]).toMatchObject({ taskId: "t1", undone: { files: [{ path: "src/a.ts", action: "restored" }] } });
    expect(s.undone).toBeUndefined();
  });

  it("marks a filed turn without disturbing the live one", () => {
    let s = changeTurn(createInitialSessionState(), "t1");
    s = changeTurn(s, "t2");
    s = reduceEvent(s, undone("t1"));
    expect(s.turns[0].undone).toBeDefined();
    expect(s.taskId).toBe("t2");
    expect(s.changes).toHaveLength(1);
  });

  it("never makes a fresh panel adopt the undone turn as its live task", () => {
    const s = reduceEvent(createInitialSessionState(), undone("old"));
    expect(s.taskId).toBeUndefined();
    expect(s.status).toBe("idle");
  });

  it("is applied once, however often the event arrives", () => {
    let s = changeTurn(createInitialSessionState(), "t1");
    const e = undone("t1");
    s = reduceEvent(s, e);
    expect(reduceEvent(s, e)).toBe(s);
  });

  it("survives a restart through the session file", () => {
    const view = restoredTurn({
      turnId: "turn-t1",
      taskId: "t1",
      userMessage: "change it",
      status: "completed",
      finalText: "ok",
      changes: [{ path: "src/a.ts", operation: "MODIFY", additions: 1, deletions: 1 }],
      verification: "PASSED",
      startedAt: "2026-11-28T10:00:00.000Z",
      endedAt: "2026-11-28T10:01:00.000Z",
      undone: { at: "2026-11-28T10:05:00.000Z", files: [{ path: "src/a.ts", action: "restored" }] }
    });
    expect(view.undone?.at).toBe("2026-11-28T10:05:00.000Z");
  });
});
