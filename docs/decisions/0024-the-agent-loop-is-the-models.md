# 0024. The agent loop is the model's: a shell, text results, and checks handed back

Status: accepted
Area: agent core, tools, verification

## Problem

COMU was measured against a minimal agent loop built the way OpenCode and Codex build theirs,
on the same model (Nemotron 3.5 Lightning 30B-A3B), over thirteen graded coding tasks with hidden
tests (`evals/`). The minimal loop passed 10 of 13; COMU passed 6, and used several times the
tokens. Its transcripts showed why. Almost none of it was the model:

- **A failed edit ended the task.** Before a write, COMU recorded the file to tell a partial write
  from a clean failure, but for a file already edited in the task it compared against the start of
  the task. Any failed edit after a successful one looked like corruption and the task failed
  (`WORKSPACE_STATE_CHANGED_AFTER_TOOL_FAILURE`), with the work half done.
- **A template drove the loop.** A plan was chosen before anything was read (investigate,
  implement, validate; or a repair plan when the request said "broken"), and each time the model
  stopped, the next step began with nothing new said.
- **Results were JSON.** A file came back as one escaped string with `\n` for line breaks and no
  line numbers, wrapped in a hash and a size; the model had to un-escape it to write an edit.
- **No shell.** Commands were an executable and an argument list from an allowlist: no pipes, no
  `&&`, no `python3 -c`, no `ls`, no `rm`. A model cannot try a function or trim test output.
- **Twenty-three tools** on every request, several overlapping, for a model with 3B active
  parameters to choose among.
- **Unclear requests went read-only.** A bug report with a traceback matched no rule; the model
  classifier's reply could not be parsed; a clarifying question nobody could answer led to ASK
  mode, where nothing can be fixed.
- **Checks that could not run failed the task**, so correct work was reported as failed (no
  `pytest` installed; a plain Python package was not recognised as Python at all).
- **`comu run` stopped at 30 steps and 5 minutes**, mid-work.

## Decision

The loop is the model's, as in the agents that code well, and COMU's safety and verification sit
around it rather than in front of it:

- **The model works until it stops calling tools.** No template plan. The model keeps its own
  plan with `update_plan`, which the interface shows as the to-do list. Once every step is marked
  done, the answer to `update_plan` asks for the final report with no tool call, rather than
  "continue with the work". A model told to continue after it had finished sent the same finished
  plan again 35 times in rounds 10 and 11, each one a request to a provider that limits them.
  The tool asks to be sent in the same answer as the next tool call: in those rounds each of its
  59 changes to the plan came in an answer of its own. An answer that is nothing but a finished
  plan is the model stopping, while the review is still to come. After the review, the second
  such answer gets one request without tools, for the report. A plan call that cannot be read,
  once the plan is finished, is answered as unchanged, not as an error. In round 13, py-unicode
  wrote its report at 114 seconds with a plan update beside it. It took "unchanged" and an error
  for the tool failing, and sent the finished plan 17 more times before 664.
- **Tool errors go back to the model as text and never end the task.** A failed call that changed
  a file anyway is recorded as a change and the model is told to read the file again. The
  integrity check compares against the file just before the call.
- **When the model stops, COMU runs the project's checks.** If they fail, the failure, with the
  check's output, is handed back to the model to fix, up to `maxRepairAttempts` rounds (3), within
  the task's time budget. Then the completion gate judges what it sees. Checks that cannot run make
  the task *completed, not verified*, with the reason, never *failed*.
- **An answer cut off at the output limit is not the model stopping.** When the provider reports
  that it stopped the answer at its length limit (`finish_reason: "length"`, Ollama's
  `done_reason`), and the answer has no call and no words for the person, only reasoning, the model
  is told the reasoning is gone and asked to take the step it had settled on, with short reasoning.
  This happens at most three times in a row. In rounds 11 and 12, `js-lru` reasoned for two minutes
  about whether its test or its code was wrong, reached 16,384 tokens, and was taken as done: the
  checks ran and a repair round went on work not yet made. A cut-off answer with words in it is a
  long report and still ends the task. An empty answer the provider did *not* mark as cut off is treated the
  same way, with a note that says only that nothing was done: in the first fresh run, `js-semver`
  reasoned for 16,384 tokens after reading three files, the answer came back with no words, no call
  and no length flag, and the task ended with nothing changed. Saying nothing is never "done". The
  flag was missing because the NVIDIA provider never read `finish_reason` at all, streamed or not;
  it does now, so on that API the cut-off case had never been caught before.
- **A model going round in circles is stopped.** Three identical calls in a row get a note. Once
  something has changed, twelve calls that change nothing get a note saying so, and at twenty-four
  the tools are withdrawn so the model writes its report (a check handed back as failing restores
  them). On the benchmark a model fixed js-async by its thirteenth call and then ran the tests and
  the diff thirty-eight more times, each a little differently, until the task's time ran out.
- **Tests that passed and fail again are pointed out.** COMU reads the test names a command prints
  (node:test, pytest, unittest, Jest, Vitest) and keeps, for each command, the run with the fewest
  failures and the files as they were then. When a later run fails more tests and some of them
  passed in that run, its result names them and shows the lines changed since, with the advice to
  find the break rather than rewrite the file. In round 9, `js-lru` got down to three failing tests,
  then one edit broke five more; the model did not notice and spent the next ten minutes rewriting
  the file. The note is repeated on each such run (an earlier result of the same command is elided
  once it runs again), at most six times a task.
- **A test no change makes pass is questioned.** When a test has failed in four or more runs of the
  same command, with the code changed between each, and has never passed, the result names it and
  asks the model to check it by hand against the request: a test expecting something the request
  does not say is wrong, and otherwise the path it takes through the code shows the bug. In round
  10, `js-lru` ran its tests nineteen times; its own test expected an eviction from a cache that was
  not yet full, and fixing the code for it broke the tests that were right, over and over. Reruns
  with nothing changed do not count, and the note is given only while most tests pass: with most
  failing, the suite is broken as a whole (a syntax error, a failed import). node's `describe()`
  rows are left out: they only repeat their tests. When a test run's output is longer than the
  model is shown, the result also lists the failing tests COMU read from all of it.
  When the last three changes all went to the code, and a test file written in the same task stayed
  the same, the note names both and says that test file is as likely to be wrong as the code: what
  it sets up, calls and expects. In round 12, `js-lru` rewrote `src/lru.js` seven times against
  seven failing tests of its own; the hidden tests passed, so the code was right. Its tests expected
  keys in the wrong order and moved a clock the cache never read. A test file that was there before
  the task is not named this way.
- **Changes checked only with one-off commands get tests asked for.** When the model has changed
  one code file five times since the last test run, with two or more other commands between (the
  `python3 -c "print(parse(...))"` kind), the result of the write says that a one-off command shows a
  case or two and nothing compares one version with the next, and asks for the request's cases as
  tests, one per case, run after every change, so that the notes above can name what a change
  broke. Changes with no commands between them are ordinary work and get no note. Said at most
  twice a task, from the fifth change and from the tenth; a request that forbids changing the tests
  gets the tests asked for in a file of their own. In the first held-out run, `py-csv` rewrote its
  parser about forty times in twelve minutes, each checked with prints, and timed out with a parser
  that never returned on blank lines.
- **One error behind many failures is named.** When most failing tests, three or more, stop on
  the same error that is not an assertion (`assert is not a function`, `name 'now' is not
  defined`), the result says one cause breaks them all, often how the test file imports and calls
  its helpers or how the code under test is loaded. On this model the first test file for `js-lru`
  made that mistake in every round; in round 12 twenty tests failed on it for ten runs while the
  model changed the code under test.
- **A test file that stops at its first failure is named.** When node reports the test file itself
  as the one failing test, on an assertion thrown at the file's top level, the result says its
  checks run outside `test()` calls, so each run shows only the first failure, and asks for each
  check in its own `test()`. In round 13, `js-lru`'s own test file was written that way after
  `describe` failed unimported, and it took fifteen runs to see its failures one at a time. A file
  that fails to load (a bad import) is left to its error message.
- **Output is held to the formats the request gives.** A request that writes an output line in
  backticks with placeholders (`would delete <path>`, `<N> files would be deleted`) gives a format.
  An output line that starts or ends with the format's fixed words, two or more, but does not fit
  it is named in the command's result, each line at most twice. Command lines (`node bin/x.js <dir>`)
  and fragments with less fixed text are not formats. `js-cli-flag` printed
  `would delete would delete old.txt` in four of eleven rounds; in round 11 the model saw it four
  times and reported the flag as working. A format's fixed words right after the start of another
  line the request gives (`deleted would delete a.log`, where the request also has
  `deleted <path>`) are named the same way. A format no command in the task has printed is named
  in the review. In round 13 every dry run came after a normal run had deleted the files, so it
  printed only `0 files would be deleted`, and its `deleted would delete a.log` lines were never
  seen.
- **Results are text**: numbered lines from `read_file`, `path:line: text` matches, a command's
  exit code and the end of its output, an edit's changed lines. `edit_file` accepts `oldText`
  pasted with the line numbers still on.
- **`execute_command` runs a shell line** (bash, sh, or cmd on Windows) inside the task's sandbox,
  with a timeout the call can raise to ten minutes. A policy still refuses, wherever they sit in the
  line: git changes (the governed git tools do those), privilege changes, disk tools, deletion
  outside the workspace, network tools without the person's say-so, and publishing. In *Ask before
  edits* every command is approved as the exact line.
- **Seven tools by default**: read, list, find, search, edit, write, run. The governed git tools are
  offered when the request is about git, workers when it asks for parallel work, MCP servers' tools
  always. The rest stay registered for COMU's own use (verification runs the checks).
- **Unclear requests are worked on with tools.** Rules recognise a change asked for in any
  sentence and bug-report wording (crash, traceback, slow); when neither the rules nor the model can
  place a request, COMU acts, within the autonomy setting, instead of asking. A message that points
  at nothing ("take a look at this") is still asked about.
- **Python is checked with what the machine has**: pytest when installed, `python -m unittest`
  otherwise; plain packages and test folders are recognised. A test run that finds no tests
  (pytest's exit code 5, "NO TESTS RAN", "No tests found", `# tests 0`) could not run; it is not a
  failure. Handed back as one, `py-perf` spent its repair rounds, in three runs, looking for tests
  the project does not have, and the review never came.
- **`comu run` has the panel's budget**: 100 steps, 30 minutes.

### Answers that do nothing, and how a task ends (added after the blind benchmark set)

The blind set (`evals/tasks-blind`) showed four tasks out of six ending badly for reasons that had
nothing to do with the code. Each is now handled in the loop:

- **An answer that only announces a step** ("Now let me add comprehensive tests to…:") is not a
  report. A short answer like that, with no call, is asked for the step, twice at most in a task
  (`announcesAction`). Taken as the report, it ended `py-args` and `py-cron` before the tests they
  announced were written.
- **An empty answer that spent far more output tokens than it shows** most likely held a tool call
  the provider could not parse, often a whole file in one write. It gets its own note: a call was
  likely lost; write the file in parts (`lostCallSuspected`). Seven runs had such answers. The
  reference loop has no such retry, and its blind `js-merge` ended on one at its third step.
- **Finish-like tool names** (`final`, `finalize`, `task_done`, `submit_result`) end the task, unless
  a registered tool has the name. Any unknown tool's error says to reply with the report as plain
  text. `js-template` called `final` eleven times until the call limit.
- **Files a command changed** (`sed -i`, `echo >> file`) join the change set after each command. The
  completion gate used to fail such a task as changed from outside: 10 runs in the benchmark's
  history, 8 of them on work that passed every hidden test.
- **A stream cut off after a long answer is tried again.** The provider retry budget counts time
  spent waiting, not time spent receiving (`ModelRequestManager`).

## Consequences

- On the benchmark, COMU went from 6 of 13 to the scores in `evals/README.md`; the gap to the
  minimal loop is what to work on next, task by task.
- The shell is broader than the allowlist was. Inside the sandbox that costs little; without one
  (Windows today, or `sandbox.mode: off`), *Act without asking* runs model-written shell lines
  unconfined, as Codex and Claude Code do in their equivalent modes. *Ask before edits* shows every
  line first.
- `web_docs`, `list_symbols`, `get_workspace_tree`, `create_file`, the `run_*` checks and the git
  read tools are no longer offered by default; a host can offer its own set (`offeredTools`).
- The repair engine's time budget and duplicate-strategy stop are no longer how repair ends;
  rounds and the task budget are.
