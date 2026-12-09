# 0025. The model reviews its own diff once before the work is handed over

Status: accepted
Area: agent core

## Problem

After decision 0024, COMU's loop works the way the minimal reference loop does. On the same model,
the failures both loops still had were not about tools or flow. They were endings. The model wrote
a change, ran something, and stopped, and the change was wrong in a way it would have seen if it had
looked at the change as a whole:

- `js-cli-flag`: adding a `--dry-run` flag, the model also dropped the `deleted ` prefix from every
  line of the normal output. The task said "without the flag, behaviour is unchanged".
- `py-rename`: every call site was renamed, but a test method still carried the old name. The task
  said "everywhere".
- `py-perf`: the faster version returned duplicates in the order they were found, not in the order
  of first appearance. The task said "without changing their results in any way".

None of these repositories had a test that catches the mistake, so handing failing checks back
(decision 0024) could not help. A person reviewing the diff would catch all three: each one is a
removed or changed line that did not have to change, or a requirement read loosely.

## Options

1. **More instructions in the system prompt.** Already there ("keep what already works working",
   "go through the requirements one by one"). The model reads them at the start and has forgotten
   them by the end of a forty-call task.
2. **A second model as reviewer.** Stronger in principle, but it needs a second model configured, and
   with a small local model the reviewer is the same model anyway.
3. **The same model reviews its own diff, once, at the point it says it is done.** Chosen.

## Decision

When the model first stops calling tools on a task that changed files, and the project's checks did
not just fail, COMU sends back one message with the request, quoted, and the unified diff of every
file the task changed. It asks for a check of three things, one at a time: each requirement met
exactly, everything not asked for unchanged, no leftovers. The model either fixes what it finds or
replies with its final report.

- It happens **once per task**. A change made during the review is checked again (the verification
  is stale by then), but not reviewed again.
- It does **not** happen after checks that are still failing. Those have had their repair rounds,
  and another round under another name would only spend the budget.
- The diff is capped at 16,000 characters. Files that do not fit are named, for the model to read.
- A host can turn it off with `review: false` on the task's context. It is on by default.

## Consequences

- A task that changes files costs one more model call, plus whatever the review fixes. On a small
  model that is a few seconds and a few thousand tokens.
- The final message is the one written after the review, so it describes the reviewed work.
- The review sees the diff, not the conversation: it judges what was done, not what was said.
- The panel shows the step as *Reviewing the change against the request*.

## See also

- `packages/agent-core/src/loop_support.ts`: `reviewMessage`
- `packages/agent-core/src/orchestrator.ts`: the stop branch of the loop
- [0024](0024-the-agent-loop-is-the-models.md): the loop this sits in
