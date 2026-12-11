import { existsSync } from "fs";
import { join, delimiter, win32 } from "path";

/** The shell a command line runs in: what the model is told, and how the line is started. */
export interface ShellInfo {
  kind: "bash" | "sh" | "cmd";
  executable: string;
}

/**
 * The shell command lines run in on this machine.
 *
 * bash where there is one, sh otherwise. On Windows, Git for Windows' bash when it is installed,
 * as Claude Code does there, and cmd.exe only when it is not: a model writes bash (`mkdir -p a/b`,
 * `ls -la`, `2>&1 | tail`), and in cmd.exe a COMU session on Windows spent a third of its commands
 * on syntax errors. WSL's `bash.exe` in System32 is never taken: it runs the line inside Linux,
 * where the workspace's paths are not what they are here. `COMU_SHELL` names a bash to use instead.
 */
export function findShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists?: (path: string) => boolean
): ShellInfo {
  if (exists) return platform === "win32" ? windowsShell(env, exists) : posixShell(env, exists);
  const key = `${platform}\u0000${env.COMU_SHELL ?? ""}\u0000${env.PATH ?? env.Path ?? ""}`;
  const known = found.get(key);
  if (known) return known;
  const shell = platform === "win32" ? windowsShell(env, existsSync) : posixShell(env, existsSync);
  found.set(key, shell);
  return shell;
}

/** How a shell line is started here. */
export function shellInvocation(line: string, platform: NodeJS.Platform = process.platform): { executable: string; args: string[] } {
  const shell = findShell(platform);
  if (shell.kind === "cmd") return { executable: shell.executable, args: ["/d", "/s", "/c", line] };
  return { executable: shell.executable, args: ["-c", line] };
}

const found = new Map<string, ShellInfo>();

function posixShell(env: NodeJS.ProcessEnv, exists: (path: string) => boolean): ShellInfo {
  const chosen = env.COMU_SHELL;
  if (chosen && exists(chosen)) return { kind: "bash", executable: chosen };
  const dirs = String(env.PATH ?? "").split(delimiter);
  return dirs.some(d => d && exists(join(d, "bash"))) ? { kind: "bash", executable: "bash" } : { kind: "sh", executable: "sh" };
}

function windowsShell(env: NodeJS.ProcessEnv, exists: (path: string) => boolean): ShellInfo {
  const chosen = env.COMU_SHELL;
  if (chosen && exists(chosen)) return { kind: "bash", executable: chosen };
  const roots = [env.ProgramFiles, env.ProgramW6432, env["ProgramFiles(x86)"], env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, "Programs")];
  for (const root of roots) {
    if (!root) continue;
    const candidate = win32.join(root, "Git", "bin", "bash.exe");
    if (exists(candidate)) return { kind: "bash", executable: candidate };
  }
  for (const dir of String(env.PATH ?? env.Path ?? "").split(";")) {
    if (!dir || isWslLauncherDir(dir)) continue;
    const candidate = win32.join(dir, "bash.exe");
    if (exists(candidate)) return { kind: "bash", executable: candidate };
  }
  return { kind: "cmd", executable: "cmd.exe" };
}

/** System32 and WindowsApps hold WSL's bash.exe, which runs the line inside Linux. */
function isWslLauncherDir(dir: string): boolean {
  const d = dir.toLowerCase().replace(/[\\/]+$/, "");
  return /[\\/]windows[\\/](system32|sysnative)$/.test(d) || /[\\/]windowsapps$/.test(d);
}
