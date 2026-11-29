import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appendTurn, buildTurnContext, loadSession, recordUndo, type Turn } from "../src/index.js";

let baseDir: string;
let root: string;

const turn = (over: Partial<Turn> = {}): Turn => ({
  turnId: `turn-${over.taskId ?? "x"}`,
  taskId: "task-x",
  userMessage: "do the thing",
  mode: "AGENT",
  status: "completed",
  finalText: "Done.",
  changes: [],
  filesRead: [],
  tools: [],
  verification: "PASSED",
  startedAt: "2026-11-28T10:00:00.000Z",
  endedAt: "2026-11-28T10:01:00.000Z",
  ...over
});

const change = (p: string, over: Record<string, unknown> = {}) => ({
  path: p,
  operation: "MODIFY" as const,
  originalHash: "h0",
  newHash: "h1",
  additions: 2,
  deletions: 1,
  diff: `--- ${p}\n+++ ${p}\n@@ -1 +1,2 @@\n-old\n+new\n+more\n`,
  diffTruncated: false,
  ...over
});

beforeEach(() => {
  baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-undo-base-"));
  root = fs.mkdtempSync(path.join(os.tmpdir(), "comu-undo-root-"));
});
afterEach(() => {
  fs.rmSync(baseDir, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});

describe("recording an undo", () => {
  it("marks the turn undone and keeps it in the thread", () => {
    appendTurn(root, turn({ taskId: "t1", changes: [change("a.ts")] }), { baseDir });
    recordUndo(root, "t1", [{ path: "a.ts", action: "restored" }], { baseDir });
    const s = loadSession(root, { baseDir });
    expect(s.turns).toHaveLength(1);
    expect(s.turns[0].undone?.files).toEqual([{ path: "a.ts", action: "restored" }]);
  });

  it("forgets a file the session no longer changes, and rewinds one an earlier turn still does", () => {
    appendTurn(root, turn({ taskId: "t1", changes: [change("shared.ts", { originalHash: "h0", newHash: "h1", additions: 1, deletions: 0 })] }), { baseDir });
    appendTurn(
      root,
      turn({
        taskId: "t2",
        changes: [
          change("shared.ts", { originalHash: "h1", newHash: "h2", additions: 3, deletions: 1 }),
          change("new.ts", { operation: "CREATE", originalHash: undefined, newHash: "n1", additions: 5, deletions: 0 })
        ]
      }),
      { baseDir }
    );
    const s = recordUndo(
      root,
      "t2",
      [
        { path: "shared.ts", action: "restored" },
        { path: "new.ts", action: "deleted" }
      ],
      { baseDir }
    );
    expect(s.changeSet["new.ts"]).toBeUndefined();
    expect(s.changeSet["shared.ts"]).toMatchObject({ currentHash: "h1", taskIds: ["t1"], additions: 1, deletions: 0 });
    expect(s.workingState.filesChanged.map(f => f.path)).toEqual(["shared.ts"]);
  });

  it("drops the undone turn's checks from the working state", () => {
    appendTurn(root, turn({ taskId: "t1", changes: [change("a.ts")], verification: "PASSED" }), { baseDir });
    const s = recordUndo(root, "t1", [{ path: "a.ts", action: "restored" }], { baseDir });
    expect(s.workingState.verification).toEqual([]);
  });

  it("refuses an unknown or already undone turn", () => {
    appendTurn(root, turn({ taskId: "t1", changes: [change("a.ts")] }), { baseDir });
    expect(() => recordUndo(root, "nope", [], { baseDir })).toThrow(/No turn nope/);
    recordUndo(root, "t1", [{ path: "a.ts", action: "restored" }], { baseDir });
    expect(() => recordUndo(root, "t1", [], { baseDir })).toThrow(/already undone/);
  });
});

describe("the next turn after an undo", () => {
  it("is told the turn was undone, and does not offer it as the change to undo", () => {
    appendTurn(root, turn({ taskId: "t1", userMessage: "add a cache", changes: [change("a.ts")] }), { baseDir });
    appendTurn(root, turn({ taskId: "t2", userMessage: "add logging", changes: [change("b.ts")] }), { baseDir });
    recordUndo(root, "t2", [{ path: "b.ts", action: "restored" }], { baseDir });

    const ctx = buildTurnContext(loadSession(root, { baseDir }))!;
    const undoneAnswer = ctx.history[3].content;
    expect(undoneAnswer).toMatch(/undid this turn/);
    expect(undoneAnswer).toMatch(/Do not assume any of its changes exist/);
    // "undo that" now means the turn before.
    expect(ctx.lastChange?.taskId).toBe("t1");
  });
});
