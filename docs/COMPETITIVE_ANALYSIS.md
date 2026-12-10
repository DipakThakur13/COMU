# COMU against OpenCode, Ollama and the open-source field

*November 2026. Built from primary sources: the OpenCode repository (`anomalyco/opencode`,
`dev` at eeeeaa0, 2026-11-27), the Ollama repository (`ollama/ollama` at d227b7e, 2026-11-27),
and the READMEs, docs and source of the other agents. opencode.ai, ollama.com and a few other
sites could not be reached from the research environment, so their documentation was read from
the MDX sources in the repositories that build those sites. Cells marked "?" were not verified.*

## In one paragraph

COMU is the only open-source agent in this set whose completion is gated on **independent
verification** it runs itself, with **human approval as a first-class, audited control** and a
**loopback-only, token-authenticated runtime**. Those are the things the field is most
criticised for lacking. It trailed badly on the basics that make an agent usable day to day:
edits that fail on whitespace, no project rules file, no way to find files, no context management
and broken local-model context. This round closes those five. Undo, diagnostics after edits, MCP,
a command-line mode, a ranked repository map, parallel workers and an operating-system sandbox for
commands, the sixth to twelfth blocks, have since landed. MCP servers now run in that sandbox and
from the CLI, and the session runs full screen in a terminal as well as in VS Code, and in any
editor that speaks the Agent Client Protocol. COMU still trails on reach (no web or desktop
client), and it has a fraction of the community.

## The landscape in late 2026

- **OpenCode** is the reference open agent: about 230k GitHub stars, several releases a week, now
  on **V2**, a rewrite on Effect/Bun with a shared background service, TUI, web, desktop and ACP
  clients. V2 **dropped LSP diagnostics** that V1 had, and its default policy **allows shell
  commands without asking**.
- **Ollama** does not ship its own coding agent. Its v0.32 to v0.34 built-in `ollama agent` was
  **removed in September 2026** (PR #18393). "The Ollama coding agent" today means **`ollama
  launch`**, which installs and configures third-party agents (Claude Code, Codex, OpenCode,
  Cline, Droid and others) against local or cloud models.
- **Consolidation:** Roo Code shut down (May 2026), Continue was acquired by Cursor and frozen
  (June 2026), Gemini CLI moved most users to the closed Antigravity CLI (June 2026), Aider has
  not released since August 2025. Kilo Code rebuilt its CLI and VS Code extension on OpenCode.
- **What users praise:** trustworthy undo, a plan mode the agent cannot bypass, parallel agents in
  worktrees, real sandboxing, LSP and lint feedback after edits, AGENTS.md and MCP, local models,
  headless mode.
- **What users complain about most:** agents **claiming success without checking** (measured in
  about 2% of 8,600 real sessions, with tests quietly disabled), runaway cost, compaction that
  drops what mattered, edits that fail to apply, permission fatigue pushing people to auto-approve
  without a sandbox, and vendor churn.

## Feature matrix

Y = yes, P = partial, N = no. "COMU before" is v0.3.1; "COMU now" is this branch.

| Capability | COMU before | **COMU now** | OpenCode V2 | Ollama | Cline | Codex CLI | Qwen Code | Aider |
|---|---|---|---|---|---|---|---|---|
| Independent verification gates completion | **Y** | **Y** | N (`/goal` judge) | N | P | P | P (`/goal` verifier) | Y (`--auto-test`) |
| Human approval as typed, journaled scopes | **Y** | **Y** | P (allow by default) | via agent | P | P | P | N |
| Loopback runtime, per-session token | **Y** | **Y** | P (Basic auth) | via agent | n/a | n/a | n/a | n/a |
| Robust edit matching | N (exact only) | **Y** (6 strategies) | P (3 strategies) | via agent | ? | ? | ? | Y |
| AGENTS.md / project rules | N | **Y** | Y | via agent | Y | Y | Y | P |
| Find files by glob; scoped search | N | **Y** | Y | via agent | Y | Y | Y | P |
| Ranked repository map in the first prompt | N | **Y** (tree-sitter, 11 languages, focused by editor, request and session) | ? | via agent | ? | ? | ? | **Y** |
| Outline of a file or folder on request | N | **Y** (`list_symbols`) | ? | via agent | ? | ? | ? | n/a |
| Context compaction | N | **Y** (deterministic) | Y (model summary) | via agent | Y | Y | Y | Y |
| Local models with a correct context window | N (4k on most machines) | **Y** (native, 32k default) | Y | Y | Y | Y (`--oss`) | Y | Y |
| Model capability check before a task | N | **Y** (`/api/show`) | ? | P (removed agent only) | ? | ? | ? | ? |
| Plan vs act modes | Y | Y | Y | via agent | Y | Y | Y | P |
| Subagents | P (read-only, serial) | **Y** (parallel; implementation workers propose, the lead agent applies through approval) | Y (background) | via agent | P | Y | Y | N |
| Checkpoints with undo | P (recorded, no restore) | **Y** (hash-proven rewind) | Y (git snapshots) | via agent | Y | P | Y | Y (git) |
| LSP diagnostics after edits | N | **Y** (VS Code's language services) | N (V1 had it) | via agent | Y | N | P | P (lint) |
| MCP | N | **Y** (approved per definition) | Y | via agent | Y | Y | Y | N |
| CLI / headless mode | N | **Y** (`comu run`, JSON lines, exit codes) | Y | via agent | Y | Y | Y | Y |
| OS sandbox for commands | P (allowlist, no shell) | **Y** (bubblewrap, Seatbelt; leaving it always asks) | N | via agent | N | **Y** | Y | N |
| Form factor | VS Code | VS Code, TUI, CLI, ACP | TUI, web, desktop, ACP | launcher | VS Code, JetBrains, CLI | TUI, IDE | TUI, IDE, web | CLI |

## Where COMU leads

1. **It does not take the model's word for it.** Required checks run before and after the change;
   "nothing was checked" completes only as `NOT_VERIFIED`, never as passed; a check that could not
   run is reported as unavailable, not failed (decision records 0009, 0017). This is the field's
   most common complaint, answered structurally.
2. **Approval is a contract, not a prompt.** The card shows the exact diff that will land (now
   computed by the same matcher as the tool) or the exact argument vector of a command; scopes are
   typed keys; expiry is denial; every decision is journaled. Push always asks.
3. **The runtime is a private local service.** Loopback bind, constant-time per-session token,
   closed CORS, workspace confinement, no shell, commands allowed by name and git by subcommand,
   credentials never reach the shell.
4. **Honest reporting** runs through the product: the activity stream reports work rather than
   state, compaction is journaled, a model with no published price shows no invented cost.
5. **Compaction that cannot hallucinate.** OpenCode and most others summarise with a model, which
   costs tokens and can drop or invent detail. COMU's is deterministic, oldest-first, never touches
   the current request or tool-call pairing, and every elision says what it was and how to get it
   back.
6. **The best edit matcher in the set**, after this round: exact, line endings, typography,
   trailing whitespace, uniform indentation shift (with re-indented replacement), collapsed
   whitespace; one match or refusal at every level; a miss names the closest region and the first
   differing line. OpenCode V2 has three of these.

## On a coding benchmark

`evals/` gives an agent 13 small tasks in JavaScript, TypeScript and Python. They cover a bug, a
spec to implement, a rename, a performance fix and tests to write. Each task is graded by hidden
tests the agent never sees. The bar is a minimal OpenCode/Codex-style loop: a short prompt, a
shell, read/write/edit tools, and nothing else. Both agents ran on the same small model (NVIDIA
Nemotron 3.5 Lightning 30B-A3B). OpenCode and Codex themselves could not be installed in the
research environment, so the loop stands in for them.

| | COMU 0.3.1 | COMU, rounds 13–15 | Reference loop, its last three runs |
|---|---|---|---|
| Tasks passed | 6 of 13 | **12**, **12**, **13** (37 of 39) | 9, 9, 9 (27 of 39) |
| Tokens per run | 3.1M | 3.3M–4.2M | 0.7M–5.9M |

What closed the gap was letting the model drive the loop (decision 0024), with COMU's checks around it:

- the project's tests, handed back when they fail;
- one review of the whole diff against the request before handing over (0025);
- findings that need no model judgment: a default-only export where the request names an export,
  a renamed name still written somewhere, a parameter no call passes, a call that passes more
  arguments than the function takes, a list scanned inside a loop when the request asks for speed;
- a note when tests that passed start failing again, with the lines changed since, and one when a
  test has failed after every change and never passed (it may be the test that is wrong);
- a note when most failing tests stop on one error that is not an assertion, one when a test file
  stops at its first failed check because its checks are not in `test()` calls, and one when output
  lines do not fit a line format the request gives (or no command printed that format at all);
- for "same results" requests, the old and new code compared on 1,000 seeded random inputs, or a
  command-line program's two versions run with the same arguments;
- when the request says what must not happen ("nothing is deleted"), the files listed before and
  after a run in a scratch folder.

COMU spent two to five times the reference's tokens while the provider throttled both; with no
throttling in round 15 the reference spent 5.9M to COMU's 3.5M, on long loops in two tasks. A single
run moves by two or three tasks either way. Per-run tables are in `evals/README.md`.

The 13 core tasks are the ones COMU's checks were built from, so the 37 of 39 says more about those
tasks than about coding in general. Two later sets test that:

| | COMU | Reference loop |
|---|---|---|
| 9 held-out tasks, written after round 15 (`holdout1`) | 4 of 9, 4.3M tokens | 3 of 9, 3.6M |
| The same 9, the latest runs (`holdout3-comu`, `holdout2-reference`) | 6 of 9 (81 of 86 hidden tests), 4.0M | 1 of 9 (58 of 86), 3.8M and a timeout |
| 6 fresh tasks, none used to build a check (`fresh1`) | 1 of 6 (41 of 59 hidden tests), 2.4M | 2 of 6 (47 of 59), 8.9M |
| The same 6, COMU's latest run (`fresh3-comu`) | 2 of 6 (51 of 59), 4.8M | (not run again) |
| 6 blind tasks, written after the fresh set shaped changes (`blind1`) | 0 of 6 (46 of 64 hidden tests), 6.6M | 1 of 6 (40 of 64), 14.5M |
| The same 6, all runs so far (COMU five, reference two) | 0 of 6 each time (46, 50, 46, 43, 52 of 64) | 1, 0 of 6 (40, 25 of 64) |
| 6 sealed tasks, written after the blind set shaped changes (two runs each) | 1, 0 of 6 (37, 33 of 55 hidden tests), 7.4M, 5.4M | 0, 0 of 6 (29, 30 of 55), 9.0M, 6.6M |

On tasks it was not tuned on, COMU started level with the bar. After the loop fixes from the blind set, it leads on every set by hidden tests, and on the held-out set by five tasks; but the held-out tasks have shaped COMU's checks before, and single runs move by two or three tasks. Leave out the one fresh
task where a provider bug stopped COMU before it changed anything (since fixed), and the two passed
the same 40 of 50 hidden tests, COMU on 2.4M tokens to the reference's 3.4M. Almost every miss, on either
side, is one sentence of the request that none of the model's own tests checked.

## Where COMU trails, and the roadmap

Done in this round, in order:

| Block | What | Why it mattered |
|---|---|---|
| 1 | Edit matching cascade, `replaceAll`, closest-region hints, shared with the approval card | "oldText not found" cost whole turns; multi-file renames stalled |
| 2 | `COMU.md` / `AGENTS.md` / `CLAUDE.md` in the prompt | Every other agent reads them |
| 3 | `find_files` glob tool; `search_text` gets `path` and `include` | The model had to dump the tree to find a file |
| 4 | Deterministic context compaction with a journaled event | Long tasks were eventually refused |
| 5 | Native Ollama chat with `num_ctx`, `/api/show` capabilities, clear refusals | Local models ran at 4k on most machines |
| 6 | Undo a turn: reverse each file's diff, write only when two hashes prove it, all or nothing; rewind from the thread or the command palette | Checkpoints were recorded but nothing could restore from them |
| 7 | The editor's diagnostics in the result of every write, new problems marked from old, refused by hash if stale, nothing waited for without an editor | The model learnt it broke the build only at final verification |
| 8 | MCP over stdio and streamable HTTP, tools under COMU's contract, approvals and journal; a workspace's servers run only once approved per definition | Every competitor had it; a repository's own servers are a code-execution risk, so they are gated (decision 0018) |
| 9 | `comu run`, `comu undo`, `comu models` on the same runtime, in process: the panel's rows in the terminal, numbered approvals, `--json` events, exit codes for CI; read only and approval-denying when there is no terminal | CI and people outside VS Code had no way in; a headless run must never change files nobody agreed to |
| 10 | A ranked repository map in every tool-using task's first prompt (Aider's PageRank, made stricter about member names, focused by the editor's file, the request and the session), sized to a sixteenth of the window at most, cached; `list_symbols` for any file's outline | The model spent its first requests finding its way; read from disk without running anything (decision 0019) |
| 11 | Parallel workers (up to four at once), and implementation workers that change a private copy of the working tree and return a proposal the lead agent applies file by file through its own approval, checkpoint and diagnostics, with non-overlapping edits carried onto files that moved | Independent work ran in sequence and large changes could not be split; a worker writing to the workspace would bypass every guarantee (decision 0020) |
| 12 | Every command and check in an operating-system sandbox (bubblewrap on Linux, Seatbelt on macOS): workspace writable, the rest read-only, credentials and agent sockets hidden, no network by default; a command leaves it only with a person's approval, in every autonomy mode | Test scripts are arbitrary code and auto mode let them do anything the user could (decision 0021) |
| 13 | MCP stdio servers in the same sandbox (credentials and sockets hidden, writes confined, network kept); only a user's own server may opt out | A server is often `npx -y` from a repository's definition, and kept running (decision 0022) |
| 14 | MCP servers in the CLI, under the extension's trust rule: yours start, a workspace's after one approval in a terminal; `comu mcp` lists them | The CLI had no MCP at all |
| 16 | The session full screen in a terminal (`comu`): the panel's thread from the same reducer, approvals as a choice under the diff (a key typed as one appears answers nothing), Esc to stop, Shift+Tab for autonomy, `/model`, `/mode`, `/undo`, `/mcp`; one session shared with VS Code | Outside VS Code there was only a line-at-a-time CLI. Building it surfaced a runtime bug: events minted the same clock-only id, and the panel dropped the end of a task as a repeat |
| 17 | `comu acp`: an Agent Client Protocol agent (v1) over the same runtime. It streams replies and thinking, shows each tool call with its file and each edit as before and after, sends the plan, makes every approval the editor's permission prompt, offers modes and a model menu, replays the folder's session, and provides /undo. Tested with the protocol's own client and validated against its published schema | One protocol reaches every editor that speaks it, instead of a client for each |
| 18 | Conversations: start a new one, list them, resume any, in VS Code (panel buttons, commands), the terminal (`/clear`, `/resume`, `comu sessions`, `run --new`) and ACP (`session/new`, `session/list`, `session/load`); each surface names its conversation, so two on one folder never mix | A folder had one conversation forever, so every message carried the history of everything asked there before |
| 19 | Custom slash commands: Markdown prompts in `.comu/commands` or yours, with `$ARGUMENTS`/`$1`–`$9`, a description, an argument hint and a mode; Claude Code's `.claude/commands` read as they are; suggested in the prompt box, listed in the terminal and an ACP editor's menu; never a shell | Every agent in the set lets a person keep their own prompts; COMU did not |

Next, in priority order:

| Block | What | Notes |
|---|---|---|
| 15 | A sandbox on Windows (AppContainer) | The one platform where commands still run unconfined; needs a native helper and a Windows runner |

## Sources

- OpenCode: `github.com/anomalyco/opencode` (docs under `services/site/src/docs/content/`:
  agents, tools, compaction, permissions, mcp-servers, snapshots, migrate-v1); edit matching in
  `packages/core/src/tool/plugin/edit.ts`; issues #11176, #20695, #36423, #38528, #45442, #47902.
- Ollama: `github.com/ollama/ollama` (`cmd/launch/`, `docs/*.mdx`, `server/routes.go`,
  `server/sched.go`, `types/model/capability.go`); PR #18393 (built-in agent removed); TechCrunch,
  2026-07-09 (funding and users).
- Others: the READMEs and docs of Cline, Kilo Code, Aider, OpenHands, Goose, Codex CLI, Gemini CLI,
  Qwen Code, Crush, Continue, Pi and DeepSeek Harness; the Roo Code, Continue and Gemini CLI
  status notices; LessWrong, "Measuring coding agent misalignment in the wild"; arXiv 2511.21654
  (EvilGenie).
