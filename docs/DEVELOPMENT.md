# COMU Development & Contribution Guide

## 1. Prerequisites

- **Node.js**: >= 20.0.0
- **PNPM**: >= 8.0.0
- **TypeScript**: 5.x
- **VS Code**: >= 1.85.0 (for extension development)

---

## 2. Monorepo Setup

Install dependencies:
```bash
pnpm install
```

Build all packages and apps:
```bash
pnpm build
```

Run TypeScript typecheck across all projects:
```bash
pnpm typecheck
```

---

## 3. Running Tests

Run the full Vitest unit and E2E test suite:
```bash
pnpm vitest run
```

Run targeted package tests:
```bash
# Planning Engine tests
pnpm --filter @comu/planning-engine test

# Verification Engine tests
pnpm --filter @comu/verification-engine test

# Diagnostics Engine tests
pnpm --filter @comu/diagnostics-engine test

# Repair Engine tests
pnpm --filter @comu/repair-engine test

# Agent Core tests
pnpm --filter @comu/agent-core test

# Milestone 6 E2E Scenarios
pnpm vitest run apps/agent-runtime/tests/m6_e2e.test.ts

# Milestone 7 Packages & E2E Scenarios
pnpm --filter @comu/memory-engine test
pnpm --filter @comu/tool-web-docs test
pnpm vitest run tools/git
pnpm vitest run apps/agent-runtime/tests/m7_e2e.test.ts
```

---

## 4. Running the Local Development Runtime

Start the Agent Runtime server locally:
```bash
COMU_RUNTIME_TOKEN=<any-long-random-string> pnpm --filter @comu/agent-runtime dev
```
The server binds to `http://127.0.0.1:3456` only (or the configured `PORT`) and requires the token on every request as `Authorization: Bearer <token>`. If `COMU_RUNTIME_TOKEN` is not set, the runtime generates one and prints it once at startup. To let the VS Code extension attach to a runtime you started by hand, launch VS Code with the same `COMU_RUNTIME_TOKEN` in its environment; otherwise the extension spawns its own runtime with a fresh per-session token.

Every task request must carry the target `workspace.rootPath` (absolute, existing directory); the runtime never operates on its own working directory.

`src/main.ts` is the standalone entry: it reads the token, listens and handles `SIGTERM`/`SIGINT`. `src/server.ts` only builds the app (`createRuntimeApp`, `startRuntimeServer`) and starts nothing when imported, so the CLI can embed the runtime without a port being opened. The build still emits `dist/server.js`. After changing anything the runtime bundles, rebuild the extension's copy and check it is fresh:
```bash
pnpm --filter "@comu/agent-runtime..." build
node apps/vscode-extension/scripts/bundle_runtime.js
```

### Useful Endpoints:
- `POST /v1/tasks`: Create and start a task.
- `GET /v1/tasks/:id/events`: SSE event stream for streaming task events.
- `GET /v1/tasks/:id/plan`: Inspect current task plan.
- `GET /v1/tasks/:id/verification`: Inspect latest verification result.
- `GET /v1/tasks/:id/interactions`: List pending interactions.
- `POST /v1/tasks/:id/interactions/:interactionId/respond`: Submit approval or input response.
- `POST /v1/tasks/:id/cancel`: Cancel an active task.
- `GET /v1/workspace/memory`: Query persistent workspace conventions, lessons, and episodes.
- `POST /v1/workspace/memory`: Record user conventions with `USER_VERIFIED` trust.
- `DELETE /v1/workspace/memory/:id`: Invalidate or delete memory entries.
- `GET /v1/tasks/:taskId/subagents`: Inspect supervised worker executions.

---

## 5. VS Code Extension Development

1. Open the repository root in VS Code.
2. Build the extension:
   ```bash
   pnpm --filter comu-ai build
   ```
3. Launch the Extension Development Host by pressing `F5` (or selecting "Run Extension" in the Debug view).
4. The COMU sidebar will appear in the primary activity bar.

---

## 6. The repository map (`packages/repo-map`)

Tags come from tree-sitter as WebAssembly (`@vscode/tree-sitter-wasm`, pinned exactly). Each language's definition query lives in `src/languages.ts`; `tests/languages.test.ts` has a sample per language, and a query with a node type the grammar does not have fails there, at load. Bump `QUERY_VERSION` when a query changes, so cached tags from the old one are not reused.

The binding and grammars are loaded at run time from one folder: `COMU_TREE_SITTER_DIR`, else `tree-sitter/` beside the bundle, else the package in `node_modules`. `scripts/copy_grammars.js <dir>` puts them beside a bundle; the extension's `bundle_runtime.js` and the CLI build call it, and the copies are not committed. When changing the ranking, look at a real map as well as the tests: build one of this repository with and without a focus (`buildRepoMap({ root, maxTokens: 700, focus: { text } })`) and read it. Most of the ranking rules were found that way.

## 7. The sandbox (`packages/sandbox`)

On Linux the sandbox is bubblewrap: install it (`apt install bubblewrap`) to run its tests for real; without it they are skipped, saying why, and tasks run unconfined in `auto` mode. The tests run commands under bubblewrap and check what they cannot do (write outside the workspace, read keys and tokens, reach a socket or the network). Their fixtures live under `/var/tmp`, because inside the sandbox `/tmp` is a fresh, empty folder and a fixture there would be invisible for the wrong reason. The Seatbelt profile (macOS) is checked for structure only.

## 8. The CLI (`apps/cli`)

`comu` runs the runtime in its own process, on a random loopback port with a fresh token, and drives it over the same HTTP API the extension uses. Nothing in the CLI reimplements the agent: rows are printed from `@comu/ui-state`'s normalizer, so a new event type that gets a row in the panel gets a line in the terminal too.

```bash
pnpm --filter @comu/cli build          # apps/cli/dist/comu.js, everything bundled
node apps/cli/dist/comu.js help run
pnpm vitest run apps/cli               # arguments, rendering, and run/undo/models end to end
```

The end-to-end tests start the real runtime with a scripted model injected through `createApp`; only the model and the terminal are stand-ins. When changing what is printed, also run the built binary against a real (or local OpenAI-compatible) endpoint, in a pseudo-terminal for the approval prompt: streaming, piping into `head` and Ctrl-C behave differently there than in a test.

MCP servers come from `apps/cli/src/mcp.ts`, by the extension's rule (`@comu/mcp-config`); tests point `HOME` at a temporary folder so this machine's own settings are never read. What the CLI does not do: there is no editor to report diagnostics after edits, so none are waited for.

### Custom slash commands (`packages/agent-core/src/custom_commands.ts`)

`loadCustomCommands` reads `.comu/commands` and `.claude/commands` in the workspace, then `<config>/comu/commands` and `~/.claude/commands`; the first file of a name wins. The runtime expands `/name args` when a task starts (`findCommand`, `expandCommand`): the model gets the command's prompt, headed by the invocation, while `turn.started` and the saved conversation keep what was typed, so threads stay readable. `POST /v1/commands/list` is how every surface learns the names; the runtime's `commandsHome` option points the user folders elsewhere, and every test that builds a runtime sets it to a temporary folder. The surfaces' own commands (undo, clear, resume, ...) are reserved: a file with one of those names is reported and not used. Building a command never runs anything.

### Conversations (`packages/session-store/src/conversations.ts`)

A folder's current conversation is `<app data>/comu/workspaces/<key>/session.json`, where it always was, so everything that reads "the session" (turn context, undo, the panel's restore) means the current conversation. Earlier conversations are `<key>/sessions/<sessionId>.json`. Starting a new conversation or resuming one moves files by rename, so a crash leaves either the old arrangement or the new one. The runtime's `/v1/sessions/{list,new,resume}` refuse while a task runs in the folder, because that task records its turn into the current conversation when it ends.

Every surface sends the id of the conversation it shows with each task (`TaskRequest.sessionId`); the runtime makes it current first if another one is. That is what keeps two surfaces on one folder (the panel and an ACP thread, say) from writing into each other's conversation. Undo works on the current conversation, so each surface makes its own current before undoing. Empty conversations are kept, because an editor thread may still be open on one, but lists leave earlier empty ones out.

### The full-screen session (`apps/cli/src/tui`)

`comu` alone in a terminal opens `TuiApp` (`app.ts`): the same in-process runtime, with the thread built by the panel's own reducer (`reduceEvent`, `threadEntries`), so a row looks the same in both. The rest is split so most of it is pure and tested without a terminal:

- `text.ts`: widths as a terminal draws them (colour codes take none, wide characters two), cutting and wrapping without splitting either.
- `keys.ts`: bytes to keys, bracketed paste kept whole so a pasted newline never sends.
- `editor.ts`: the prompt being written, immutable, with history.
- `transcript.ts`: thread rows as lines, in the panel's vocabulary.
- `screen.ts`: `renderScreen(view, width, height)` gives exactly `height` lines, none wider than `width`, and where the cursor goes. Approvals and questions are a `Choice` in place of the prompt box.
- `app.ts`: keys, the runtime, and drawing. Only lines that changed are written. A choice ignores keys for 300 ms after it appears, so a key typed just before it cannot answer it.

```bash
pnpm vitest run apps/cli/tests/tui_render.test.ts   # text, keys, editor, screens at any size
pnpm vitest run apps/cli/tests/tui_app.test.ts      # the real runtime through a fake terminal
```

`tui_app.test.ts` reads the screen as a person would (`app.screenText()`) and waits for text to appear, never for a fixed time. Its scripted model and its `sessionStoreDir`, `dataDir` and `HOME` keep it off this machine's sessions and settings. Before a release, also drive the built binary in a real pseudo-terminal: send a message, approve, `/undo`, `/quit`. Then check that the terminal comes back (alternate screen and bracketed paste off). Raw mode, resizing and the alternate screen exist only there.

### The ACP agent (`apps/cli/src/acp`)

`comu acp` is COMU as an [Agent Client Protocol](https://agentclientprotocol.com) agent, version 1: newline-delimited JSON-RPC 2.0 on stdin and stdout, started by an editor. It uses the same in-process runtime as `comu run`.

- `jsonrpc.ts`: the peer. Requests go both ways, and a request's handler never blocks reading the next line: the editor's answer to a permission request arrives while the prompt that asked is still running.
- `translate.ts`: COMU's events and approvals in ACP's terms, and the editor's prompts in COMU's. It is pure. Tool kinds and titles, absolute locations, plan entries, permission options (never the grant of every write), and an edit shown as before and after (`applyUnifiedDiff` from `@comu/diff-engine`).
- `agent.ts`: the methods. Sessions are COMU's, one per folder (`sessionIdFor`), so `session/load` replays the stored turns. Modes map to COMU's mode and autonomy. A cancelled turn always ends `cancelled`, and a model or provider failure is a JSON-RPC error.
- `stdio.ts`: the wiring. Stdout carries protocol messages only; `COMU_DEBUG` logs to stderr.

```bash
pnpm vitest run apps/cli/tests/acp_translate.test.ts   # the peer and the translation
pnpm vitest run apps/cli/tests/acp_agent.test.ts       # end to end, with the protocol's own client
```

`acp_agent.test.ts` plays the editor with `@agentclientprotocol/sdk` (a dev dependency, pinned). It validates every message COMU sends against that package's published `schema/v1/schema.json`, method by method: session updates, permission requests, and each response against its method's response type. When upgrading the package, read `schema/v1/schema.json` for new required fields before anything else. The protocol's website may not be reachable from a sandboxed machine, but the package is.

Before a release, drive the built binary over real stdio as an editor would (initialize, `session/new`, a prompt that writes, approving the permission request, `/undo`, closing stdin). Check that every stdout line parses as JSON-RPC and that stderr stays empty: one stray log line on stdout breaks the editor's connection, and only the bundled binary can show it.
