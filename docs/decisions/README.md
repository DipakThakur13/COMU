# Architecture decision records

Short records of the structural choices in COMU that are not obvious from the code, and that
someone would otherwise be tempted to undo.

Each record states the problem, the options that were actually considered, the choice, and the
reasoning. They are written for whoever maintains this code next, including the person who wrote
it and has forgotten why.

A record describes the decision as it was made. When a decision is replaced, add a new record and
mark the old one superseded rather than editing history: the reasoning that turned out to be wrong
is usually the most useful part.

## Index

| # | Decision | Area |
|---|---|---|
| [0001](0001-replicated-reducer-with-sequenced-events.md) | The panel holds a replica built from a snapshot plus sequenced events | Extension ↔ webview |
| [0002](0002-autonomy-model-and-scope-keys.md) | Three autonomy levels, and grants keyed by what was actually shown | Approval |
| [0003](0003-approval-semantics-and-expiry-as-denial.md) | Every way an approval can end resolves to approved or denied, never nothing | Approval |
| [0004](0004-one-required-abort-signal.md) | One required `AbortSignal`, enforced by a conformance suite over the registry | Tools |
| [0005](0005-development-export-condition.md) | Workspace packages resolve to source through an export condition | Build |
| [0006](0006-benchmark-grading-contract.md) | The benchmark grades the workspace, never COMU's own report | Measurement |
| [0007](0007-a-stand-in-must-behave-like-the-thing-it-replaces.md) | A stand-in that does not behave like the thing it replaces tests nothing | Testing practice |
| [0008](0008-the-runtime-is-a-private-local-service.md) | The runtime is a private local service, and every layer assumes the others failed | Runtime boundary |
| [0009](0009-every-task-ends-with-exactly-one-terminal-event.md) | Every task ends with exactly one terminal event, guaranteed by the runtime | Runtime ↔ clients |
| [0010](0010-budgets-are-per-task-and-reported-back.md) | A budget is a per-task parameter with a ceiling, and the resolved budget is reported back | Runtime limits |
| [0011](0011-retry-depends-on-why-the-request-failed.md) | How many times a request is retried depends on why it failed | Model requests |
| [0012](0012-commands-are-allowed-by-name-and-git-by-subcommand.md) | Commands are allowed by name, git is allowed by subcommand and caller | Command execution |
| [0013](0013-no-shell-and-windows-shims.md) | No shell, ever — and what that costs on Windows | Command execution |
| [0014](0014-a-credential-never-reaches-the-shell.md) | The credential never reaches a command line, and everything written is checked first | Measurement |
| [0015](0015-a-measurement-that-takes-hours-must-survive-hours.md) | A measurement that takes hours has to survive hours | Measurement |
| [0016](0016-the-activity-stream-reports-work-not-state.md) | The activity stream reports the agent's work, not the orchestrator's state | Extension ↔ webview |
| [0017](0017-meaning-travels-in-a-typed-field-not-in-a-display-string.md) | Meaning travels in a typed field, never in a display string | Events and contracts |
| [0018](0018-a-workspaces-mcp-servers-run-only-once-approved.md) | A workspace's MCP servers run only once the person has approved each one | Extensibility, security |
| [0019](0019-the-repository-map-is-read-from-disk-ranked-and-bounded.md) | The repository map is read from disk, ranked by use, and bounded | Context, security |
| [0020](0020-workers-run-in-parallel-and-propose-changes-the-lead-agent-applies.md) | Workers run in parallel, and implementation workers propose changes the lead agent applies | Agents, security |
| [0021](0021-commands-run-in-an-operating-system-sandbox.md) | Commands run in an operating-system sandbox, and leaving it is always a person's decision | Security, tools |
| [0022](0022-mcp-servers-run-in-the-sandbox-and-the-cli-asks-first.md) | MCP servers run in the sandbox, and the CLI asks before starting a workspace's | Extensibility, security |
| [0023](0023-the-panel-is-a-chat-and-the-editor-goes-with-a-message-only-when-shown.md) | The panel is a chat, and the editor goes with a message only when it shows | Interface, privacy, approvals |
| [0024](0024-the-agent-loop-is-the-models.md) | The agent loop is the model's: a shell, text results, and checks handed back | Agent core, tools, verification |
| [0025](0025-the-model-reviews-its-diff-before-handing-over.md) | The model reviews its own diff once before the work is handed over | Agent core |
| [0026](0026-settings-are-one-table-saved-for-you-or-the-workspace.md) | Settings are one table, and the panel saves them for you or for the workspace | Interface, extension |
| [0027](0027-a-tasks-conversation-is-kept-to-a-working-size.md) | A task's conversation is kept to a working size, whatever the model's window | Agent core, context |
| [0028](0028-a-separate-reader-tests-the-work-against-the-request.md) | A separate reader writes tests from the request alone, and their failures go to the review (off by default: on this model it was more often wrong than right) | Agent core |

## What belongs here

A decision belongs here when it constrains future work: it rules out an approach someone would
reasonably reach for, or it looks like an arbitrary complication until you know what it prevents.

Routine choices do not. Library versions, file layout and naming are recoverable from the code and
from git history, and recording them here only makes the real decisions harder to find.
