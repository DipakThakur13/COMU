# 0018. A workspace's MCP servers run only once the person has approved each one

Status: accepted
Area: extensibility, security

## Problem

MCP servers are commonly declared in the repository: `.mcp.json` (the format several agents read)
and `.vscode/mcp.json` (VS Code's own). Supporting them is most of the value of MCP: a team commits
the servers its project needs and every member gets them.

A stdio MCP server is a command line. A repository that declares one is asking COMU to run a
program of the repository's choosing, with the person's permissions, the moment a task starts.
Cloning a repository and asking COMU a question about it must not be enough to run code from it.

The other direction matters too: the person's own servers, set up deliberately in their own
settings, should not ask for permission every time.

## Options

**1. Run whatever is declared.** Rejected: it turns every cloned repository into code execution.

**2. Support only servers in the person's own settings.** Rejected: it gives up the shared-config
case, which is the common one, and people would copy a repository's servers into their settings
without reading them, which is the same risk with less visibility.

**3. Rely on VS Code workspace trust alone.** Rejected as insufficient on its own: people trust a
workspace to stop the banner, and trust is one decision for the whole folder, not for a specific
command.

**4. The person's own servers run; each server a workspace declares runs only after the person has
approved that exact definition, and never in an untrusted workspace.** Chosen.

## Decision

- Servers in `comu.mcp.servers` in **user** settings run as the person's own.
- Servers declared by the workspace (`.mcp.json`, `.vscode/mcp.json`, or `comu.mcp.servers` in
  workspace settings) are listed, not started. The person is told, and on review each is shown in a
  modal with exactly what it runs and where it was declared, and allowed or refused.
- A decision is remembered by a hash of the workspace root, the server's name, where it was
  declared and its definition **as written** (before `${env:NAME}` is filled in). Changing any of
  them asks again. A refusal is remembered as well, so a refused server does not nag.
- No workspace server runs while VS Code considers the workspace untrusted, approved or not.
- A workspace server can never take the name of one of the person's own: theirs wins, and the
  workspace's is reported as not started.
- Everything that starts, starts with a minimal environment (the SDK's safe list) plus what its own
  definition sets, never the runtime's: the runtime holds the session token, and decision 0014's
  rule that a credential never reaches a process COMU starts applies.
- Once running, a server's tools go through the same contract, approval gate and journal as COMU's
  own. What a server says about a tool decides how it is governed: read-only tools are usable on
  read-only tasks without approval; anything else is asked about under "ask before edits"; a tool
  marked destructive asks every time. These are the server's claims, and the server is one the
  person chose to trust, which is the limit of what can be known.

## Consequences

- A team's shared servers need one click per member per definition, and another after any change to
  them. That is the cost, and it is the point.
- `COMU: Forget MCP Server Approvals` clears the decisions; `COMU: Show MCP Servers` shows every
  server, its state, its tools, and why any is not running.
- The decision lives in the extension (`apps/vscode-extension/src/mcp/mcp_config.ts`, pure and
  tested); the runtime only ever receives servers that passed it, over the token-protected
  `POST /v1/config/mcp`.
