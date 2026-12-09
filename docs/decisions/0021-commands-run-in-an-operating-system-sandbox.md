# 0021. Commands run in an operating-system sandbox, and leaving it is always a person's decision

Status: accepted
Area: security, tools

## Problem

COMU's command policy decides which programs may run: no shell, a list of development tools, git by
subcommand. It cannot decide what a program does once it runs, and the programs that matter most are
the repository's own. `run_tests` runs whatever `package.json`, `Makefile` or `pyproject.toml` says;
a cloned repository's test script can read `~/.ssh`, post `~/.aws/credentials` anywhere, or write to
`~/.bashrc`. In `ask` mode a person sees each command, but only its name (`npm test`), not what it
will do. In `auto` mode nobody sees it. That is why the field's most praised agents sandbox
commands, and why people who turn on auto-approve without one are right to be nervous.

## Options

**1. A longer command policy.** Rejected: it is the same blind spot. `npm test` is on every list.

**2. Containers (Docker, Podman).** Rejected as the default. They need a daemon that is often absent,
an image that matches the project's toolchain, and the daemon's socket is itself root-equivalent.

**3. The operating system's own sandbox, around every command, with a way out a person approves.**
Chosen. bubblewrap on Linux (unprivileged namespaces, what Flatpak uses), Seatbelt on macOS (ships
with the system); both start in milliseconds and run the project's real toolchain unchanged.

## Decision

- Every command a task runs, the model's and the project's checks (workers' included), runs in the
  task's sandbox: the whole file system readable, writable only at the workspace, a private
  temporary folder (the task's own, kept across its commands as `/tmp` and removed when the task
  ends: a file one command leaves there is there for the next, as it would be unconfined) and
  existing build caches; credentials and agent and container sockets hidden; no
  network unless the task allows it, loopback kept; its own PID, IPC and UTS namespaces.
- A failure the sandbox explains (read-only file system, no network) comes back with a note saying
  so. The way out is `outsideSandbox: true` on `execute_command`, which the approval gate always puts
  to a person, in every autonomy mode, with its own grants, and denies when nobody is watching.
- Modes: `auto` (default; unconfined with a recorded reason where there is no sandbox), `required`
  (commands refused without one) and `off`. The runtime resolves the mode against the machine per
  task and records the outcome as `task.sandbox`.
- The governed git tools, MCP stdio servers and COMU's own sandbox probe are outside it, and say so. (MCP stdio servers have since been brought inside it: decision 0022.)

## Consequences

- Auto mode becomes reasonable on an untrusted repository: the worst a test script can do is to the
  workspace, which undo and git already cover, not to the user's keys, home folder or network.
- Build caches stay writable because Go, Cargo, Gradle, npm and pip fail without them, even offline.
  A malicious command could poison such a cache for later builds; that is the price of builds that
  work, recorded here. The credential files inside caches are hidden.
- Network is off by default, so installing packages needs `comu.sandbox.network`, `--sandbox-network`,
  or an approved command outside the sandbox.
- On Windows, and on Linux without bubblewrap, nothing changes in `auto` mode except a recorded
  reason; `required` refuses. A Windows sandbox (AppContainer) is future work.
- The Seatbelt profile follows the same rules but is not exercised by this repository's CI, which has
  no macOS runner. The bubblewrap sandbox is tested for real: writes outside the workspace, reading
  keys and tokens, reaching a socket, the network, `/tmp`, and killing on timeout.
