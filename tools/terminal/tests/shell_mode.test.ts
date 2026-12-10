import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { CommandPolicy } from "../src/policy";
import { TerminalTool, commandTimeoutMs } from "../src/terminal_tool";
import { shellInvocation } from "@comu/tool-core";

/**
 * The model runs shell command lines, as it does in every agent that codes well: tests piped through
 * tail, `cd pkg && npm test`, `python3 -c` to try a function. The sandbox (and asking, when it is
 * on) is the boundary; the policy keeps the rules that do not depend on one.
 */
const policy = new CommandPolicy();
const allow = (line: string, outsideSandbox = false) => policy.evaluateShell(line, { outsideSandbox }).decision;

describe("the shell command policy", () => {
  it("allows ordinary development lines, pipes and chains included", () => {
    for (const line of [
      "npm test 2>&1 | tail -40",
      "cd packages/api && npm run build",
      "python3 -m unittest discover -s tests",
      "python3 -c 'import dedupe; print(dedupe.find_duplicates([], \"k\"))'",
      "node -e \"console.log(1)\"",
      "ls -la src; cat README.md",
      "git status && git diff --stat",
      "rm -rf build dist",
      "CI=1 npm test",
      "grep -rn TODO src | head"
    ]) {
      expect(allow(line), line).toBe("ALLOW");
    }
  });

  it("keeps git changes for the governed git tools, wherever they sit in the line", () => {
    expect(allow("git commit -am wip")).toBe("DENY");
    expect(allow("npm test && git push")).toBe("DENY");
    expect(allow("git status; git reset --hard HEAD~1")).toBe("DENY");
    expect(policy.evaluateShell("git add -A").reason).toMatch(/governed git tools/);
  });

  it("refuses privilege changes, disk tools and deletions outside the workspace", () => {
    expect(allow("sudo apt-get install x")).toBe("DENY");
    expect(allow("mkfs.ext4 /dev/sda1")).toBe("DENY");
    expect(allow("rm -rf /")).toBe("DENY");
    expect(allow("rm -rf ~/projects")).toBe("DENY");
    expect(allow("rm -rf ../other")).toBe("DENY");
    expect(allow("rm -rf .")).toBe("DENY");
    expect(allow("echo ok && rm -rf $HOME")).toBe("DENY");
  });

  it("lets rm take a full path inside the workspace, and the task's own /tmp under bubblewrap", () => {
    const root = path.resolve("/work/project");
    const inWorkspace = (line: string, privateTmp = false) => policy.evaluateShell(line, { workspaceRoot: root, privateTmp }).decision;
    expect(inWorkspace(`rm -rf ${path.join(root, "test-data")} && mkdir -p ${path.join(root, "test-data")}`)).toBe("ALLOW");
    expect(inWorkspace("rm -rf build/../dist")).toBe("ALLOW");
    expect(inWorkspace(`rm -rf ${root}`)).toBe("DENY");
    expect(inWorkspace(`rm -rf ${root}/`)).toBe("DENY");
    expect(inWorkspace(`rm -rf ${path.join(root, "..", "other")}`)).toBe("DENY");
    expect(inWorkspace("rm -rf build/../..")).toBe("DENY");
    expect(inWorkspace("rm -rf /work/project-other")).toBe("DENY");
    expect(inWorkspace("rm -rf /")).toBe("DENY");
    expect(inWorkspace("rm -rf *")).toBe("DENY");
    // /tmp is the task's own only under bubblewrap; elsewhere it is the machine's.
    expect(inWorkspace("rm -rf /tmp/test-dry-run", true)).toBe("ALLOW");
    expect(inWorkspace("rm -rf /tmp/test-dry-run")).toBe("DENY");
    expect(inWorkspace("rm -rf /tmp/../etc", true)).toBe("DENY");
    expect(inWorkspace("rm -rf /tmp", true)).toBe("DENY");
    expect(policy.evaluateShell("rm -rf /etc", { workspaceRoot: root }).reason).toMatch(/inside the workspace/);
  });

  it("needs a person's say-so for the network, and never publishes", () => {
    expect(allow("curl https://example.com")).toBe("DENY");
    expect(allow("curl https://example.com", true)).toBe("ALLOW");
    expect(allow("npm publish")).toBe("DENY");
  });

  it("does not split on operators inside quotes", () => {
    expect(CommandPolicy.simpleCommands("echo 'a; git push' && ls")).toEqual([["echo", "a; git push"], ["ls"]]);
    expect(allow("echo 'git push is not run here'")).toBe("ALLOW");
    expect(CommandPolicy.simpleCommands("a $(git push) b")).toEqual([["a"], ["git", "push"], ["b"]]);
  });
});

describe("the terminal tool's shell mode", () => {
  const tool = new TerminalTool();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "comu-shell-")));
  const ctx = { taskId: "t", workspace: { rootPath: root }, limits: {}, permissions: { capabilities: { execute: "ALLOW" } } } as any;

  it("runs a line with pipes and chains in the workspace and returns its exit code and output", async () => {
    fs.writeFileSync(path.join(root, "words.txt"), "beta\nalpha\n");
    const r: any = await tool.execute({ command: "sort words.txt | head -1 && echo done" }, ctx);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe("alpha\ndone\n");
  });

  it("reports a failing command's exit code instead of throwing", async () => {
    const r: any = await tool.execute({ command: "echo oops >&2; exit 3" }, ctx);
    expect(r.exitCode).toBe(3);
    expect(r.stderr).toContain("oops");
  });

  it("refuses what the policy refuses, saying why", async () => {
    await expect(tool.execute({ command: "git push" }, ctx)).rejects.toThrow(/COMMAND_DENIED: .*governed git tools/);
  });

  it("stops a command at its timeout and says how to give it longer", async () => {
    await expect(tool.execute({ command: "sleep 5", timeout: 1 }, ctx)).rejects.toThrow(/COMMAND_TIMEOUT: stopped after 1s with no output\. A test or a check that runs this long is usually stuck.*larger timeout/s);
  }, 10000);

  it("still runs an executable with an argument vector for COMU's own callers", async () => {
    const r: any = await tool.execute({ executable: "node", args: ["-v"] } as any, ctx);
    expect(r.exitCode).toBe(0);
  });

  it("asks for the command when given neither form", async () => {
    await expect(tool.execute({} as any, ctx)).rejects.toThrow(/give the command to run as `command`/);
  });

  it("offers the model the command form only", () => {
    expect(tool.inputSchema.required).toEqual(["command"]);
    expect(Object.keys(tool.inputSchema.properties)).not.toContain("executable");
  });
});

describe("how long a command may take", () => {
  it("uses what the call asks for, within 1 to 600 seconds, else the context's, else two minutes", () => {
    expect(commandTimeoutMs(30)).toBe(30_000);
    expect(commandTimeoutMs(5000)).toBe(600_000);
    expect(commandTimeoutMs(undefined, 45_000)).toBe(45_000);
    expect(commandTimeoutMs(undefined)).toBe(120_000);
  });

  it("starts a line with bash or sh on POSIX and cmd on Windows", () => {
    expect(shellInvocation("npm test", "win32")).toEqual({ executable: "cmd.exe", args: ["/d", "/s", "/c", "npm test"] });
    const posix = shellInvocation("npm test", "linux");
    expect(["bash", "sh"]).toContain(posix.executable);
    expect(posix.args).toEqual(["-c", "npm test"]);
  });
});
