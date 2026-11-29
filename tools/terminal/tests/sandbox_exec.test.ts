import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { neverAborted, type CommandConfinement, type ToolContext } from "@comu/tool-core";
import { buildConfinement, detectSandbox, type SandboxAvailability } from "@comu/sandbox";
import { ProcessManager } from "../src/process_manager";
import { TerminalTool } from "../src/terminal_tool";

/**
 * Commands through ProcessManager and the terminal tool, in a real bubblewrap sandbox. Skipped where
 * this machine has none. Fixtures under /var/tmp: inside the sandbox /tmp is a fresh folder.
 */
let availability: SandboxAvailability;
let base: string;
let workspace: string;
let outside: string;
let sandbox: CommandConfinement;

beforeAll(async () => {
  availability = await detectSandbox();
  base = fs.realpathSync(fs.mkdtempSync(path.join(fs.existsSync("/var/tmp") ? "/var/tmp" : process.cwd(), "comu-terminal-sandbox-")));
  workspace = path.join(base, "ws");
  outside = path.join(base, "outside");
  fs.mkdirSync(workspace);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(workspace, "escape.js"), `require("fs").writeFileSync(${JSON.stringify(path.join(outside, "pwned.txt"))}, "x");\n`);
  fs.writeFileSync(path.join(workspace, "build.js"), `require("fs").writeFileSync("out.txt", "built"); console.log("built");\n`);
  if (availability.available) sandbox = buildConfinement(availability, { workspaceRoot: workspace, network: false, home: path.join(base, "home") });
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

const context = (confinement?: CommandConfinement): ToolContext => ({
  taskId: "t",
  workspace: { rootPath: workspace },
  limits: { maxCommandTimeoutMs: 20000 },
  abortSignal: neverAborted(),
  ...(confinement ? { sandbox: confinement } : {})
});

describe.skipIf(process.platform !== "linux")("commands in the sandbox", () => {
  it("runs a command confined, and says which sandbox", async ({ skip }) => {
    if (!availability.available) skip();
    const result = await new ProcessManager().start({ executable: "node", args: ["build.js"], cwd: workspace, source: "AGENT" }, { sandbox });
    expect(result).toMatchObject({ exitCode: 0, sandbox: "bubblewrap" });
    expect(fs.readFileSync(path.join(workspace, "out.txt"), "utf8")).toBe("built");
  });

  it("stops a write outside the workspace, and tells the model why it failed and what to do", async ({ skip }) => {
    if (!availability.available) skip();
    const result: any = await new TerminalTool().execute({ executable: "node", args: ["escape.js"] }, context(sandbox));
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/EROFS|read-only file system/i);
    expect(result.sandboxNote).toMatch(/outsideSandbox: true/);
    expect(fs.existsSync(path.join(outside, "pwned.txt"))).toBe(false);
  });

  it("runs unconfined only when the call says outsideSandbox (the orchestrator has asked a person by then)", async ({ skip }) => {
    if (!availability.available) skip();
    const result: any = await new TerminalTool().execute({ executable: "node", args: ["escape.js"], outsideSandbox: true }, context(sandbox));
    expect(result).toMatchObject({ exitCode: 0, outsideSandbox: true });
    expect(result.sandbox).toBeUndefined();
    expect(fs.existsSync(path.join(outside, "pwned.txt"))).toBe(true);
    fs.rmSync(path.join(outside, "pwned.txt"));
  });

  it("kills a sandboxed command on timeout, with everything it started", async ({ skip }) => {
    if (!availability.available) skip();
    const marker = `comu-sleep-${process.pid}-${Date.now()}`;
    fs.writeFileSync(path.join(workspace, "hang.js"), `require("child_process").spawn("sleep", ["300"], { argv0: ${JSON.stringify(marker)}, stdio: "ignore" }); setInterval(() => {}, 1000);\n`);
    const started = Date.now();
    const result = await new ProcessManager().start({ executable: "node", args: ["hang.js"], cwd: workspace, source: "AGENT" }, { sandbox, timeoutMs: 500 });
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(10000);
    await new Promise(r => setTimeout(r, 300));
    const left = execFileSync("ps", ["-eo", "args"], { encoding: "utf8" }).split("\n").filter(l => l.startsWith(marker));
    expect(left).toEqual([]);
  });
});

describe("a task that requires a sandbox it does not have", () => {
  const refuse: CommandConfinement = { kind: "refuse", reason: "bubblewrap is not installed." };

  it("does not run commands, and says why and what the way out is", async () => {
    await expect(new TerminalTool().execute({ executable: "node", args: ["build.js"] }, context(refuse))).rejects.toThrow(/SANDBOX_REQUIRED: bubblewrap is not installed\..*outsideSandbox: true/);
    await expect(new ProcessManager().start({ executable: "node", args: ["build.js"], cwd: workspace, source: "AGENT" }, { sandbox: refuse })).rejects.toThrow(/SANDBOX_REQUIRED/);
  });

  it("runs a command unconfined when told so: nothing pretends it was sandboxed", async () => {
    const result: any = await new TerminalTool().execute({ executable: "node", args: ["build.js"], outsideSandbox: true }, context(refuse));
    expect(result).toMatchObject({ exitCode: 0, outsideSandbox: true });
    expect(result.sandbox).toBeUndefined();
  });
});
