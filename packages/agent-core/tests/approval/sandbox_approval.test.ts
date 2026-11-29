import { describe, it, expect } from "vitest";
import { ApprovalGate } from "../../src/approval/approval_gate.js";
import { ComuDiffEngine } from "@comu/diff-engine";

const diffEngine = new ComuDiffEngine();
const exec = { name: "execute_command", capabilities: ["execute"] as any };

function gate(autonomy: "ask" | "auto", sandbox?: "bubblewrap" | "seatbelt" | "refuse" | "none") {
  return new ApprovalGate({
    taskId: "t1",
    autonomy,
    workspaceRoot: "/repo",
    onEvent: () => {},
    timeoutMs: 1000,
    createUnifiedDiff: (p, a, b) => diffEngine.createUnifiedDiff(p, a, b),
    ...(sandbox ? { sandbox } : {})
  });
}

describe("leaving the sandbox", () => {
  it("always needs a person, even where commands otherwise run unasked", () => {
    const auto = gate("auto", "bubblewrap");
    expect(auto.requiresApproval(exec, { executable: "npm", args: ["test"] })).toBe(false);
    expect(auto.requiresApproval(exec, { executable: "npm", args: ["install"], outsideSandbox: true })).toBe(true);
    // Only a real true counts: a string or a truthy value is not a request to leave.
    expect(auto.requiresApproval(exec, { executable: "npm", args: ["install"], outsideSandbox: "true" })).toBe(false);
  });

  it("asks only where there is a sandbox to leave, or one is required", () => {
    const args = { executable: "npm", args: ["install"], outsideSandbox: true };
    expect(gate("auto", "refuse").requiresApproval(exec, args)).toBe(true);
    expect(gate("auto", "none").requiresApproval(exec, args)).toBe(false);
    expect(gate("auto").requiresApproval(exec, args)).toBe(false);
    expect(gate("auto", "none").buildPayload(exec, args).summary).toBe("Run npm install");
  });

  it("says so on the card, and says where a confined command will run", () => {
    const g = gate("ask", "bubblewrap");
    const outside = g.buildPayload(exec, { executable: "npm", args: ["install"], outsideSandbox: true });
    expect(outside.summary).toBe("Run npm install outside the sandbox");
    expect(outside.command).toMatchObject({ outsideSandbox: true });
    expect(outside.command?.sandbox).toBeUndefined();
    const inside = g.buildPayload(exec, { executable: "npm", args: ["test"] });
    expect(inside.command).toMatchObject({ sandbox: "bubblewrap" });
    expect(inside.command?.outsideSandbox).toBeUndefined();
  });

  it("is a different grant from the same command inside the sandbox", () => {
    const g = gate("ask", "bubblewrap");
    const inside = g.buildPayload(exec, { executable: "npm", args: ["install"] });
    const outside = g.buildPayload(exec, { executable: "npm", args: ["install"], outsideSandbox: true });
    expect(ApprovalGate.matchingKeys(inside)).toEqual(["cmd:npm install"]);
    expect(ApprovalGate.matchingKeys(outside)).toEqual(["cmd-outside:npm install"]);
    expect(ApprovalGate.scopeOptions(outside)[0].label).toMatch(/outside the sandbox/);
    g.grant("cmd:npm install");
    expect(g.findGrant(inside)).toBe("cmd:npm install");
    expect(g.findGrant(outside)).toBeUndefined();
  });
});
