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

describe("problems the editor reported after a change", () => {
  const reported = (extra: Record<string, unknown>) =>
    reduceEvent(changeTurn(createInitialSessionState(), "t1"), ev("t1", "diagnostics.reported", { path: "src/a.ts", ...extra }));

  it("is a row of its own, red when the change introduced an error", () => {
    const s = reported({ errors: 1, warnings: 1, introduced: 1, items: [{ severity: "error", message: "Cannot find name 'foo'.", line: 2, column: 5, introduced: true }] });
    const row = s.activity.find(e => e.title === "Problems in a.ts") as any;
    expect(row).toMatchObject({ status: "failed", verb: "Problems in", subject: "a.ts", metric: "1 error, 1 warning · 1 new" });
    expect(row.details.problems).toHaveLength(1);
  });

  it("is amber, and says so, when every problem was already there", () => {
    const row = reported({ errors: 2, warnings: 0, introduced: 0, items: [] }).activity.find(e => e.title === "Problems in a.ts") as any;
    expect(row).toMatchObject({ status: "warning", metric: "2 errors, none new" });
  });

  it("adds no row for a clean file", () => {
    const s = reported({ errors: 0, warnings: 0, introduced: 0, items: [] });
    expect(s.activity.some(e => e.title.startsWith("Problems in"))).toBe(false);
  });
});

describe("a call to an MCP server's tool", () => {
  const origin = { kind: "mcp", server: "tracker", tool: "write_note" };
  const run = (result: unknown) => {
    let s = reduceEvent(createInitialSessionState(), ev("t9", "turn.started", { turnId: "turn-t9", prompt: "note it" }));
    s = reduceEvent(s, ev("t9", "task.started"));
    s = reduceEvent(s, ev("t9", "tool.started", { tool: "mcp__tracker__write_note", target: "standup", origin, toolCallId: "m1" }));
    const live = s.live?.label;
    s = reduceEvent(s, ev("t9", "tool.completed", { tool: "mcp__tracker__write_note", target: "standup", origin, toolCallId: "m1", result }));
    return { s, live };
  };

  it("is a row of its own, named by the tool and its server, never mistaken for a file write", () => {
    const { s, live } = run("noted");
    expect(live).toBe("Calling write_note on tracker");
    const row = s.activity.find(e => e.title === "write_note on tracker") as any;
    expect(row).toMatchObject({ status: "completed", verb: "write_note", subject: "standup", metric: "MCP · tracker", shortDescription: "noted" });
  });

  it("reads as a failure when the server reported one", () => {
    const row = run({ error: "the tracker is down" }).s.activity.find(e => e.title === "write_note on tracker") as any;
    expect(row).toMatchObject({ status: "failed", shortDescription: "the tracker is down" });
  });
});
