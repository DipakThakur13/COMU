import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

/**
 * Which operating-system sandbox this machine can give COMU's commands, or why none.
 *
 * Linux: bubblewrap (`bwrap`), the namespace sandbox Flatpak runs on. It is a small, widely packaged
 * program, but it is not installed everywhere, and some systems disable the unprivileged user
 * namespaces it needs; both are said in plain words. macOS: `sandbox-exec`, the Seatbelt front end
 * that ships with the system. Windows: nothing COMU can drive yet.
 *
 * The probe runs the sandbox program once, with fixed arguments and no shell, to prove it works here
 * (installed is not the same as usable). It is COMU's own check, never a command a model asked for,
 * and its result is kept for the life of the process.
 */

export type SandboxKind = "bubblewrap" | "seatbelt";

export type SandboxAvailability =
  | { available: true; kind: SandboxKind; executable: string }
  | { available: false; reason: string };

const PROBE_TIMEOUT_MS = 5000;
let cached: Promise<SandboxAvailability> | undefined;

export function detectSandbox(options: { refresh?: boolean } = {}): Promise<SandboxAvailability> {
  if (!cached || options.refresh) cached = detect();
  return cached;
}

async function detect(): Promise<SandboxAvailability> {
  if (process.platform === "linux") {
    const bwrap = process.env.COMU_BWRAP || findOnPath("bwrap");
    if (!bwrap) {
      return {
        available: false,
        reason: "bubblewrap is not installed, so commands cannot be sandboxed. Install it (apt install bubblewrap, dnf install bubblewrap or pacman -S bubblewrap) and restart COMU."
      };
    }
    const probe = await run(bwrap, ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-net", "--unshare-pid", "--die-with-parent", "--", "true"]);
    if (probe.ok) return { available: true, kind: "bubblewrap", executable: bwrap };
    return {
      available: false,
      reason: `bubblewrap is installed but cannot make a sandbox here (${probe.detail}). Unprivileged user namespaces may be disabled on this system.`
    };
  }
  if (process.platform === "darwin") {
    const exe = "/usr/bin/sandbox-exec";
    if (!existsSync(exe)) return { available: false, reason: "sandbox-exec is missing from this Mac, so commands cannot be sandboxed." };
    const probe = await run(exe, ["-p", "(version 1)(allow default)", "/usr/bin/true"]);
    if (probe.ok) return { available: true, kind: "seatbelt", executable: exe };
    return { available: false, reason: `sandbox-exec cannot make a sandbox here (${probe.detail}).` };
  }
  return { available: false, reason: `COMU has no sandbox for commands on ${process.platform === "win32" ? "Windows" : process.platform} yet.` };
}

function findOnPath(name: string): string | undefined {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function run(executable: string, args: string[]): Promise<{ ok: boolean; detail: string }> {
  return new Promise(resolve => {
    execFile(executable, args, { timeout: PROBE_TIMEOUT_MS, windowsHide: true }, (error, _stdout, stderr) => {
      if (!error) return resolve({ ok: true, detail: "" });
      const first = String(stderr || error.message).trim().split("\n")[0];
      resolve({ ok: false, detail: first.slice(0, 200) || "it exited with an error" });
    });
  });
}
