import { describe, it, expect } from "vitest";
import { HumanRenderer, Paint } from "../src/render";

/**
 * The event sequences here are the ones the runtime produced for a real streamed run of the built
 * binary: the answer streams, a verification row lands, then task.completed repeats the answer.
 */
let n = 0;
const ev = (type: string, fields: Record<string, unknown> = {}) => ({ type, eventId: `e${n++}`, taskId: "t", timestamp: "2026-11-28T00:00:00.000Z", ...fields }) as any;
const stream = (requestId: string, text: string) =>
  text.split(/(?<= )/).map((delta, index) => ev("model.token_delta", { requestId, runId: "t", channel: "main", kind: "text", delta, index }));
const verified = (status: string) => ev("verification.completed", { verificationId: `v${n}`, result: { verificationId: `v${n}`, taskId: "t", status, checks: [] } });

function render(events: any[]): string {
  let out = "";
  const r = new HumanRenderer({ out: t => void (out += t), err: () => {} }, new Paint(false));
  r.prompt("question");
  for (const e of events) r.event(e);
  return out;
}

const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;

describe("the terminal thread", () => {
  it("prints a streamed answer once, even with a row between it and task.completed", () => {
    const out = render([
      ...stream("r1", "This folder holds one note."),
      ev("model_request.succeeded", { requestId: "r1" }),
      verified("NOT_VERIFIED"),
      ev("task.completed", { finalText: "This folder holds one note.", verification: "NOT_VERIFIED" })
    ]);
    expect(count(out, "This folder holds one note.")).toBe(1);
    expect(out).toMatch(/Task complete/);
    expect(out).not.toMatch(/\n\n\n/);
  });

  it("keeps two model requests apart instead of running their text together", () => {
    const out = render([...stream("r1", "Looked at the file."), ...stream("r2", "Wrote it.")]);
    expect(out).toContain("Looked at the file.\n\nWrote it.");
  });

  it("prints the answer in full when it did not stream", () => {
    const out = render([ev("task.completed", { finalText: "Not streamed.", verification: "PASSED" })]);
    expect(out).toContain("Not streamed.\n");
  });

  it("finishes an answer whose stream was cut short", () => {
    const out = render([...stream("r1", "The first half"), ev("task.completed", { finalText: "The first half and the rest.", verification: "PASSED" })]);
    expect(out).toContain("The first half and the rest.");
    expect(count(out, "The first half")).toBe(1);
  });

  it("puts a tool row under the text with one blank line, and its result beneath", () => {
    const out = render([
      ...stream("r1", "I will edit it."),
      ev("tool.started", { tool: "write_file", target: "a.txt", toolCallId: "c1" }),
      ev("change.created", { path: "a.txt", operation: "MODIFY", additions: 1, deletions: 0 }),
      ev("tool.completed", { tool: "write_file", target: "a.txt", toolCallId: "c1", result: { success: true } })
    ]);
    expect(out).toMatch(/I will edit it\.\n\n● Edited a\.txt\n {2}└ \+1 −0\n/);
  });

  it("says what each worker was asked when it starts, and how it ended", () => {
    const out = render([
      ev("subagent.started", { subagentId: "r1", subagentType: "RESEARCH", goal: "Where is the total computed?" }),
      ev("subagent.started", { subagentId: "i1", subagentType: "IMPLEMENTATION", goal: "Round the total" }),
      ev("subagent.completed", { subagentId: "r1", subagentType: "RESEARCH", result: { status: "COMPLETED", summary: "In billing.ts, line 3.\nMore detail." } }),
      ev("subagent.completed", { subagentId: "i1", subagentType: "IMPLEMENTATION", result: { status: "COMPLETED", summary: "Done", proposal: { files: [{ path: "b.ts", additions: 1, deletions: 1 }] } } })
    ]);
    expect(out).toContain("● Research worker Where is the total computed?\n● Implementation worker Round the total\n");
    expect(out).toContain("● Research worker finished\n  └ In billing.ts, line 3.\n");
    expect(out).toContain("● Implementation worker finished\n  └ proposes 1 file +1 −1\n");
  });
});
