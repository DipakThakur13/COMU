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

A requirement that names several things must hold for each of them, and the first check says so. In
the first held-out run, `ts-cache` was to keep callers from changing the cache "by changing an object
or array" the service gave them; the model copied the array `listUsers` returned, tested that, and
still returned the cached object itself from `getUser`.

- It happens **once per task**. A change made during the review is checked again (the verification
  is stale by then), but not reviewed again.
- It does **not** happen after checks that are still failing. Those have had their repair rounds,
  and another round under another name would only spend the budget.
- The diff is capped at 16,000 characters. Files that do not fit are named, for the model to read.
- A host can turn it off with `review: false` on the task's context. It is on by default.

### Findings COMU can see for itself

Guidance alone did not stop two mistakes on the benchmark. In both, the model chose the interface in
its first edit and its own tests used the same wrong interface, so they passed:

- `js-lru`: `export default class LRUCache` for "a module exporting a class `LRUCache`". Three of five
  runs.
- `js-slugify`: `slugify(title, maxLength)` for "an optional second argument `{ maxLength }`".

So the review message also carries findings that COMU works out from the request and the changed
files without running anything (`interfaceFindings`):

- a class or function the request names that a JavaScript or TypeScript file exports only as its
  default (quiet when the request asks for a default export);
- a parameter of a function the request names (or of the constructor of a class it calls with `new`)
  that the request writes inside an options object, taken as a plain parameter.

- in a request for speed (`speedFindings`), a value looked up inside a loop in a list the code
  builds (`x in a_list`, `.index`, `.includes`, `indexOf`). In round 6, `py-perf` kept
  `if v not in dups` on a list inside its loop: 31 seconds where 3 were allowed.

- in a request to rename something (`rename … X to Y`), every place `X` is still written in the
  workspace, found with the search tool just before the review. In round 7, `py-rename` renamed
  every call and import of `calc_total` and left `def test_calc_total` in the tests.

- a parameter the change appended to a function that no call passes, with the calls, found with
  the search tool. `js-cli-flag` failed this way in rounds 5 and 9: `cleanup()` gained `dryRun`,
  the command still called `cleanup(dir, days, onDelete)`, and `--dry-run` deleted the files.

- the other way round: a call the change added, in JavaScript or TypeScript, that passes more
  arguments than the one function of that name in the workspace takes (`addedCalls`,
  `declaredParameters`). JavaScript drops the extra ones without an error. In round 14,
  `js-cli-flag` passed `options.dryRun` to a `cleanup()` that never took it: the model had added
  the parameter, then taken it out again. Run over the final code of every recorded run, the check
  named this call there and in the reference loop's failed baseline run, and nothing else in 1,050
  added calls.

- a program the request names (a Python file with a `__main__` block, a script with a shebang or
  that reads `process.argv`) that the change touched and no command has run since, counting a
  command only if it ran while the file was as it is now and names the file or its module, or runs
  a test file of the task's that does (`unrunEntryPoints`). In the first held-out run, `py-config`'s
  `app/server.py` handed `load_config` its `--set` values without the `--set`s, so every option was
  ignored; the model's tests called `load_config` directly and never ran the server.

- a default the request describes (`` `sleep` (default: a setTimeout-based function) ``) written as
  a function that never uses its parameters (`stubDefaultFindings`). A model that passes a fake for
  every option in its tests writes a placeholder for the real one and never runs it. In the same
  run, `js-retry` had `sleep = (ms) => Promise.resolve()`, so no retry waited, and every test passed
  its own `sleep`. Run over the 579 changed files of every recorded run, the check named that line
  and nothing else.

- a function the request names in backticks that the change added or rewrote, in a project that has
  tests, when no test file mentions it, the model's own included (`untestedFunctionFinding`). The
  finding asks for a test on the request's own examples, with expected values taken from the
  request's words. A model that checks with prints reads what the code returns and takes it for
  right. In the same run, `py-dates`' `next_billing_date` gained "if the date is today, take the
  next one", against its own docstring; the model printed the dates, and the project's two tests
  never called the function. Over the 162 recorded runs whose diffs still apply, the check named that
  function and `js-large-file`'s new `invoiceTotal`, which no test calls, and nothing else. A
  project with no tests is left out: the request says whether it wants some.

- `parseInt` added to a script file when the request says a value must be a whole number or an
  integer (`lenientParseFindings`). `parseInt` reads the digits at the start and drops the rest, so
  "1.5" passes as 1 and "10s" as 10. In the same run, `js-retry` was to ignore a `retry-after` of
  "1.5" as not a whole number of seconds, and waited one second. Over the 205 recorded runs of both
  agents whose diffs still apply, the check named that line and nothing else.

- exact text the request gives in backticks (words with spaces; not a route, a command, an option
  or a line format), which the changed code writes inside a string, when the project has tests and
  none contains it (`untestedTextFindings`). A test that checks only that something is thrown
  passes whatever the message and whichever case throws it. In the second held-out run, `js-emitter`
  was to throw an `Error` with the message `Unhandled error event` when the first argument is not an
  `Error`; the code threw the argument itself, and its tests used `assert.throws(fn, Error)` with no
  argument and with an `Error`, never with anything else. Over the recorded runs of both agents, the
  check named that text in this task's two COMU runs (one passed, by luck) and nothing else.

- tests the model added for a request that reports something broken, which pass on the code as it
  was (`testsPassingOnOldCode`). If the last test command ran on the files as they are now, COMU
  runs it again in a scratch copy of the workspace (the project's `node_modules` or virtualenv
  linked in) with each changed code file put back as it was and the test files kept, and names any
  test the task added that passes there too: it does not set up the reported problem. The command
  runs only if the approval rules would let the model run it without asking. In the second held-out
  run, `js-ndjson` was to decode characters split across chunks; the model's test wrote each
  character in one chunk and passed on the old code, and the final code failed the hidden test
  that feeds one byte at a time. Run on that workspace, the old code passed 7 of the model's 11
  added tests, that one among them.

The findings about a file's own content (the export, the options object, the list lookup, the extra
arguments, the stub default, the `parseInt`) are also said in the result of the write that produced it, each at most twice, since the
review only comes when the model stops. In round 8, `js-lru` wrote a default-only export and spent its fifteen minutes
on its own failing tests; it never stopped, and never heard about the export.

Each finding names the file, the call or import that will break, and the fix. Each check is narrow
on purpose: a finding that is wrong costs the model a turn spent defending correct code.

Some requests get a check of their own, numbered after the four every review has:

- "without changing results", "same output", "behaviour is unchanged", "keep X working as it does
  now" and the like: compare the old code (from git) with the new in a loop over at least 1,000
  seeded random inputs, with values from a small pool so that they repeat in every order, values
  that compare equal across types mixed in, and order counted; print the first input where they
  differ. For a command-line program, run both with the same arguments, without any option the
  request adds, and compare their output line by line. In rounds 11 and 12, `js-cli-flag`'s normal
  run lost its `deleted ` prefix, or doubled `would delete`, and nothing compared it with the
  original. In round 12, `py-perf` compared the two on six inputs it chose itself, all about
  `1 == 1.0 == True`. Its new `find_duplicates` listed each value when it saw it a second time,
  where the old one listed values by their first appearance, and the second random input would
  have shown that;
- "too slow", "faster", "linear time" and the like: time the new code at the size the request names
  and at twice that size. Linear code takes about twice as long;
- "nothing is deleted", "never writes", "must not modify", "without uploading" and the like
  (`forbiddenEffects`): the clause is quoted back, with a request to list the files before and
  after a run in a scratch folder and compare, since output can be right while files change. In
  round 14, `js-cli-flag`'s dry run printed the right lines while `cleanup()` still deleted the
  files: the flag reached the code that prints, not the code that deletes. The model saw a file
  gone after a dry run, and a normal run after it finding nothing, and put both down to the clock.

The review also asks the model to name, for each requirement, the code that makes it hold, followed
into the functions it calls. In round 5, `js-cli-flag`'s `--dry-run` printed the right lines while
`cleanup()` still deleted the files.

## Consequences

- A task that changes files costs one more model call, plus whatever the review fixes. On a small
  model that is a few seconds and a few thousand tokens.
- The final message is the one written after the review, so it describes the reviewed work.
- The review sees the diff, not the conversation: it judges what was done, not what was said.
- The panel shows the step as *Reviewing the change against the request*.

## See also

- `packages/agent-core/src/loop_support.ts`: `reviewMessage`, `interfaceFindings`
- `packages/agent-core/src/orchestrator.ts`: the stop branch of the loop
- [0024](0024-the-agent-loop-is-the-models.md): the loop this sits in
