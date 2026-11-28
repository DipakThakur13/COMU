# 0020. Workers run in parallel, and implementation workers propose changes the lead agent applies

Status: accepted
Area: agents, security

## Problem

COMU's workers were a sketch: read-only, two per task, five steps each, started one at a time while
the lead agent waited. A task with three independent questions paid for three round trips in
sequence, and a task with five independent edits could not be split at all. Every agent the field
praises for large changes runs workers in parallel, and several let workers write.

Letting workers write is where it gets dangerous. COMU's guarantees about changes (a human approves
in `ask` mode, every change is checkpointed and undoable, the editor's diagnostics follow each write,
the completion gate sees every changed file) all hang off one write path, the lead agent's. A worker
writing to the workspace directly would bypass all of it, and several writing at once would race each
other and the lead agent on the same files.

The lifecycle had bugs too: the orchestrator announced each worker with an id the manager never used
(a row that never finished) and announced its end twice, and a worker stopped by the task's step limit
announced no end at all.

## Options

**1. Workers write to the workspace, with locks.** Rejected. Locks prevent torn files, not unreviewed
ones: every guarantee above would need re-implementing inside the worker, and a worker's half-done
change would be in the user's tree while it worked.

**2. Workers write to `git worktree`s, merged back with git.** Rejected. A worktree is a commit; the
user's uncommitted edits and the lead agent's changes this turn are in no commit, so the worker would
build on the wrong code. It needs git, and creating a worktree means running a command, which COMU does
only through its command policy. Merging back with git would again bypass the write path.

**3. Workers write to a private copy of the working tree; the lead agent applies what they propose
through its own write path.** Chosen.

## Decision

- Workers one response asks for start together, up to four of a task's at once, the rest queued.
  Each result is read back in call order. The manager is the only source of worker events, and every
  started worker ends with exactly one terminal event, before the task's.
- Budgets are per type and per task, with a wall-clock limit per worker. A worker out of budget is
  asked, without tools, to report.
- An IMPLEMENTATION worker (offered only where the task may change files) works in a copy of the
  working tree made when it starts: `.gitignore` honoured, links not followed, dependency and build
  folders left out, private to the user, removed when it ends. Its writes may be held to given paths.
  Its first write to each file records the file as it found it; what it changed comes back as a
  proposal with diffs.
- `apply_worker_changes` turns each proposed file into an ordinary `write_file` or `create_file` call
  down the lead agent's write path. A file changed since the worker started gets the worker's edits
  carried onto it when they touch only unchanged lines (`rebaseChange`, no fuzz); otherwise it is a
  conflict, reported and left alone.

## Consequences

- Independent work runs concurrently, and large changes can be split across workers without giving up
  approval, checkpoints, undo, diagnostics or the completion gate: an applied file is indistinguishable
  from one the lead agent wrote.
- A worker's change can be reviewed before anything changes, applied in part, or discarded by doing
  nothing.
- The copy costs a walk and a copy of the source tree per implementation worker (cloned where the file
  system supports it); very large workspaces are refused with a sentence saying so.
- Implementation workers cannot run tests: the copy has no dependencies. The lead agent verifies after
  applying, as it would its own change.
- Worker usage no longer counts against the lead agent's step and tool-call limits; it is bounded by
  the worker budgets instead, which are stricter per piece of work.
