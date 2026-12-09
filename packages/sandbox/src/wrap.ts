import { chmodSync, existsSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CommandConfinement } from "@comu/tool-core";
import { SOCKET_VARIABLES } from "./policy.js";

/**
 * A command, wrapped in the sandbox its task runs under.
 *
 * Still no shell: the result is an executable and an argument list, and the command's own arguments
 * are passed through untouched, after the sandbox's options. Seatbelt paths travel as parameters
 * (-D), never spliced into the profile's text, so no path can change what the profile says.
 */

export interface ConfinedCommand {
  command: string;
  args: string[];
  /** Variables the sandboxed command should see on top of its own. */
  env: Record<string, string>;
  /** Variables it must not see: they point at sockets outside its sandbox. */
  unset: string[];
}

type Sandbox = Extract<CommandConfinement, { kind: "bubblewrap" | "seatbelt" }>;

export function confineCommand(sandbox: Sandbox, command: string, args: string[], cwd: string): ConfinedCommand {
  return sandbox.kind === "bubblewrap" ? bubblewrap(sandbox, command, args, cwd) : seatbelt(sandbox, command, args);
}

function bubblewrap(sandbox: Sandbox, command: string, args: string[], cwd: string): ConfinedCommand {
  const argv = [
    // Everything readable, nothing writable...
    "--ro-bind", "/", "/",
    "--dev", "/dev",
    "--proc", "/proc",
    // ...a /tmp of its own: the task's private folder when it has one, so a file one command leaves
    // there is still there for the next (a model tests a CLI that way), or else an empty one that
    // goes with the command. Never the machine's /tmp, which holds other programs' sockets...
    ...(sandbox.tmpDir ? ["--bind", sandbox.tmpDir, "/tmp"] : ["--tmpfs", "/tmp"])
  ];
  // ...then the writable places, bound over that...
  for (const dir of sandbox.writable) if (existsSync(dir)) argv.push("--bind", dir, dir);
  // ...and the credentials covered last, so nothing above can uncover them.
  for (const secret of sandbox.hidden) {
    if (!existsSync(secret)) continue;
    if (statSync(secret).isDirectory()) argv.push("--tmpfs", secret);
    // An empty file, not /dev/null: a device node there reads as "permission denied", and tools
    // that read their config at start (npm reads ~/.npmrc) would fail instead of finding it empty.
    else argv.push("--ro-bind", emptyFile(), secret);
  }
  if (!sandbox.network) argv.push("--unshare-net");
  argv.push(
    "--unshare-pid",
    "--unshare-ipc",
    "--unshare-uts",
    // The command dies with COMU, and cannot reach the terminal COMU was started from.
    "--die-with-parent",
    "--new-session",
    "--chdir", cwd,
    "--",
    command,
    ...args
  );
  return { command: sandbox.executable, args: argv, env: { TMPDIR: "/tmp", COMU_SANDBOX: "bubblewrap" }, unset: SOCKET_VARIABLES };
}

let empty: string | undefined;

/** One empty, read-only file per process, laid over hidden files. */
function emptyFile(): string {
  if (empty && existsSync(empty)) return empty;
  const dir = mkdtempSync(path.join(os.tmpdir(), "comu-sandbox-"));
  empty = path.join(dir, "empty");
  writeFileSync(empty, "");
  chmodSync(empty, 0o444);
  return empty;
}

function seatbelt(sandbox: Sandbox, command: string, args: string[]): ConfinedCommand {
  const params: string[] = [];
  const param = (prefix: string, value: string, index: number) => {
    params.push("-D", `${prefix}${index}=${value}`);
    return `(param "${prefix}${index}")`;
  };
  const writable = sandbox.writable.map((dir, i) => `(subpath ${param("WRITABLE_", dir, i)})`);
  const hidden = sandbox.hidden.map((p, i) => {
    const isDir = existsSync(p) && statSync(p).isDirectory();
    return `(${isDir ? "subpath" : "literal"} ${param("HIDDEN_", p, i)})`;
  });
  return {
    command: sandbox.executable,
    args: ["-p", seatbeltProfile(writable, hidden, sandbox.network), ...params, command, ...args],
    env: { ...(sandbox.tmpDir ? { TMPDIR: sandbox.tmpDir } : {}), COMU_SANDBOX: "seatbelt" },
    unset: SOCKET_VARIABLES
  };
}

/**
 * The Seatbelt profile. Rules later in a profile take precedence over earlier ones, so it reads in
 * the same order as the bubblewrap arguments: allow, forbid writes, allow the writable places, cut the
 * network (keeping loopback), and hide the credentials last.
 */
export function seatbeltProfile(writable: string[], hidden: string[], network: boolean): string {
  const lines = [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write* ${[...writable, '(literal "/dev/null")', '(literal "/dev/zero")', '(literal "/dev/tty")', '(literal "/dev/dtracehelper")', '(subpath "/dev/fd")', '(regex #"^/dev/ttys[0-9]+$")'].join(" ")})`
  ];
  // Without the network, Unix sockets are cut too (the agents', Docker's); loopback IP stays.
  if (!network) {
    lines.push("(deny network*)", '(allow network* (remote ip "localhost:*"))', '(allow network-bind (local ip "localhost:*"))');
  }
  if (hidden.length > 0) lines.push(`(deny file-read* file-write* ${hidden.join(" ")})`);
  return lines.join("\n");
}
