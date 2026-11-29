# 0022. MCP servers run in the sandbox, and the CLI asks before starting a workspace's

Status: accepted
Area: extensibility, security

## Problem

Decision 0018 made a workspace's MCP servers run only once the person approves each exact
definition, and decision 0021 put every command COMU runs in an operating-system sandbox. Two gaps
were left between them:

- An approved stdio server was still unconfined. Approving `npx -y some-mcp` says "start this", not
  "let it read my SSH keys and write my home folder", and the person cannot see what the package does
  once it runs, for as long as COMU runs.
- The CLI started no MCP servers at all, so a task from the terminal could not use what the same task
  in VS Code could.

## Decision

- **Stdio servers run in the sandbox** (`@comu/sandbox`, the same policy as commands): credentials
  and agent sockets hidden; writable only at the server's own folder, the workspace folders, caches
  and a private `/tmp`. Unlike commands they keep the network by default, because most servers exist
  to reach one and `npx` must download them; a definition may set `"network": false`.
- **Only the person's own servers may opt out** (`"sandbox": false` in their user settings or their
  own config file). A workspace's definition can tighten its sandbox but never leave it: the flag is
  dropped where definitions are read, and the runtime honours it only for user-scoped servers.
- **The modes are the commands' modes.** `required` without a sandbox does not start a stdio server
  and says why; `auto` starts it unconfined with the reason in its status; `off` is off. How a server
  is confined is part of its identity, so a change restarts it.
- **The CLI applies the extension's trust rule**, now in `@comu/mcp-config`. The person's servers
  (`~/.config/comu/mcp.json`, and `comu.mcp.servers` in VS Code's user settings) start; a workspace's
  are asked about once, in a terminal, with what they run, and the answer is kept in COMU's data folder
  by definition (a changed definition asks again). Without a terminal an unapproved server is not
  started, and the run says so.

## Consequences

- A malicious or compromised MCP package can no longer read the person's keys or write outside its
  folders. With the network on it can still send what it can read, which is the workspace and other
  non-hidden files; a definition that needs no network should say so.
- The CLI reads VS Code's user settings file to find the person's servers. It is a file COMU does not
  own, so it is read leniently and never written.
- HTTP servers are untouched: they are not processes COMU starts.
