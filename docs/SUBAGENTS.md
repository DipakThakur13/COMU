# COMU Workers

## 1. Overview

The lead agent (`AgentOrchestrator`) can hand self-contained pieces of a task to supervised workers
(`SubagentManager` in `@comu/agent-core`) and keep working with what they report. Workers asked for in
one response run in parallel. The lead agent keeps sole authority over the user's workspace and over
completion: a worker investigates, checks, or prepares a change; only the lead agent changes files,
and only through its own governed write path.

---

## 2. Invariants

1. **The lead agent is the only writer to the workspace.** RESEARCH and VERIFICATION workers cannot
   write at all. An IMPLEMENTATION worker writes only in a private copy of the workspace (section 4);
   its change comes back as a proposal, and nothing reaches the workspace until the lead agent applies
   it with `apply_worker_changes`.
2. **Applied changes are ordinary changes.** Each file of an applied proposal becomes a `write_file`
   or `create_file` call down the lead agent's write path: the approval card with the real diff (in
   `ask` autonomy), the checkpoint that makes it undoable, the change record, the editor's diagnostics.
3. **Permissions only narrow.** A worker runs with the parent task's permissions intersected with its
   type's declaration (`SubagentManager.buildWorkerToolContext`). Which types the lead agent is offered
   follows the task's contract: RESEARCH always, VERIFICATION where commands may run, IMPLEMENTATION
   where files may change.
4. **Depth is one.** A worker cannot start workers.
5. **One end per worker.** Every worker that starts ends with exactly one terminal event
   (`subagent.completed`, `subagent.failed` or `subagent.cancelled`), from the manager alone, before
   the task's own terminal event. Workers a response started but the lead agent never read (because
   the loop stopped early) are stopped and recorded first.
6. **Bounded.** Per worker: steps, tool calls and wall-clock time by type. Per task: at most 8
   workers, 4 running at once, 60 worker steps in all. A worker whose budget runs out is asked,
   without tools, to report what it has; its row says it stopped at its budget. Worker usage is
   bounded by these limits rather than counted against the lead agent's own.

---

## 3. Worker types

| Type | Tools | Capabilities | Budget (steps / tool calls / time) |
|---|---|---|---|
| RESEARCH | `read_file`, `list_directory`, `find_files`, `search_text`, `list_symbols`, `get_workspace_tree`, `web_docs` | read, network | 8 / 16 / 3 min |
| VERIFICATION | the read tools, `run_tests`, `run_build`, `run_linter`, `run_typecheck`, `git_status`, `git_diff` | read, execute | 6 / 8 / 5 min |
| IMPLEMENTATION | the read tools, `edit_file`, `write_file`, `create_file`, all inside its private copy | read, write (private copy only) | 16 / 40 / 5 min |

Each worker gets a system prompt for its type and, when the task has a repository map, a smaller map
focused on its goal and paths (from the same cache, so it costs milliseconds). It sees only its goal
and the repository, never the lead agent's conversation, so the lead agent is told to give complete
goals.

---

## 4. Implementation workers

**The private copy.** Made when the worker starts, from the working tree as it is then (so the user's
uncommitted edits and the lead agent's changes so far are in it), by `createScratchCopy`:

- `.gitignore` is honoured at every level; version control, dependency and build folders are not
  copied; symbolic links are not followed; files over 4 MB are left out; a workspace over 20,000
  files or 256 MB of source is refused with a sentence saying what to do instead.
- It lives in the system's temporary folder, readable only by the user, and is removed when the
  worker ends, however it ends.
- It is not a `git worktree`: a worktree is a commit, and the work in progress is not in any commit;
  it would also need git, and creating one means running a command, which COMU does only through its
  command policy.

**Scope.** `delegate_subtask` takes `paths` for an implementation worker: the files or folders it may
change. A write outside them is refused and the worker is told to report the change instead. Giving
parallel workers different paths keeps their proposals from overlapping.

**The proposal.** The worker's first write to each file records the file as it found it; at the end,
every file it changed is diffed against that. The lead agent receives the diffs (bounded) and the
worker's id; the full contents stay with the manager until the task ends.

**Applying.** `apply_worker_changes({ worker, paths? })` compares each proposed file with the file in
the workspace now:

- unchanged since the worker started: the proposal is written;
- changed, but not in the lines the worker changed: the worker's edits are carried onto the current
  file (`rebaseChange` in `@comu/diff-engine`, no fuzz);
- changed in the same lines, deleted, or created by someone else meanwhile: a conflict, left alone and
  reported;
- already as proposed: reported, nothing written.

The lead agent gets one answer listing each file. Unapplied proposals are forgotten when the task ends.

---

## 5. Cancellation and failure

- Stopping the task stops every worker (and any it was waiting to start); their providers see the
  abort signal, and running subprocesses are ended through `ProcessManager`.
- A worker that fails returns its error as evidence. Nothing a worker does can fail the lead agent's
  task, and nothing it does reaches the workspace unless applied.
- Interfaces show a worker as one row, updated in place: started with its goal, ended with its summary,
  what it proposes (`proposes 2 files +5 −3`), or that it stopped at its budget. The CLI, which cannot
  update a line, prints the start and the end.
