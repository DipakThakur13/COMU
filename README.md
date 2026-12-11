<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/comu-logo-inverse.svg">
    <img src="brand/comu-logo.svg" alt="COMU" height="56">
  </picture>
</p>

# COMU — Open AI Software Engineering Workspace

<p align="center">
  <strong>COMU — Open-Source, Model-Agnostic AI Software Engineering Agent & Workspace for VS Code</strong>
</p>

<p align="center">
  <em>Understand your codebase. Plan architectural changes. Automate implementation. Verify results. Keep full control.</em>
</p>

<p align="center">

[![Version](https://img.shields.io/badge/Version-v0.4.0%20preview-orange.svg)](package.json)
[![Open Source](https://img.shields.io/badge/Open%20Source-Community%20Driven-brightgreen)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-blue)](https://www.typescriptlang.org/)
[![VS Code](https://img.shields.io/badge/VS%20Code-Extension%20v0.4.0-007ACC)](https://code.visualstudio.com/)
[![Tests](https://img.shields.io/badge/tests-832%20passing-brightgreen)](vitest.config.ts)
[![Model Agnostic](https://img.shields.io/badge/AI-Model%20Agnostic%20%7C%20BYOK-purple)](#-bring-your-own-ai-provider-byok)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

</p>

---

> ### ⚠️ If you have COMU 0.2.4 or earlier installed, uninstall it
>
> Those versions start a local HTTP server with `app.use(cors())` and `app.listen(3456)` — every
> network interface, every web origin, no authentication — and that server creates tasks that read
> files, write files and run shell commands. Any web page open in a browser could drive it. 0.3.1
> closes this with four independent controls, verified against the packaged build. Upgrading does
> not undo prior exposure.

---

## Release summary (v0.3.1, preview)

| Component | Specification | Status |
| :--- | :--- | :--- |
| **Release version** | `v0.3.1` | **Preview.** Completes real tasks; has known defects, listed below |
| **Interface** | React 18 + Vite panel (`apps/webview`) | The only interface; the legacy webview is removed |
| **Model gateway** | Provider-neutral (`@comu/model-core`) | NVIDIA NIM, Experiential Labs, OpenAI-compatible, Ollama (local, keyless) |
| **Runtime boundary** | Loopback bind, loopback guard, per-session token, closed CORS | Verified against the packaged 0.3.0 build; unchanged in 0.3.1 |
| **Monorepo** | 24 workspace packages (`pnpm`) | Typecheck, lint and build pass |
| **Unit and integration tests** | 820 tests across 66 files (`vitest`) | Passing |
| **VS Code integration tests** | 12 tests, real VS Code 1.138 | Passing. `pnpm test` runs the whole aggregate and exits 0 |
| **Benchmark baseline** | 15 fixtures × 5 repetitions, graded by running the code | **In progress.** No success rate is published yet |
| **Coding benchmark** (`evals/`, since 0.3.1) | 13 tasks, hidden tests, COMU against a minimal OpenCode/Codex-style loop on the same model | COMU **13 of 13** in round 15 and again in round 17 (after every change since), the best runs by either agent, against 9 for the reference loop run straight after round 15; 12 in rounds 8, 10, 13 and 14. Over each agent's last three runs, COMU 37 of 39, the reference loop 27 of 39. Those 13 are the tasks COMU's checks were built from: on 9 held-out tasks written later COMU passed 4 to the reference's 3; on 6 fresh tasks 1 to the reference's 2 (41 and 47 of 59 hidden tests); on 6 blind tasks 0 to 1 (46 and 40 of 64 hidden tests, on 6.6M tokens to 14.5M). After the loop fixes those runs showed, the held-out set's latest runs were COMU 6 of 9 (81 of 86 hidden tests) and the reference 1 of 9 (58), and COMU's latest fresh run passed 51 of 59 hidden tests. [Results](evals/README.md#results) |
| **Visual regression** | 144 baselines, 3 themes x 3 widths | Passing at zero changed pixels |

### Known defects in 0.3.1

Reproducible, each with a benchmark fixture, none of them hidden:

- **A correct change can be reported as a failure in a polyglot repository.** Project type is
  detected from `package.json` before `pyproject.toml`, so a Python project carrying a
  `package.json` for front-end tooling is verified with the wrong toolchain. Observed on 5 of 5
  attempts against the fixture built for it.
- **The repair budget is measured from the start of the task, not the start of repair**, so a task
  running longer than three minutes can be killed with `REPAIR_TIMEOUT` — including read-only
  questions, where there is nothing to repair.
- **Multi-file refactors are unreliable**: one run renamed a definition, named the five call sites
  it needed to update, and stopped without updating them.

### Fixed in 0.3.1

- **0.3.0 shipped the development harness in the `.vsix`.** The harness and its recorded fixture
  events were bundled into `dist/webview/assets/mount-*.js` inside the package, despite the webview
  README saying none of it reached the production bundle. The 0.3.1 package contains no harness
  chunk.

---

## Since 0.3.1

Eighteen engine blocks and a new identity, chosen against a feature-by-feature study of OpenCode,
Ollama and the rest of the open-source field ([docs/COMPETITIVE_ANALYSIS.md](docs/COMPETITIVE_ANALYSIS.md)):

- **Edits that land.** `edit_file` matches exactly first, then tolerates line endings, typographic
  quotes and dashes, trailing whitespace, a uniform indentation shift (re-indenting the
  replacement) and collapsed whitespace. Every relaxed match must be unique or the edit is refused;
  `replaceAll` covers renames; a miss names the closest region and the first line that differs.
  The approval card previews edits with the same matcher, so the diff shown is the diff that lands.
- **Project instructions.** `COMU.md` and `AGENTS.md` at the workspace root (or `CLAUDE.md`) go into
  the prompt, bounded and ranked below the user's request.
- **Finding things.** A `find_files` glob tool, and `search_text` scoped by directory and file glob.
- **A map of the repository.** Every task that can use tools starts with a ranked outline of the
  code: the definitions most relevant to the request and to the file you have open, each with the
  line it starts at, methods under their class. Ranked by how the code uses each definition
  (Aider's idea, made stricter so `items.push` is not a use of your `push` method), parsed with
  the tree-sitter grammars VS Code ships, for TypeScript, JavaScript, Python, Go, Rust, Java, C#,
  C/C++, Ruby and PHP. Read from disk without running anything, honouring `.gitignore`, cached
  between tasks, and kept within `comu.repoMap.maxTokens` (2,048 by default) and a sixteenth of
  the model's window. `list_symbols` gives the same outline for any file or folder on request
  ([decision 0019](docs/decisions/0019-the-repository-map-is-read-from-disk-ranked-and-bounded.md)).
- **Long tasks fit.** Before each request the conversation is fitted to the model's window,
  deterministically and oldest-first, never touching the current request or tool-call pairing;
  each compaction is journaled as `context.compacted`.
- **Local models that work.** Ollama is reached through its native `/api/chat` with a real context
  window (32k by default, `comu.ollama.contextLength` to change it) instead of the daemon's 4k
  default; `/api/show` supplies each model's window and capabilities, and a model without tool
  support is refused before an agent task with a sentence saying which models work.
- **MCP servers.** COMU connects to MCP servers over stdio and streamable HTTP and offers their
  tools to its tasks under the same contract, approvals and journal as its own; read-only tools run
  freely, others are asked about, destructive ones always. Servers in your user settings
  (`comu.mcp.servers`) run as yours; servers a repository declares in `.mcp.json` or
  `.vscode/mcp.json` run only after you approve each exact definition, and never in an untrusted
  workspace ([decision 0018](docs/decisions/0018-a-workspaces-mcp-servers-run-only-once-approved.md)).
  **COMU: Show MCP Servers** shows what is running and why anything is not. Stdio servers run in
  the same sandbox as commands (with the network, which most need), and the CLI starts the same
  servers under the same rule.
- **The editor's eyes after every write.** After COMU changes a file, VS Code's own language
  services (TypeScript, Pylance, ESLint and whatever else you run) analyse it, and the model is
  told what they found in the result of that change: each problem, and whether the change
  introduced it or it was already there. Diagnostics of any other version of the file are refused
  by hash, and nothing waits when no editor is attached. `comu.diagnostics.afterEdits` turns it off.
- **Undo a turn.** Hover a prompt and choose *Rewind code to here*, or run **COMU: Undo Last
  Turn**: every file that turn changed goes back exactly as it was before it, after a preview of
  each file. A file is rebuilt only when two hashes prove it (unchanged since the turn, and back to
  its earlier content); otherwise the whole undo is refused with the reason and nothing is written.
- **Workers in parallel.** The agent can hand independent pieces of a task to supervised workers
  that run at the same time (up to four at once): research, running checks, or making a change.
  An implementation worker changes a private copy of your working tree, never your files; what it
  changed comes back as a proposal, and only the lead agent applies it, file by file, through the
  same approval card, checkpoint (so **COMU: Undo Last Turn** covers it) and diagnostics as its own
  edits. If a file changed meanwhile, the worker's edits are carried onto it when they do not
  overlap and reported as a conflict when they do
  ([decision 0020](docs/decisions/0020-workers-run-in-parallel-and-propose-changes-the-lead-agent-applies.md),
  [docs/SUBAGENTS.md](docs/SUBAGENTS.md)).
- **Commands in a sandbox.** Every command COMU runs, its own and your project's tests and builds,
  runs in the operating system's sandbox: bubblewrap on Linux, Seatbelt on macOS. Only the
  workspace (and build caches) is writable, your SSH keys, cloud and registry tokens and agent
  sockets are hidden, and there is no network unless you allow it (`comu.sandbox.network`). A
  command that needs more is run outside the sandbox only after you approve it, in every autonomy
  mode, so auto mode is safe to use on a repository you have not read. `comu.sandbox.mode` is
  `auto`, `required` or `off`
  ([decision 0021](docs/decisions/0021-commands-run-in-an-operating-system-sandbox.md)).
- **A command line.** `comu run "fix the failing test" -m <model>` runs a task from a terminal or CI
  on the same runtime as the extension, printing the panel's rows line by line and asking approvals
  with the diff and numbered answers (Enter is No). With no terminal to ask in it is read only
  unless `--autonomy auto` is given, and anything needing approval is denied, never assumed.
  `--json` prints one event per line and a final result; exit codes say done, failed or unverified
  (`--require-verified`), usage error or interrupted. `comu undo` puts the last turn back and
  `comu models` says which providers are usable here. Keys come only from the environment.
- **The session, full screen in a terminal.** `comu` on its own opens the folder's session the
  way the panel shows it: the thread, a live line with the elapsed time, and a prompt box at the
  bottom. Approvals appear as a choice with the diff above it, picked with the arrow keys or a
  digit (Esc is no). Esc stops the task and Shift+Tab changes the autonomy. `/model`, `/mode`,
  `/undo`, `/mcp` and `/help` are commands. It shares the panel's session, so you can start in
  VS Code and continue in a terminal.
- **In any editor that speaks ACP.** `comu acp` is COMU as an [Agent Client Protocol](https://agentclientprotocol.com)
  agent, so Zed (and the other editors that speak it) can use COMU as their agent. Replies and
  thinking stream in; each file COMU reads or edits is linked; an edit is shown as the file
  before and after; COMU's plan appears as the editor's plan. Every approval is the editor's own
  permission prompt. The mode menu offers Ask before edits, Edit automatically, Plan and Read
  only, and the model menu lists the models usable here. Sessions are COMU's, one per folder:
  one started in VS Code continues in Zed.
- **Your own slash commands.** Save a prompt you use often as `.comu/commands/review.md` (the
  project's) or in `~/.config/comu/commands/` (yours) and run it as `/review src/order.ts`:
  `$ARGUMENTS` stands for what you type after the name, `$1` to `$9` for its words, and optional
  front matter gives a description, an argument hint and a mode. Commands written for Claude
  Code (`.claude/commands/`, `~/.claude/commands/`) work as they are. The prompt box suggests
  them as you type `/`, and so do the full-screen session (`/help`, `/commands`), `comu run`,
  `comu commands` and an ACP editor's `/` menu. A command is only text: building one never runs a
  shell, so a repository's command cannot run code by being typed.
- **The panel, built as a chat.** The VS Code panel is now laid out the way an agent's chat in
  the editor is. Across the top: the conversation history, the conversation's name, whose turn
  it is, a new conversation, Settings and a menu (changed files, task details, undo, MCP servers,
  open in a new tab). Below it, the conversation: what you said in a box, COMU's replies as plain
  text with Copy, each tool call as one line (its action, the file as a link, what it measured)
  that opens to show what it did, and one quiet line saying how each turn ended, with its time,
  tokens and cost. A question or a permission prompt waits just above the prompt box, with
  numbered answers you can press, Esc for No, and *No, and tell COMU what to do instead*, whose
  words go to the model. A file change can be opened in the editor's own side-by-side diff before
  you answer. The plan is a to-do card above the prompt box while it is worked through.
- **A prompt box that knows the editor.** One control says how much COMU may do: *Ask before
  edits*, *Act without asking*, *Plan mode* or *Read only* (Shift+Tab cycles them). The file open
  in the editor, and the lines selected in it, show as a chip and go with your message unless
  you dismiss it. `@` finds a workspace file to mention, `/` opens the commands in sections, and
  the model is a menu at the end of the box.
- **COMU in a tab of its own.** **COMU: Open in New Tab** (also in the editor's title bar and
  the panel's menu) opens a conversation in an editor tab beside the code; each tab is its own
  conversation. A status bar item shows when COMU is working or waiting for you and takes you to
  it.
- **Conversations.** A folder keeps its conversations: start a new one (no history from the
  last) and go back to any earlier one with all of its history. In VS Code, the history button
  at the top left lists them, searchable and grouped by day; or use **COMU: New Conversation**
  and **COMU: Resume Conversation…**. In the terminal, `/clear` and `/resume` in the full-screen
  session, or `comu sessions` and `comu run --new`. In an ACP editor, a new thread is a new
  conversation and its history lists them all. Each surface names the conversation it shows, so
  two of them in one folder never write into each other's conversation. Undo works on the
  conversation you are looking at.
- **Fixes from a real session.** Building an app from an empty folder on Windows with an NVIDIA
  model hit eight problems, now fixed:
  - **Questions:** a question COMU asked never appeared, so the task waited on it. It now has a
    card, and the prompt box answers it too. "continue" carries on without asking what was meant.
  - **Retired models:** NVIDIA's retired models were still offered and failed as raw JSON. Only
    models NVIDIA still serves are offered, and its refusals are shown as plain sentences.
  - **Edits:** an edit sent in another agent's argument format failed as "edits is empty". Those
    formats are now accepted.
  - **Refused commands:** `npx` was refused while `npm exec` ran. It is now allowed, and a
    refused `mkdir` now names the tool that makes folders.
  - **Failed commands:** a failed command showed only "exit 1"; it now shows the last line of
    its error output.
  - **Limits:** tasks you watch now get 100 steps and 30 minutes (`comu.agent.maxSteps`,
    `comu.agent.maxMinutes`). A task that runs out says which limit stopped it and how to continue.
- **A new identity.** A new mark, lockup, app icon and activity-bar glyph, and COMU's own icon
  set in place of Codicons ([brand/](brand/)). See [docs/DESIGN_LANGUAGE.md](docs/DESIGN_LANGUAGE.md).
- **The panel, redesigned.** A new look throughout, COMU's own: surfaces layered from your theme,
  one lime signal for what is live, and COMU's steps drawn as nodes on a timeline. The home screen
  offers starters and your recent conversations; your messages sit in bubbles; each turn ends in a
  capsule with what it took; the permission prompt is a raised sheet with Yes as the one filled
  answer; in an editor tab the conversation keeps to a reading column.
- **Settings in levels, for you or for the workspace.** Settings (the sliders button in the top
  bar) open on a searchable home with a card per category saying what it is set to. Each category
  (Models & providers, Permissions, Agent, Sandbox, Local models, MCP servers, Advanced) is a page
  of its own, each provider a page under Models & providers, with a breadcrumb, Back and Esc up
  one level. Every `comu.*` setting can be changed there for you or for this workspace; a row
  says when the other scope decides what applies and can be reset. Values are checked before they
  are saved, and the same table drives the panel, the extension and the checks.

---

## Organization & Author

COMU is created by **Dipak Kumar** and sponsored by **[Boswas Group](https://www.boswas.co.in)**.  
It is **100% open-source software** under the permissive **MIT License**, open for developers worldwide to use, inspect, fork, and contribute.

---

## The Vision: Beyond Chatbots

Current AI coding assistants treat AI as a simple chatbot in a side panel. When an autonomous coding task runs, developers are left asking:
- *What is the AI actually doing right now?*
- *What files did it read or inspect?*
- *What lines of code were modified?*
- *Did it actually run tests, or did it just claim it did?*
- *How can I stop it immediately if it goes off track?*

**COMU transforms the AI coding experience from a chatbot into a state-of-the-art AI Software Engineering Workspace.**

COMU is engineered to answer the **6 Fundamental Engineering Questions** in real-time:

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                       COMU ENGINEERING WORKSPACE                            │
├──────────────────────────────────────┬──────────────────────────────────────┤
│ 1. What is COMU doing?               │ Signature Activity Timeline & State  │
│ 2. What did COMU find?               │ WorkingSet, Context Drawer & Workers │
│ 3. What changed?                     │ ChangeSet review with native VS Diff │
│ 4. What is COMU verifying?           │ Automated Verification Matrix        │
│ 5. Does COMU need the user?          │ Interactive Human-in-the-Loop Cards  │
│ 6. Why is the task complete/failed?  │ Completion Gate & Root Diagnosis     │
└──────────────────────────────────────┴──────────────────────────────────────┘
```

---

## Core Features & Capabilities

### 1. The Engineering Workspace Interface
- **One conversation, and views a click away**:
  - **The conversation**: what you asked, what COMU said, every tool call as one line that opens to its output, checks, matches or diff, and how each turn ended.
  - **Changed files**: the ChangeSet, created and modified files, each opening VS Code's side-by-side diff.
  - **Task details**: Overview (approvals, failure and hint), Verification (checks and repair attempts), Workers (subagents), Memory (verified conventions and lessons) and Context (the working set: files read and changed). Each tab appears only when it has content.
  - **History**: the folder's conversations, searchable and grouped by day.
- **How much COMU may do**, one control in the prompt box (the choice travels with the task request and is honoured as-is):
  - **Ask before edits**: every file change and command waits for your answer.
  - **Act without asking**: edits and commands run; a push still asks.
  - **Plan mode**: COMU reads and proposes a plan, and changes nothing (no mutating tool is offered or executable).
  - **Read only**: COMU never writes a file or runs a command, whatever it is asked.
  - Underneath, the runtime classifies each message (a question, a plan, a change, a chat) with a deterministic fast path, falls back to a cheap model classification when the rules cannot decide, and asks a clarification question only when the model is genuinely uncertain. A custom command's front matter can still name a mode.
- **First-Class Cancellation (`■ Stop`)**:
  - Non-blocking transition to `◌ Cancelling…`, then the run stops without freezing the editor.
    Cancellation is a required `AbortSignal` on every tool, and a conformance suite over the whole
    registry asserts that each tool refuses an aborted signal and writes nothing.

### 2. Interface
The panel is a React 18 + TypeScript application (`apps/webview`) built by Vite, with a Zustand store fed by a pure, unit-tested event reducer (`@comu/ui-state`) shared with the extension host. It is the only interface: the previous hand-written panel has been removed, and the `comu.ui.experimental` setting that used to select between them has been removed with it.

- **Token-level streaming**: the assistant's reply renders as it is generated (`model.token_delta`), with worker turns kept on their own channel so they never interleave into the main stream.
- **Live cost and usage**: each turn's closing line gives its time, its tokens and, where the model has a published price, its cost. A model with no published price shows tokens only rather than an invented figure.
- **Virtualised conversation**: thousands of events render a bounded number of rows; earlier activity beyond the runtime's own 5000-event ceiling is elided with an explicit affordance rather than lost silently.
- **Every colour resolves from a VS Code theme variable**, enforced by a test, so light, dark and high contrast are all correct. Icons are COMU's own set, drawn on one 16-unit grid and inlined, drawing with `currentColor`; status differs by shape as well as colour; no emoji.
- **Strict CSP**: the host document is generated in TypeScript with a per-load nonce, so `script-src` needs no `unsafe-inline` and `connect-src` is gone entirely.
- **Standalone harness** at `http://127.0.0.1:3000` replaying recorded fixtures in any theme at any panel width, so the interface can be built without reloading an extension host.
- **Permission prompt** docked above the prompt box, showing the actual diff (and opening it in the editor's own diff view), the exact argument vector for a command, and separately labelled grant scopes, with numbered answers, a way to say no with an instruction, and a countdown that states in words that expiry means denial.
- **The plan as a to-do card** and a read-only change review, the latter deliberately without an accept or revert control, because the engine has no revert and a button that does nothing is worse than none.
- **Task details** for the overview, verification checks, background workers, workspace memory and the working set, each tab appearing only when it has content.
- **Visual regression** over every fixture in three themes at three panel widths, with committed baselines, which is the only check that can see a colour that ignores the theme or a control that overflows a 280px sidebar.

### 3. Startup & Runtime Stabilization

The startup suite (`PERF-01` to `PERF-35`) asserts budgets on the operations below; the figures it
enforces are 100ms for the bounded initial render path and 50ms for event normalisation. Wall-clock
first paint, as reported by the panel's `firstPaintMs` telemetry (`performance.now()` when `App`
first mounts), measured **90ms**. That is an observation, not an enforced budget. Cancellation
latency is **not** measured, so no number is quoted for it here.

- **First paint from local defaults**: Renders the workspace shell, navigation tabs, and composer from local static defaults rather than waiting on I/O.
- **Zero-Blocking Architecture**: First paint **never** waits for runtime health checks, provider connection tests, secret decryption, model catalogs, or SSE handshakes.
- **Progressive Hydration**: Hydrates provider metadata, session history, and runtime status asynchronously in the background.
- **Streaming Render Throttling**: SSE token updates are batched into a 40ms queue, preventing UI freezing during heavy streaming.
- **Incremental Event Normalization**: Events are memoized in `normalizedEventsCache` by unique ID; large event histories (>50 items) are bounded with an expandable "↑ Show earlier activities" control.
- **CSS Layout Containment**: Uses `contain: layout style;` across scroll areas to eliminate layout thrashing during token streaming.
- **Component Error Boundaries**: Every tab is wrapped in an isolated error boundary, ensuring partial failures never blank the UI.

### 4. Provider-Neutral Model Gateway (BYOK)
Bring Your Own Key directly to VS Code. COMU does not resell inference credits or lock you into a proprietary model:
- **NVIDIA Nemotron (NVIDIA NIM)**:
  - `Nemotron 3.5 Lightning 30B-A3B` (Fast Agent)
  - `DeepSeek V4 Pro 0813` (Deep Engineering)
  - `DeepSeek V4 Flash 0731` (Fast Agent + Chat)
  - `Moonshot Kimi K3` (Frontier Coding)
  - `Poolside Laguna XS 2.1` (Long-Horizon Coding)
  - `Meta Muse Glimmer 30B` (Multimodal Specialist)
  - `Nemotron 3 Ultra` (High Compute)
- **GPT-6 Astra via Experiential Labs Gateway**:
  - Frontier reasoning and coding with up to a **1,050,000 token** context window, through `https://api.experientiallabs.ai/v1`. COMU reports token counts but no cost for this model: the listed price is promotional, and a promotional rate is not something to bake in and present as fact.
- **Generic OpenAI-Compatible Gateway**:
  - Connect any OpenAI-compatible API endpoint with your own API key (e.g. OpenAI `gpt-4o`, custom vLLM, OpenRouter).
- **Ollama (Local & Offline)**:
  - Run any model you have pulled (`llama3.1`, `qwen2.5-coder`, `deepseek-coder-v2`, ...) through Ollama's OpenAI-compatible endpoint. No API key is sent, inference never leaves your machine, and COMU lists the models actually installed on the daemon. Reachability is probed for real; an unreachable daemon is reported instead of silently falling back to a cloud provider.
- **Hardware-Backed Secret Storage**:
  - All API keys are encrypted in VS Code `SecretStorage` (Windows DPAPI, macOS Keychain, Linux Secret Service). Keys are never logged, exposed to the webview DOM, or committed to Git.

### 5. Autonomous Engineering Loop & Tools
- **AgentKernel FSM**: Formal finite state machine governing state transitions:
  `IDLE` → `STARTING` → `CLASSIFYING` → `ANALYZING` → `PLANNING` → `THINKING` → `TOOL_CALLING` → `OBSERVING` → `VERIFYING` → `DIAGNOSING` → `REPAIRING` → `WAITING_FOR_USER` → `COMPLETED` / `FAILED` / `CANCELLED`.
- **15+ Built-In Engineering Tools**:
  - `read_file`, `edit_file`, `write_file`, `patch_file`, `create_file`
  - `search_code`, `find_files`, `grep_search`
  - `execute_command` (terminal execution with strict safety policies)
  - `git_status`, `git_diff`, `git_commit`, `git_push`
  - `run_tests`, `run_linter`, `run_typecheck`
  - `fetch_web_docs`
- **Workspace Concurrency & Safety (OCC)**:
  - Optimistic Concurrency Control ensures atomic file edits and prevents workspace corruption.
- **Automated Verification & Self-Repair**:
  - Automatically runs test suites and linters after code modifications.
  - When tests fail, COMU performs root cause diagnosis and initiates bounded self-repair cycles.
- **Human-in-the-Loop Git Governance**:
  - Proposes structured Git commit messages and requires interactive user approval before committing or pushing to remotes.
- **Autonomy Levels & Approval Cards**:
  - Choose **Ask before changes** (default), **Auto** or **Read-only** in the composer (default via `comu.defaultAutonomy`). In *Ask*, every file write, edit and command pauses the task at `WAITING_FOR_USER` and renders an inline approval card carrying the **proposed unified diff** (computed before anything is written) or the **exact command argument vector and working directory** (never a shell string). Approve once, approve with an explicit scope for the session (this file, this directory, all writes; for commands the exact normalised command), or deny. A denial is returned to the model as a tool error so it can adapt; it does not fail the task. Waiting for a human does not count against the execution time budget. With no COMU panel attached, or after a bounded wait, the answer is a denial, never an implicit approval. Every decision is journaled as an `approval.decided` event with its scope key. *Edit before approve* is not yet available.
- **Locked-Down Local Runtime**:
  - The agent runtime binds to `127.0.0.1` only, requires a random per-session bearer token on every route (constant-time checked), and scopes CORS to VS Code webview origins. Every task carries the workspace root it may operate on; the runtime never falls back to its own working directory.

---

## Architecture & Monorepo Structure

```
d:\COMU/
├── apps/
│   ├── vscode-extension/         # VS Code Extension (Presentation, Webview, BYOK Manager)
│   ├── agent-runtime/            # Standalone / Embedded Node.js Agent Runtime Server
│   └── cli/                      # `comu`: the session full screen; run, undo, models; acp for editors
├── packages/
│   ├── agent-core/               # AgentKernel, Orchestrator, Subagents, State Machine
│   ├── context-engine/           # Context compilation, WorkingSet tracker, Token budgeting
│   ├── diagnostics-engine/       # Error capture, diagnostics aggregation, compiler feedback
│   ├── diff-engine/              # Safe file patching, diff computation, AST patching
│   ├── memory-engine/            # Workspace memory, conventions, lesson learned store
│   ├── model-core/               # Provider-neutral model gateway, OpenAI/Astra protocol
│   ├── planning-engine/          # Structured plan generator, dependency resolver
│   ├── protocol/                 # Shared schemas, RPC messages, event definitions
│   ├── repo-map/                 # Ranked repository outline: tree-sitter tags, PageRank, budget
│   ├── repair-engine/            # Root cause analysis, diagnosis, repair loop
│   ├── shared/                   # Shared utilities, filesystem helpers, logger
│   ├── tool-core/                # Tool execution engine, canonical parser, permissions
│   └── verification-engine/      # Test runners, verification campaign, completion gate
├── providers/
│   └── nvidia/                   # NVIDIA NIM provider implementation
└── tools/
    ├── filesystem/               # File read/write/edit/search tools
    ├── git/                      # Git status, diff, commit, push tools
    ├── search/                   # Code search & ripgrep integration
    ├── terminal/                 # Terminal command execution & sandboxing
    ├── validation/               # Test runner & linter integration
    └── web-docs/                 # Technical documentation fetcher
```

---

## Quick Start Guide

### 1. Install the VS Code Extension
Install the packaged extension directly into VS Code:
```bash
code --install-extension apps/vscode-extension/comu-ai-0.4.0.vsix
```

### 2. Launch COMU
1. Press `Ctrl+Shift+P` (or `Cmd+Shift+P` on macOS) and run:
   ```
   COMU: Open Chat
   ```
2. The COMU sidebar opens in your primary sidebar, rendering from local defaults rather than
   waiting on the runtime.
3. The Agent Runtime starts in the background on `127.0.0.1:3456`, authenticated with a token
   generated for that session.

### 3. Connect Your AI Provider (BYOK)
1. Select **Settings** (the sliders button) at the top of the COMU panel and open **Models & providers** (or pick **Add a provider…** from the model menu in the prompt box).
2. Choose your provider:
   - **NVIDIA**: Paste your API key from [build.nvidia.com](https://build.nvidia.com/).
   - **Experiential Labs (GPT-6 Astra)**: Connect via your Experiential Labs endpoint.
   - **OpenAI**: Enter any OpenAI-compatible API key and endpoint.
   - **Ollama**: Start `ollama serve`, pull a model, and pick it from the Model dropdown. The default daemon address is `http://127.0.0.1:11434` (override with the `comu.ollama.endpoint` setting or `OLLAMA_HOST`).
3. Click **Test Connection** to verify endpoint reachability and latency.

### 4. Build Software
Type your prompt in the prompt box:
```text
Refactor the authentication middleware to use JWT tokens with automatic refresh, and add unit tests.
```
Press **Enter**. Watch COMU plan, execute, verify, and present diffs in real time. Mention a file
with `@`, or select lines in the editor first: they go with the message.

### 5. Or from a terminal
```bash
pnpm --filter @comu/cli build
```
Set `NVIDIA_API_KEY` (or `OPENAI_API_KEY`, with `OPENAI_BASE_URL` for any OpenAI-compatible
endpoint) in your environment the way you keep other secrets, or run Ollama. Keys are never
accepted as arguments.
```bash
node apps/cli/dist/comu.js -m ollama:qwen2.5-coder
```
That opens the folder's current conversation full screen: type what to do and press Enter.
`/clear` starts a new conversation and `/resume` goes back to an earlier one; `/help` lists the
commands. Ctrl-C twice (or `/quit`) leaves. For one task at a time, from scripts or CI:
```bash
node apps/cli/dist/comu.js run -m ollama:qwen2.5-coder --mode agent "add a test for parseConfig"
```
To use COMU from Zed, or another editor that speaks the Agent Client Protocol, add it as a
custom agent (in Zed's settings.json), with the CLI on your PATH:
```json
"agent_servers": { "COMU": { "command": "comu", "args": ["acp", "-m", "ollama:qwen3-coder"] } }
```
Keys come from the environment the editor was started in, never from its settings file.

In a terminal COMU asks before each change; in CI it is read only unless you pass
`--autonomy auto`, and `--json` gives machine-readable events; `--map-tokens` sizes the repository
map (0 for none), and `--sandbox` / `--sandbox-network` set how commands are confined. `comu help`
lists every option. On Linux, install bubblewrap (`apt install bubblewrap`) for the sandbox.
A folder's session is shared with the extension, so either can continue what the other started.
MCP servers start here as in VS Code: yours (`~/.config/comu/mcp.json`, or `comu.mcp.servers` in
VS Code's user settings) without asking, and a workspace's once you approve it in a terminal;
`comu mcp` lists them, `--no-mcp` starts none.

---

## Testing & Quality Assurance

Everything passes, including the VS Code integration suite, which 0.3.0 reported as failing. That
report was wrong: the launcher was being run from inside a VS Code extension host, whose
environment sets `ELECTRON_RUN_AS_NODE=1`. That variable makes `Code.exe` behave as plain Node,
which then rejects every VS Code flag it is given ("bad option: --skip-welcome"). From an ordinary
terminal the same command launches VS Code and the suite passes. The aggregate task was failing for
a second, unrelated reason: `@comu/benchmark` ran `vitest` from its own directory, where the root
config's exclusion of `fixtures/**` did not apply, so it collected twenty-six pinned sample
repositories whose tests are meant to fail.

```bash
# Unit and integration suites: 820 tests across 66 files, all passing
pnpm vitest run

# Everything, including 12 VS Code integration tests in real VS Code 1.138. Exits 0.
# Run it from a normal terminal, not from an extension host's shell.
pnpm test

# The panel's visual baselines: 198 screenshots, zero changed pixels allowed. Baselines are per
# platform and only Linux ones are committed; on another platform, create them first with
# `pnpm --filter @comu/webview test:visual:update`.
pnpm --filter @comu/webview test:visual

# Run TypeScript typechecks across all 21 packages
pnpm typecheck

# Build all packages and the VS Code extension
pnpm build

# Package the VS Code extension
cd apps/vscode-extension && npx @vscode/vsce package --no-dependencies
```

### Test Suite Highlights:
- **`tests/startup_perf.test.ts`**: Verifies `PERF-01` through `PERF-35` (Instant paint, async hydration, 1000-event bounding, instant cancellation, zero secret leaks).
- **`tests/frontend_ui.test.ts`**: Verifies `UI-01` through `UI-30` (Interaction modes, timeline grouping, diff triggers, verification gate, BYOK storage).
- **`apps/agent-runtime/tests/`**: Full end-to-end multi-step agent orchestration, test repair campaigns, and OCC file mutation tests.

---

### Toolchain notes
- `package.json` pins `confbox` to `0.1.8` through `pnpm.overrides`. `confbox@0.1.9` (a transitive dependency of `vitest` via `local-pkg` → `pkg-types`) was unpublished from npm on 2026-09-03 while still recorded in the lockfile, which made every dependency re-resolution fail. `0.1.8` is the last published `0.1.x` release and satisfies `pkg-types`' range. Remove the override once `vitest` (or `pkg-types`) moves to a range that no longer resolves to the unpublished version, then run `pnpm install` and confirm the lockfile no longer mentions `0.1.9`.

## License & Community

- **License**: [MIT License](LICENSE)
- **Author**: **Dipak Kumar**
- **Sponsor & Organization**: **[Boswas Group](https://www.boswas.co.in)**
- **Repository**: [github.com/DipakThakur13/COMU](https://github.com/DipakThakur13/COMU)

Contributions, issue reports, and feature suggestions are welcome!
