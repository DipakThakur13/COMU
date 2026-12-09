import { existsSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CommandConfinement } from "@comu/tool-core";
import type { SandboxAvailability } from "./detect.js";

/**
 * What a sandboxed command may touch.
 *
 * - Readable: the whole file system (compilers, interpreters and the project's dependencies live all
 *   over it), except the credentials below.
 * - Writable: the workspace, a private temporary folder, and the build caches that exist in the
 *   home folder. Go, Cargo, Gradle, npm and pip fail outright when they cannot write their caches,
 *   even for an offline build or a test run, so they stay writable; they are caches, not secrets, and
 *   the credential files inside them are hidden anyway.
 * - Hidden: SSH and GPG keys, cloud and container credentials, registry tokens, git credential
 *   stores, and COMU's own data (sessions hold whole conversations). A command sees an empty folder
 *   or an empty file in their place.
 * - Sockets: a read-only file system does not stop a program connecting to a Unix socket, and the
 *   ones on a developer's machine are keys in all but name: the SSH and GPG agents sign with the
 *   user's keys, Docker's socket is the whole machine. The per-user runtime folder, the container
 *   engines' sockets, the system bus and wherever SSH_AUTH_SOCK points are hidden like credentials.
 *   (Sockets in /tmp are already out of reach: the sandbox has a /tmp of its own, the task's.)
 * - Network: off unless asked for. Loopback still works, so a test can start a server and talk to it.
 *
 * Only paths that exist are listed: a sandbox cannot bind what is not there, and nothing needs hiding
 * that does not exist.
 */

export interface ConfinementRequest {
  workspaceRoot: string;
  network: boolean;
  /** The home folder whose caches and credentials are considered. Defaults to the user's. */
  home?: string;
  /** COMU's own data folder (sessions, caches), hidden from commands. */
  dataDir?: string;
  /**
   * A private temporary folder for this task, kept across its commands and removed with it. Seatbelt
   * points TMPDIR at it; bubblewrap mounts it as the command's /tmp.
   */
  tmpDir?: string;
  /** More paths to hide. Test seam. */
  extraHidden?: string[];
  /** More folders to keep writable, besides the workspace: an MCP server's other workspace folders. */
  extraWritable?: string[];
}

/** Build caches under the home folder that commands may write. */
export const CACHE_DIRS = [
  ".cache",
  ".npm",
  ".pnpm-store",
  ".local/share/pnpm",
  ".yarn",
  ".bun",
  ".cargo",
  "go/pkg",
  ".gradle",
  ".m2",
  ".nuget/packages",
  "Library/Caches"
];

/** Credentials under the home folder that commands may not read. */
export const CREDENTIAL_PATHS = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".azure",
  ".config/gcloud",
  ".kube",
  ".docker",
  ".netrc",
  ".npmrc",
  ".yarnrc.yml",
  ".pypirc",
  ".git-credentials",
  ".config/git/credentials",
  ".config/gh",
  ".config/hub",
  ".cargo/credentials",
  ".cargo/credentials.toml",
  ".gradle/gradle.properties",
  ".m2/settings.xml",
  ".nuget/NuGet/NuGet.Config",
  ".terraform.d",
  ".password-store",
  ".config/op",
  "Library/Keychains"
];

/** System places that hold sockets which would hand a command more than its sandbox. */
export const SOCKET_PATHS = ["/run/user", "/run/docker.sock", "/var/run/docker.sock", "/run/containerd", "/run/podman", "/run/dbus", "/var/run/dbus", "/run/snapd.socket"];

/** Variables that point a program at those sockets, removed from a sandboxed command's environment. */
export const SOCKET_VARIABLES = ["SSH_AUTH_SOCK", "SSH_AGENT_PID", "GPG_AGENT_INFO", "DBUS_SESSION_BUS_ADDRESS", "DOCKER_HOST"];

export function buildConfinement(availability: Extract<SandboxAvailability, { available: true }>, request: ConfinementRequest): Extract<CommandConfinement, { kind: "bubblewrap" | "seatbelt" }> {
  const home = request.home ?? os.homedir();
  const workspace = real(request.workspaceRoot);
  const writable = unique([
    workspace,
    ...(request.extraWritable ?? []).filter(existsSync).map(real),
    // Seatbelt writes the task's temporary folder where it is; bubblewrap mounts it at /tmp instead.
    ...(request.tmpDir && availability.kind === "seatbelt" ? [real(request.tmpDir)] : []),
    ...CACHE_DIRS.map(d => path.join(home, d)).filter(existsSync).map(real)
  ]);
  // A credential folder that holds the workspace would hide the workspace itself: never hidden.
  const agent = process.env.SSH_AUTH_SOCK;
  const hidden = unique([
    ...CREDENTIAL_PATHS.map(p => path.join(home, p)),
    ...(request.dataDir ? [request.dataDir] : []),
    ...SOCKET_PATHS,
    ...(agent ? [agent] : []),
    ...(request.extraHidden ?? [])
  ])
    .filter(existsSync)
    .map(real)
    .filter(h => !isWithin(workspace, h));
  return {
    kind: availability.kind,
    executable: availability.executable,
    writable,
    hidden,
    network: request.network,
    ...(request.tmpDir ? { tmpDir: real(request.tmpDir) } : {})
  };
}

/** True when `inner` is `outer` or inside it. */
export function isWithin(inner: string, outer: string): boolean {
  const rel = path.relative(outer, inner);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function unique(list: string[]): string[] {
  return [...new Set(list)];
}
