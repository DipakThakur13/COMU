import { describe, it, expect } from "vitest";
import { interactiveTaskLimits, newEventId } from "../src/index";

describe("the budget for a task someone is watching", () => {
  it("leaves room to build something, and scales tool calls with steps", () => {
    expect(interactiveTaskLimits()).toEqual({ maxSteps: 100, maxToolCalls: 300, maxExecutionTimeMs: 30 * 60_000 });
    expect(interactiveTaskLimits(40, 10)).toEqual({ maxSteps: 40, maxToolCalls: 120, maxExecutionTimeMs: 10 * 60_000 });
  });

  it("keeps a setting typed wrong within the runtime's ceilings", () => {
    expect(interactiveTaskLimits(0, 0)).toEqual({ maxSteps: 100, maxToolCalls: 300, maxExecutionTimeMs: 30 * 60_000 });
    expect(interactiveTaskLimits(5000, 600)).toEqual({ maxSteps: 1000, maxToolCalls: 3000, maxExecutionTimeMs: 120 * 60_000 });
  });
});

describe("event ids", () => {
  it("are never the same twice, even within one millisecond", () => {
    const ids = Array.from({ length: 1000 }, () => newEventId());
    expect(new Set(ids).size).toBe(1000);
    expect(newEventId("failed")).toMatch(/^evt-\d+-[0-9a-z]+-failed$/);
  });
});
