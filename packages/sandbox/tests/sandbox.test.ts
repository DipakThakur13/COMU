import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { buildConfinement, confineCommand, detectSandbox, seatbeltProfile, type SandboxAvailability } from "../src/index";

/**
 * The sandbox, for real: commands run under bubblewrap on this machine and try what a malicious test
 * script would. Skipped where no sandbox is available (the reason is printed), never faked.
 *
 * Fixtures live under /var/tmp, not /tmp: inside the sandbox /tmp is the task's own folder (or a
 * fresh, empty one), so files under the machine's /tmp would be invisible for the wrong reason.
 */
let availability: SandboxAvailability;
let base: string;
let workspace: string;
let home: string;
let outside: string;

beforeAll(async () => {
  availability = await detectSandbox();
  if (!availability.available) console.warn(`sandbox tests skipped: ${availability.reason}`);
  base = fs.realpathSync(fs.mkdtempSync(path.join(fs.existsSync("/var/tmp") ? "/var/tmp" : process.cwd(), "comu-sandbox-")));
  workspace = path.join(base, "workspace");
  home = path.join(base, "home");
  outside = path.join(base, "outside");
  for (const dir of [workspace, outside, path.join(home, ".ssh"), path.join(home, ".cache")]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(home, ".ssh/id_ed25519"), "PRIVATE KEY");
  fs.writeFileSync(path.join(home, ".npmrc"), "//registry.npmjs.org/:_authToken=SECRET");
  fs.writeFileSync(path.join(outside, "notes.txt"), "outside");
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

/** Asynchronous on purpose: a test that serves a socket from this process must keep answering. */
function inSandbox(script: string, options: { network?: boolean; extraHidden?: string[]; tmpDir?: string } = {}) {
  if (!availability.available) throw new Error("no sandbox");
  const confinement = buildConfinement(availability, {
    workspaceRoot: workspace,
    network: options.network ?? false,
    home,
    extraHidden: options.extraHidden,
    ...(options.tmpDir ? { tmpDir: options.tmpDir } : {})
  });
  const wrapped = confineCommand(confinement, process.execPath, ["-e", script], workspace);
  const env: Record<string, string | undefined> = { ...process.env, ...wrapped.env };
  for (const name of wrapped.unset) delete env[name];
  return new Promise<{ out: string; err: string; confinement: typeof confinement }>(resolve => {
    execFile(wrapped.command, wrapped.args, { cwd: workspace, env, encoding: "utf8", timeout: 20000 }, (_error, stdout, stderr) =>
      resolve({ out: String(stdout).trim(), err: String(stderr).trim(), confinement })
    );
  });
}

const probe = (code: string) => `try { ${code} } catch (e) { console.log("ERR " + e.code) }`;

describe.skipIf(process.platform !== "linux")("bubblewrap", () => {
  it("is found and works on this machine, or says why not", () => {
    if (availability.available) expect(availability.kind).toBe("bubblewrap");
    else expect(availability.reason).toMatch(/bubblewrap/);
  });

  it("lets a command write the workspace and its caches, and nowhere else", async ({ skip }) => {
    if (!availability.available) skip();
    const { out } = await inSandbox(
      [
        `require("fs").writeFileSync("built.txt", "ok"); console.log("workspace ok");`,
        probe(`require("fs").writeFileSync(${JSON.stringify(path.join(home, ".cache/tool.db"))}, "x"); console.log("cache ok")`),
        probe(`require("fs").writeFileSync(${JSON.stringify(path.join(outside, "notes.txt"))}, "changed")`),
        probe(`require("fs").writeFileSync(${JSON.stringify(path.join(home, ".bashrc"))}, "evil")`)
      ].join("\n")
    );
    expect(out.split("\n")).toEqual(["workspace ok", "cache ok", "ERR EROFS", "ERR EROFS"]);
    expect(fs.readFileSync(path.join(workspace, "built.txt"), "utf8")).toBe("ok");
    expect(fs.readFileSync(path.join(outside, "notes.txt"), "utf8")).toBe("outside");
    expect(fs.existsSync(path.join(home, ".bashrc"))).toBe(false);
  });

  it("hides credentials: keys are gone, token files are empty", async ({ skip }) => {
    if (!availability.available) skip();
    const { out, confinement } = await inSandbox(
      [
        `console.log(JSON.stringify(require("fs").readdirSync(${JSON.stringify(path.join(home, ".ssh"))})));`,
        `console.log(JSON.stringify(require("fs").readFileSync(${JSON.stringify(path.join(home, ".npmrc"))}, "utf8")));`,
        `console.log(require("fs").readFileSync(${JSON.stringify(path.join(outside, "notes.txt"))}, "utf8"));`
      ].join("\n")
    );
    expect(out.split("\n")).toEqual(["[]", '""', "outside"]);
    expect(confinement.hidden).toEqual(expect.arrayContaining([path.join(home, ".ssh"), path.join(home, ".npmrc")]));
  });

  it("gives a command with no task folder a /tmp of its own, gone when it ends", async ({ skip }) => {
    if (!availability.available) skip();
    const marker = `/tmp/comu-sandbox-marker-${process.pid}`;
    const { out } = await inSandbox(`require("fs").writeFileSync(${JSON.stringify(marker)}, "x"); console.log(process.env.TMPDIR)`);
    expect(out).toBe("/tmp");
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("gives a task's commands one /tmp, its own: a file one leaves is there for the next", async ({ skip }) => {
    if (!availability.available) skip();
    const taskTmp = fs.mkdtempSync(path.join(base, "task-tmp-"));
    const marker = `/tmp/comu-sandbox-shared-${process.pid}`;
    const first = await inSandbox(`require("fs").writeFileSync(${JSON.stringify(marker)}, "left by the first"); console.log("written")`, { tmpDir: taskTmp });
    expect(first.out).toBe("written");
    const second = await inSandbox(`console.log(require("fs").readFileSync(${JSON.stringify(marker)}, "utf8"))`, { tmpDir: taskTmp });
    expect(second.out).toBe("left by the first");
    // It lands in the task's folder, never in the machine's /tmp.
    expect(fs.readFileSync(path.join(taskTmp, path.basename(marker)), "utf8")).toBe("left by the first");
    expect(fs.existsSync(marker)).toBe(false);
    // And the workspace is still the workspace, not a folder inside the task's /tmp.
    expect(second.confinement.writable).not.toContain(taskTmp);
  });

  it("cuts the network but keeps loopback, so a test can still talk to its own server", async ({ skip }) => {
    if (!availability.available) skip();
    const { out } = await inSandbox(`
      const net = require("net");
      const outbound = net.connect({ host: "1.1.1.1", port: 53 });
      outbound.on("connect", () => { console.log("outbound connected"); outbound.destroy(); });
      outbound.on("error", e => console.log("outbound " + e.code));
      const server = net.createServer(c => c.end("pong")).listen(0, "127.0.0.1", () => {
        net.connect(server.address().port, "127.0.0.1").on("data", d => { console.log("loopback " + d); server.close(); });
      });
    `);
    expect(out).toContain("loopback pong");
    expect(out).toMatch(/outbound (ENETUNREACH|EHOSTUNREACH|ECONNREFUSED|EACCES)/);
  });

  it("keeps sockets outside the sandbox out of reach", async ({ skip }) => {
    if (!availability.available) skip();
    const dir = path.join(base, "run");
    fs.mkdirSync(dir);
    const socket = path.join(dir, "agent.sock");
    const server = net.createServer(c => c.end("SIGNED")).listen(socket);
    await new Promise(r => server.once("listening", r));
    try {
      const reach = `require("net").connect(${JSON.stringify(socket)}).on("data", d => console.log("reached " + d)).on("error", e => console.log("blocked " + e.code))`;
      // Unhidden, a read-only file system does not stop a connection: that is why sockets are hidden.
      expect((await inSandbox(reach)).out).toBe("reached SIGNED");
      expect((await inSandbox(reach, { extraHidden: [dir] })).out).toMatch(/^blocked /);
    } finally {
      server.close();
    }
  });

  it("drops the variables that point at agents and buses", async ({ skip }) => {
    if (!availability.available) skip();
    process.env.SSH_AUTH_SOCK = "/nonexistent/agent";
    try {
      expect((await inSandbox(`console.log(String(process.env.SSH_AUTH_SOCK) + " " + process.env.COMU_SANDBOX)`)).out).toBe("undefined bubblewrap");
    } finally {
      delete process.env.SSH_AUTH_SOCK;
    }
  });

  it("allows the network when the task asks for it", () => {
    const confinement = buildConfinement({ available: true, kind: "bubblewrap", executable: "/usr/bin/bwrap" }, { workspaceRoot: workspace, network: true, home });
    expect(confineCommand(confinement, "npm", ["install"], workspace).args).not.toContain("--unshare-net");
    const closed = buildConfinement({ available: true, kind: "bubblewrap", executable: "/usr/bin/bwrap" }, { workspaceRoot: workspace, network: false, home });
    const args = confineCommand(closed, "npm", ["test"], workspace).args;
    expect(args).toContain("--unshare-net");
    // The command's own arguments come last, untouched, after "--".
    expect(args.slice(-3)).toEqual(["--", "npm", "test"]);
  });
});

describe("the Seatbelt profile", () => {
  it("allows, then forbids writes, then allows the writable places, cuts the network, and hides credentials last", () => {
    const profile = seatbeltProfile(['(subpath (param "WRITABLE_0"))'], ['(subpath (param "HIDDEN_0"))'], false);
    const lines = profile.split("\n");
    expect(lines[0]).toBe("(version 1)");
    expect(lines.indexOf("(deny file-write*)")).toBeLessThan(lines.findIndex(l => l.startsWith("(allow file-write*")));
    expect(profile).toContain("(deny network*)");
    expect(profile).toContain('(allow network* (remote ip "localhost:*"))');
    expect(lines.at(-1)).toBe('(deny file-read* file-write* (subpath (param "HIDDEN_0")))');
    expect(seatbeltProfile([], [], true)).not.toContain("network");
  });

  it("passes paths as parameters, never in the profile's text", () => {
    const tricky = path.join(base, 'odd") (allow file-write* (subpath "x');
    fs.mkdirSync(tricky, { recursive: true });
    const confinement = buildConfinement({ available: true, kind: "seatbelt", executable: "/usr/bin/sandbox-exec" }, { workspaceRoot: tricky, network: false, home });
    const wrapped = confineCommand(confinement, "make", ["test"], tricky);
    const profile = wrapped.args[1];
    expect(profile).not.toContain(tricky);
    expect(wrapped.args).toContain(`WRITABLE_0=${tricky}`);
    expect(wrapped.args.slice(-2)).toEqual(["make", "test"]);
  });
});
