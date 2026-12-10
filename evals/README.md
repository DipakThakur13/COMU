# COMU's coding benchmark

Thirteen small, realistic coding tasks, each a repository and a request, graded by tests the agent
never sees. It measures how well an agent *codes*: finds its way, changes the right files, keeps what
worked working, and checks its own work. Run it whenever the agent loop, its prompt or its tools
change.

| Task | Kind | What it asks |
| --- | --- | --- |
| `py-pagination` | bugfix | The last page of a listing is missing (an off-by-one in `page_count`) |
| `js-slugify` | feature | Make `slugify` production quality: accents, separators, `maxLength`, `untitled` |
| `py-rename` | refactor | Rename a function everywhere: definition, aliased imports, module calls, tests, docs |
| `js-failing-test` | debugging | A failing test whose cause is in another module (`Math.floor` on cents) |
| `py-cli-spec` | greenfield | Build a word-frequency CLI from a written spec, exit codes included |
| `js-async` | bugfix | `forEach(async …)` returns early and ignores a concurrency limit |
| `py-perf` | performance | Make two quadratic functions linear without changing a result |
| `js-large-file` | feature | Change one function in a 1,456-line file and touch nothing else |
| `py-write-tests` | tests | Write a test suite, graded by how many of 7 planted bugs it catches |
| `ts-endpoint` | feature | A DELETE endpoint and a query filter across store, router and app (TypeScript) |
| `py-unicode` | bugfix | A crash reported with a traceback, and a second symptom in the same report |
| `js-cli-flag` | feature | A `--dry-run` flag through argument parsing, logic, help text and README |
| `js-lru` | greenfield | An LRU cache with expiry from a spec, with an injectable clock |

### Held-out tasks

COMU's checks were built by reading its failures on the thirteen tasks above, so a high score there
can mean the checks fit those tasks rather than coding in general. `tasks-holdout/` holds nine more,
written after round 15. Their first run (`holdout1-*` below) came before any check was built from
them; COMU's failures in that run and the next then shaped four checks, so from `holdout2-comu` on they
are no longer held out. Run them with `--set holdout` (`--set all` runs every set).

| Task | Kind | What it asks |
| --- | --- | --- |
| `js-emitter` | bugfix | Four user reports against an event emitter: removal during `emit`, `off` for `once`, late listeners, unhandled `error` |
| `py-csv` | feature | Make a hand-written CSV parser follow RFC 4180, with the line an unclosed quote started on |
| `js-retry` | feature | Retries with exponential backoff, jitter and `retry-after` for an API client; POSTs only with an idempotency key |
| `py-dates` | bugfix | A crash on month ends, from a traceback, and the billing day that a simple fix lets drift |
| `ts-cache` | bugfix | Stale caches in a user service: renames, creates, deletes, and a caller sorting the cached list (TypeScript) |
| `js-promisify` | refactor | Promises for a callback API without breaking its callers; the CLI moved to async/await |
| `py-config` | feature | Layered settings: defaults, JSON file, `APP_` variables and `--set`, deep-merged, with type coercion |
| `js-orders` | debugging | A wrong order total across eleven modules: a percent coupon on one unit only, and tax before the discount |
| `js-ndjson` | bugfix | A streaming NDJSON parser fed chunks cut mid-line and mid-character, with line numbers for bad lines |

### Fresh tasks

`tasks-fresh/` holds six tasks written after the held-out set had been used for tuning. No check was
built from them; their first runs are the unbiased measure. Run them with `--set fresh`.

| Task | Kind | What it asks |
| --- | --- | --- |
| `py-plan` | feature | Build tasks in a stable dependency order, with cycles and unknown tasks reported, through a library call and a CLI |
| `js-queue` | bugfix | A task queue that stalls after a failure, breaks on tasks that return plain values and never reports idle |
| `py-wrap` | bugfix | Word wrap that overflows on long words, keeps runs of spaces and merges paragraphs |
| `js-semver` | feature | Prerelease ordering and ranges (`^`, `~`, comparators, `\|\|`) for a version helper, and the newest match |
| `ts-money` | debugging | Invoice amounts a cent off, through float parsing, per-line tax and formatting (TypeScript) |
| `py-logsum` | feature | An access-log summary gains `--since` across time zones, a status-class line, tie order, `--top` and a count of unreadable lines |

After `fresh1-comu`, two of COMU's changes came from reading its failures on these tasks: the
bug-report wording of decision 0028's tester and its retry. So from `fresh2-comu` on, the fresh set
is no longer unseen either.

### Blind tasks

`tasks-blind/` holds six more, written once the fresh set had shaped changes. Nothing in COMU was
built or tuned from them. Run them with `--set blind`.

| Task | Kind | What it asks |
| --- | --- | --- |
| `js-merge` | feature | A deep merge with stated rules (arrays, `undefined`, class instances, `__proto__`, no shared objects) for layered settings |
| `ts-router` | feature | A router that matched only exact paths: `:name` and `*`, precedence, query and trailing slash, `HEAD`, 405 with `allow`, 400 (TypeScript) |
| `py-args` | bugfix | A shell-style splitter: empty quotes, any whitespace, backslashes in and out of quotes, errors with positions, and a `join_args` that round-trips |
| `py-cron` | feature | The next run of a five-field cron expression: lists, ranges, steps, names, Sunday as 0 and 7, the day-of-month or day-of-week rule |
| `js-template` | bugfix | A placeholder renderer gains dotted paths, empty output for missing values, HTML escaping, `{{{ raw }}}`, filters and `\{{` |
| `py-todo` | bugfix | A to-do command line: ids never reused, multi-word `add`, errors with exit codes, `list` that never writes |

### Sealed tasks

The blind set shaped the fixes made after `blind1-comu`, so it no longer measures unseen work
either. `tasks-sealed/` holds six more, written after `blind5-comu`; nothing in COMU was changed
because of them. Run them with `--set sealed`.

| Task | Kind | What it asks |
| --- | --- | --- |
| `py-duration` | feature | Durations like `1h30m`, `750ms` and ISO `PT1H30M`, parsed with stated errors, and formatted back |
| `js-limiter` | bugfix | A token bucket that refills in whole steps, overflows its capacity and returns negative waits |
| `ts-diffstat` | bugfix | Per-file counts from a unified diff: content lines that look like headers, renames, deletions, binaries, `summary` (TypeScript) |
| `js-glob` | bugfix | A glob matcher: `*` within a segment, `**`, literal dots, classes and alternatives, dotfiles, escapes |
| `py-ini` | feature | An INI reader: comments, continuations, errors with line numbers, `${section:key}` references and cycles |
| `py-ledger` | debugging | A small bank across four modules: exact amounts, the overdraft edge, closed accounts, all-or-nothing transfers |

## Running it

```bash
# A model key is needed in the environment: NVIDIA_API_KEY (or the proxy that adds it).
pnpm --filter "@comu/cli..." build
node evals/run.mjs --agent comu --model nvidia/nemotron-3.5-lightning-30b-a3b
node evals/run.mjs --agent reference --model nvidia/nemotron-3.5-lightning-30b-a3b
node evals/run.mjs --self-check           # every grader fails the untouched repo and passes the reference
```

Options: `--set holdout` or `--set fresh` for the held-out or fresh tasks (`all` for every set), `--tasks a,b` for a subset, `-j 3` tasks at once, `--repeat 3` to measure variance,
`--timeout 900` seconds per task, `--label name` for the results folder. A run the provider ended
(rate limit or outage) without the work passing is run again from scratch after `--cool-down 90`
seconds, up to `--provider-retries 2` times, for every agent alike; the row records `attempts`.
On a free tier, `-j 1` keeps the provider from throttling the run itself.

`node evals/compare.mjs <label> <label> …` prints runs side by side as a markdown table.

Each run writes `evals/results/<label>/summary.md` and `summary.json`; `logs/` (not committed) has
each task's full transcript, its diff and its grading output. `python3 evals/trace.py <log>` prints a
transcript as the steps and tool calls it made.

## How it is graded

Each task copies `repo/` into a fresh git repository, runs the agent with the task's `prompt`, then
copies `hidden/` in as `eval_hidden/` and runs the task's `check`. Passing means the check exits 0.
The agent never sees the hidden tests; a task that says "do not change the tests" verifies they are
unchanged. `solution/` holds a reference solution, used only by `--self-check` to prove each grader
fails the untouched repository and passes a correct change.

## The agents

- `comu`: `comu run … --autonomy auto --json`, exactly as a person would run it from a terminal. From
  `blind5-comu` on it is also given `--max-time`, the per-task limit less a minute, so it can tell
  the model to finish before the harness stops it. The reference has no such budget.
- `reference`: `evals/reference-agent.mjs`, a deliberately minimal loop built the way OpenCode and
  Codex build theirs (one prompt, six tools: read, edit, write, bash, grep, glob; it runs until the
  model stops calling tools). It is the bar COMU's harness has to clear on the same model.

OpenCode and Codex themselves can be added (`evals/agents.mjs` has adapters for both, pointed at the
same OpenAI-compatible endpoint) once they are installed into `evals/.agents/`.

## Results

Same model for every agent: NVIDIA Nemotron 3.5 Lightning 30B-A3B. One run per task, so a single
task can flip between runs; compare totals, and use `--repeat` before reading much into one task.

| Run | Agent | What it measured | Passed | Tokens |
| --- | --- | --- | --- | --- |
| `baseline-reference` | reference | The bar: a minimal OpenCode/Codex-style loop | 10 / 13 | 2.8M |
| `baseline-comu` | COMU | COMU as 0.3.1 shipped it | 6 / 13 | 3.1M |
| `round1-comu` | COMU | The loop the model drives: a shell, text results, checks handed back (decision 0024) | 7 / 13 | 7.3M |
| `round3-comu` | COMU | The model reviews its own diff before handing over (0025); exact names; longer rate-limit waits | 11 / 13 | 5.3M |
| `round3-reference` | reference | The bar again, under the same provider conditions as round 3 | 7 / 13 | 1.5M¹ |
| `round5-comu` | COMU | A task's `/tmp` kept across its commands; repeated results not resent | 11 / 13 | 3.0M |
| `round6-comu` | COMU | Each request kept to a working size (0027); `rm` of the task's own `/tmp` | 10 / 13 | 3.1M |
| `round6-reference` | reference | The bar a third time | 11 / 13 | 1.7M² |
| `round7-comu` | COMU | The review names default-only exports and options objects taken as plain parameters, and compares old with new for "same results" requests | 9 / 13 | 2.8M |
| `round8-comu` | COMU | A test run that finds no tests no longer reads as a failure; rename leftovers searched for; speed requests timed; temperature 0.6 | **12 / 13** | 3.8M |
| `round9-comu` | COMU | Findings about a file said when it is written, not only in the review | 10 / 13 | 3.4M |
| `round9-reference` | reference | The bar a fourth time, straight after round 9 | 9 / 13 | 0.7M³ |
| `round10-comu` | COMU | The review asks for proof that can fail, not pointing; a parameter no call passes; tests that passed and fail again named | **12 / 13** | 3.8M |
| `round11-comu` | COMU | A test that has failed after every change and never passed is questioned | 11 / 13 | 3.6M |
| `round12-comu` | COMU | Output held to the line formats the request gives; one error behind many failures named | 11 / 13 | 3.0M |
| `round13-comu` | COMU | Its own failing tests questioned when only the code changes; 1,000 seeded random inputs for "same results"; a cut-off answer resumed | **12 / 13** | 4.2M |
| `round14-comu` | COMU | An answer that is only a finished plan ends the turn; formats no command printed, and test files with top-level checks, named | **12 / 13** | 3.3M |
| `round14-reference` | reference | The bar a fifth time, straight after round 14 | 9 / 13 | 1.3M |
| `round15-comu` | COMU | A call that passes more arguments than the function takes named; what the request says must not happen checked on disk | **13 / 13** | 3.5M |
| `round15-reference` | reference | The bar a sixth time, straight after round 15, with no refusals either | 9 / 13 | 5.9M |
| `round17-comu` | COMU | Everything since round 15, from the held-out, fresh and blind sets: the loop fixes, the request list in the review, budget notes, `--max-time` | **13 / 13** | 3.5M |

¹ Two tasks hit the 15-minute limit and record no tokens.
² Three tasks hit the 15-minute limit with the work done; they passed and record no tokens.
³ Two tasks (`js-lru`, `py-cli-spec`) hit the 15-minute limit with the work done; they passed and record no tokens.

The reference loop scored 10, 7, 11, 9, 9 and 9 on the same tasks: provider throttling and the model's
own variance move a single run by several tasks. Round 15 is the best run by either agent, 13 of 13;
rounds 8, 10, 13 and 14 passed 12. Over each agent's three most recent runs COMU passed 37 of 39
(12, 12 and 13) and the reference 27 of 39 (9, 9 and 9). Run back to back, COMU won rounds 3 (11 to 7), 9 (10 to 9), 14 (12 to 9) and 15 (13 to 9) and
lost round 6 (10 to 11); the reference won the baseline, 10 to 6. In round 9 COMU passed the Python tasks the reference
dropped (`py-perf`, `py-rename`, `py-unicode`) and the reference passed the JavaScript tasks COMU
dropped (`js-async`, `js-cli-flag`, `js-lru`). COMU spends several times the tokens; the
reference's totals also leave out the tasks it timed out on. The reference has not passed `py-perf` in any run. Until round 8, COMU read pytest's "no tests ran"
(the task's project has none) as a failed suite, so the review that compares old results with new
never came; in round 8 it did, and the model compared the two from `git show HEAD:dedupe.py`.
`js-slugify` was first passed by the reference in round 6 and by COMU in round 8, and COMU has
passed it since. `js-lru` went unpassed from round 5 until the reference's round 9, which left
working code as its time ran out. COMU's round 8 wrote a default export and spent its fifteen
minutes on its own failing tests, never reaching the review; COMU now names the export in the
result of the write. Round 9 got its own tests down to three failures, broke five more with one
edit and rewrote the file until time ran out; COMU now names tests that passed before and fail
again, with the lines changed since. That note fired in round 10, but the model's own tests were
wrong (one expected an eviction from a cache that was not yet full), so fixing the code for them
broke the right ones; COMU now also names a test that has failed after every change and never
passed, and asks for it to be checked against the request by hand. In round 11 the model ignored
both notes and swapped between two versions of the file until time ran out; its code then passed
six of the seven hidden tests. The same round's `js-cli-flag` printed `would delete would delete
old.txt` four times and reported the flag as working; COMU now names output lines that do not fit
a format the request gives.

Round 12's first attempt was lost when the machine restarted after six tasks; in it, `js-cli-flag`
passed, the doubled prefix named by the format check. In the rerun, the first test file for
`js-lru` failed 24 tests on one error, `assert.strictEqual is not a function`; COMU named it, and
the next run failed 9. `js-lru` then passed, COMU's first pass of it since round 5, at the time
limit, with seven of the model's own tests still failing. They expected keys in the wrong order
and moved a clock the cache never read, and the model rewrote the code seven times without
touching them; COMU now says when the latest changes all went to the code and the failing tests
are ones written in the task. `js-cli-flag`'s normal run lost its `deleted ` prefix, and `py-perf`
listed duplicates by their second appearance instead of their first. Both had compared new with
old too loosely: on a few inputs the model picked, or not at all. The review now asks for both
versions of a program run the same way, and for a loop over 1,000 seeded random inputs.

Round 13 passed 12. `py-perf` passed: the model ran the seeded comparison, found `find_duplicates`
differing on the first input it tried, and fixed it. `js-lru` passed again, in 853 seconds: its
test file called `assert` at the top level, outside any `test()`, so each of 15 runs stopped at the
first failure and showed nothing after it; COMU now names such a file and asks for each check in a
`test()` of its own. `js-cli-flag` failed on the same doubled prefix as round 11, `deleted would
delete a.log`. The model always ran the normal cleanup before the dry run, so the dry run had
nothing left to list and the format check never saw a line to name; the review now names a format
the request gives that no command printed, and asks for the program to be run on input it will act
on. `py-unicode` passed with its fix in at 75 seconds and its plan finished at 96, then ran until
737: the model wrote its report at 114 with a plan update beside it, took "The plan is unchanged"
for the tool failing, and sent the finished plan 20 times, looking at its work between, until its
tools were withdrawn. An answer that is nothing but a finished plan now ends the turn while the
review is still to come; after it, the second such answer gets one request without tools, for the
report. Tokens rose to 4.2M, a million of them `js-lru`'s.

Round 14 passed 12 again, on 3.3M tokens and 4,369 seconds against round 13's 4.2M and 5,148.
`py-unicode` took 218 seconds instead of 737: at 117 the model's only call was a plan with every
step done, COMU took it as the model stopping, and the checks and the review came at once.
`js-lru` passed in 647 seconds, its own checks inside `test()` calls this time. `js-cli-flag`
failed in a new way: its output was right, and its dry run deleted the files. `bin/cleanup.js`
passed the flag to `cleanup()`, which never read it. The model saw a file gone after a dry run,
and a normal run straight after one find nothing to delete, and put both down to the files'
timestamps. The review now quotes what the request says must not happen ("nothing is deleted")
and asks for the files to be listed before and after a run.

The reference loop, run straight after, passed 9: it failed `js-large-file`, `js-lru`, `js-slugify`
and `py-perf`, all of which COMU passed, and passed `js-cli-flag`, which COMU failed. It used 1.3M
tokens and 1,839 seconds to COMU's 3.3M and 4,369. Its `js-cli-flag` change made `cleanup()` take
the flag, where COMU's model had added the parameter and then taken it out again while the entry
point still passed it. COMU now names a call that passes more arguments than the one function of
that name takes; run over the final code of every recorded run, it named that call, the same call
in the reference's failed baseline run, and nothing else.

Round 15 passed all 13, the first full run by either agent, on 3.5M tokens and 1,911 seconds. The
provider refused none of its 315 requests, against 371 refusals in round 14 and 502 in round 13, so
its time does not compare with earlier rounds. `js-cli-flag` made `cleanup()` take the flag in its
first edit to it, at 53 seconds, so the extra-argument check had nothing to name; after the review,
the model set up a scratch folder, ran the dry run, listed the folder and ran it again, as the review
now asks. `js-lru` passed at the 15-minute limit, with its work done.

The reference loop, run straight after under the same conditions, passed 9 again: it failed
`js-lru`, `js-slugify`, `py-perf` and `ts-endpoint`. With nothing throttled it used 5.9M tokens to
COMU's 3.5M, 2.0M of them on `js-lru` and 2.9M on `py-cli-spec` (102 tool calls), so COMU's lead in
tokens on earlier rounds partly reflects how throttling cut the reference's long loops short.

Throttling takes much of the time limit. In rounds 10 and 11, waiting out 429 refusals cost about
220 seconds a task (430 of `py-cli-spec`'s 669 in round 11). Across rounds 10 to 12, the share of
first requests refused grew with the requests sent in the minute before: 28% after three or fewer,
67% after twelve or more. In round 10 about one request in six carried no work: a plan update sent
alone, or a finished plan sent again. COMU now asks for plan
updates and independent reads to go with other calls, and for the final report once the plan is
done. Each run's table is in `results/<label>/summary.md`.

### Held-out results

| Run | Agent | What it measured | Passed | Tokens |
| --- | --- | --- | --- | --- |
| `holdout1-comu` | COMU | COMU as round 15 left it, on tasks it was never tuned on | 4 / 9 | 4.3M |
| `holdout1-reference` | reference | The bar, straight after | 3 / 9 | 3.6M |
| `holdout2-comu` | COMU | Round 16: the checks built from `holdout1-comu`'s failures | 4 / 9 | 3.6M |
| `holdout3-comu` | COMU | The blind set's loop fixes, the review's request list, the retry budget | 6 / 9 | 4.0M |
| `holdout2-reference` | reference | The bar, straight after `holdout3-comu` | 1 / 9 | 3.8M + a timeout |
| `holdout4-comu` | COMU | Budget notes for steps and time, a last-request report that stands | 5 / 9 | 3.8M |

Both agents found the held-out tasks much harder than the core set: COMU passed 4 of 9 straight after
13 of 13, the reference 3 of 9 after 9 of 13. COMU's checks were built from its failures on the
thirteen core tasks, so its 13 says more about those tasks than about coding in general; this is the
number to watch.

COMU passed `js-emitter`, `js-ndjson`, `js-orders` and `js-promisify`; the reference passed `js-orders`,
`py-config` and `py-dates`. COMU's five failures:

- `py-config`: `app/server.py` handed `load_config` its `--set` values without the `--set`s, so every
  option was ignored. The model's tests called `load_config` directly; the server never ran.
- `js-retry`: the default `sleep` was `(ms) => Promise.resolve()`, so no retry waited, and every test
  passed its own `sleep`. A `retry-after` of "1.5" went through `parseInt` as one second. The reference
  failed the same default `sleep`, did not retry a POST with an idempotency key, and its client
  waited 50 ms where the options it was given asked for 100.
- `py-csv`: the model rewrote the parser about forty times in twelve minutes, checking each version
  with `python3 -c` prints and writing none of the tests the request asked for, and reached the
  15-minute limit. Its last version never finished on a blank line, so the hidden tests hung on it.
- `py-dates`: the crash was fixed, but `next_billing_date` gained "if the date is today, take the
  next one", against its own docstring. The model checked it with prints; the project's two tests
  never call it.
- `ts-cache`: the list `listUsers` returned was a copy, and tested as one, but `getUser` still
  returned the cached object itself. The reference failed the same test, and let the admin page's
  sort reorder the cached list.

On `js-emitter`, `js-ndjson` and `js-promisify` the reference read two to five files, and the model
then answered with no text and no tool call. The reference loop ends when the model calls no tool,
so it stopped with nothing changed, about a minute into each. Its `js-retry` and `py-csv` ran 520 and
441 seconds and took 3.3M of its 3.6M tokens.

COMU now names each of its five failures as it happens (decision 0025, and 0024 for the
one-off checks): a program the request names that no command has run since it changed; a default
the request describes, written as a function that ignores its arguments; a file changed five times since
the last test run, checked only with one-off commands; a function the request names, changed, that no test
calls; and `parseInt` where the request wants a whole number. The review's first check now also
says that a requirement naming several things ("an object or an array") must hold for each. The
three that read the code (the stub default, the untested function, `parseInt`) were run over the
final code of the recorded runs before they went in; besides the failures they were written for,
they named only `js-large-file`'s new `invoiceTotal`, which no test calls.

The first held-out run also found a grader too strict: `ts-cache`'s test 6 required the store to be
read exactly once after a change, where a service that refreshes its cache on the change itself
reads it no times. It now allows at most once. COMU's result on that task did not change: it failed
test 5. Python's bytecode caches (`__pycache__`) are now left out of the recorded diffs and file counts.

`holdout2-comu` passed four again, but not the same four. It passed `py-config`, `py-dates` and
`ts-cache`, which it had failed, and failed `js-emitter`, `js-ndjson` and `js-promisify`, which it had
passed; `js-orders` passed both times. The transcripts do not credit the new checks with the three it
gained: each first design was already right before the review, and the only edits after a review were
two to `py-dates`' tests. With one run per task, a flip either way says more about the model's first
design than about COMU. Its five failures:

- `js-emitter`: an `error` event with no listener threw its argument as it was; the request asks for an
  `Error` saying `Unhandled error event` when the argument is not one. The model's tests checked only
  that something was thrown.
- `js-ndjson`: a character of several bytes, fed one byte at a time, came out garbled. The model's
  test fed each character in one chunk, and that test passes on the old code too.
- `js-promisify`: the callback forms returned the promise as well as calling back, where the request
  says they return `undefined`. A caller that passes a callback never handles that promise, so a
  failure also surfaces as an unhandled rejection. All five failed tests come from that one line.
- `js-retry`: a POST without an idempotency key was retried when the transport threw (the rule was kept
  only for error responses), and a `retry-after` of `0` was ignored. The `sleep` default and the
  `"1.5"` header from `holdout1-comu` were right this time.
- `py-csv`: finished in nine minutes, where `holdout1-comu` hit the time limit, but empty input gave
  one empty row instead of none, and a CRLF inside a quoted field became LF.

Two more checks came from these failures and are in every later run: the exact text a request gives
that the code writes but no test checks (`js-emitter`), and, for a request reporting a problem, the
model's new tests run on a copy of the project with its changes to the code taken out, naming those
that pass there too (`js-ndjson`). From this run on the held-out set has shaped COMU, so the
[fresh tasks](#fresh-tasks) take over as the measure.

`holdout3-comu` passed six, the most on this set: `js-ndjson`, `js-orders`, `js-promisify`,
`js-retry`, `py-config` and `py-dates`. Counted by hidden tests, it passed 81 of 86, against
`holdout2-comu`'s 75 and `holdout1-reference`'s 51. The reference, run again straight after, passed
one task (`js-emitter`, which COMU failed) and 58 hidden tests. Its `py-csv` parser hung inside the
hidden tests, so that task counts as 0 of 11. Its three failures were each a sentence half
met:

- `js-emitter` threw on every `"error"` event, where the request says to throw when there is no
  listener;
- `py-csv` lost the `\r` of a CRLF inside a quoted field;
- `ts-cache` returned the cached list itself, so a caller sorting it changed the cache.

`holdout4-comu` passed five, with 76 of 86 hidden tests. It passed `js-emitter` this time, and failed
`py-dates` (a short month still raised "day is out of range") and `py-csv` (5 of 11). Its `ts-cache`
missed the same sentence as `holdout3-comu`'s: lists callers can change still change the cache. One
run against the next moves by a task or two either way. The reference's two runs on this set
scored 51 and 58 hidden tests.

### Fresh results

| Run | Agent | What it measured | Passed | Hidden tests | Tokens |
| --- | --- | --- | --- | --- | --- |
| `fresh1-comu` | COMU | Round 16's checks, the exact-text and old-code checks, on tasks none was built from | 1 / 6 | 41 / 59 | 2.4M |
| `fresh1-reference` | reference | The bar, straight after | 2 / 6 | 47 / 59 | 8.9M |
| `fresh2-comu` | COMU | The empty-answer and `finish_reason` fixes, and decision 0028's tester; no longer unseen | 2 / 6 | 43 / 59 | 10.5M |
| `fresh3-comu` | COMU | The blind set's loop fixes, the review's request list and two-sided hints, the bug-report reading | 2 / 6 | 51 / 59 | 4.8M |

The reference won the first fresh run. Both passed `py-wrap`; the reference also passed `py-plan`, in
under a minute. Leave out `js-semver`, where COMU did nothing at all, and the two passed the same 40
of 50 hidden tests, COMU on 2.4M tokens to the reference's 3.4M. Over all six the reference spent
nearly four times COMU's tokens: 2.7M on `js-queue` and 5.5M, over 815 seconds, on `js-semver`.

COMU's five failures:

- `js-semver`: after reading three files the model reasoned for 16,384 tokens, the output limit, and
  the answer came back empty. COMU asks again after an answer cut off at the limit (decision 0024),
  but the NVIDIA provider never read the API's `finish_reason`, so the cut was never flagged and the
  task ended with nothing changed. The provider now reads it, and an empty answer is asked again
  whatever the flag says.
- `py-logsum`: it printed `skipped: 0` where the request says to leave the line out when nothing was
  skipped, and that one line failed 7 of the 10 hidden tests. Time zones, tie order and `--top`
  were right.
- `js-queue`: a task that throws at once rejected its `add`, but the slot it held was never freed.
  The model's test checked the rejection; the same sentence of the request says "and the queue
  should go on".
- `py-plan`: with `docs` and `lib` both free to go next, it put `lib` first, where the request asks
  for the alphabetically first; the request's one example is too small to show the difference.
- `ts-money`: a zero subtotal printed as `-0.00`, where the request says "zero is never `-0.00`".

Four of the five are a sentence of the request that no test of the model's checked, the shape every
held-out failure had too. Decision 0028 tried answering it with tests written from the request
alone, by a separate request that sees none of the conversation. On this model the reader's tests were
more often wrong than right, so it is off by default; the replays are in the decision.

The reference's four: `js-queue` (3 of 7 hidden tests failed: freed slots, the throwing task, and
`onIdle`), `js-semver` (invalid versions did not throw; a prerelease satisfied a range it should not),
`py-logsum` (a bad `--since` and the old output), and `ts-money`, which stopped after eight calls with
the thousands separators and `-0.00` still wrong.

`fresh2-comu` passed `py-plan` and `py-wrap`, and 43 hidden tests to `fresh1-comu`'s 41. `js-semver`
now finished: 6 of 9 hidden tests where the first run changed nothing. Its cost was 10.5M tokens,
four times the first run's: three tasks ran to the 100-call limit.

- `py-logsum` (1 of 10): an edit to `logsum/__main__.py` replaced its last lines, the
  `if __name__ == "__main__"` block among them, so `python -m logsum` printed nothing. The model
  spent its last sixty calls looking for why. COMU now names a lost entry point as the file is
  written.
- `js-queue` (5 of 7): fifty-three `node -e` scripts probing the queue between rewrites, then the
  call limit. A task that throws at once and `onIdle` after failures were still wrong.
- `js-semver` (6 of 9, 4.1M tokens): invalid versions did not throw, and two range rules were wrong.
- `ts-money` (6 of 8): the half-cent rounding and `-0.00`.

Decision 0028's tester ran in three tasks and named nothing. Four of its five answers reached the
10,000-token limit while still reasoning, so it wrote one file in three tasks. It cost about three
minutes a task. After a second replay, the tester is off by default (decision 0028).

`fresh3-comu` passed 51 of 59 hidden tests, the most on this set: 43 for `fresh2-comu`, 41 for
`fresh1-comu`, and 47 for the reference's one run. It passed `py-plan` and `py-wrap` again.

A container restart stopped the run after its third task. The last three ran again on the same
build, under `fresh3-comu-rest`, and the two are counted together here.

- `py-logsum` passed 9 of 10, up from 1 and 3. Only a bad `--since` value did not exit with status 2.
- `js-semver` passed 7 of 9.
- `js-queue` (4 of 7) took 11 calls. The model believed `Promise.resolve(task())` catches a task that
  throws at once, and its tests never tried one.
- `ts-money` (6 of 8) still got the half-cent rounding and `-0.00` wrong.

### Blind results

| Run | Agent | What it measured | Passed | Hidden tests | Tokens |
| --- | --- | --- | --- | --- | --- |
| `blind1-comu` | COMU | COMU as fresh2 left it (the entry-point check added), on six tasks nothing was tuned on | 0 / 6 | 46 / 64 | 6.6M |
| `blind1-reference` | reference | The bar, straight after | 1 / 6 | 40 / 64 | 14.5M |
| `blind2-comu` | COMU | The loop fixes and the review's sentence list, built from `blind1-comu` | 0 / 6 | 50 / 64 | 3.9M |
| `blind3-comu` | COMU | Review list items kept whole, two-sided hints, the retry budget | 0 / 6 | 46 / 64 | 4.9M |
| `blind2-reference` | reference | The bar, a second time | 0 / 6 | 25 / 64 | 7.8M |
| `blind4-comu` | COMU | The bug-report reading in the working instructions, the timeout message | 0 / 6 | 43 / 64 | 6.2M |
| `blind5-comu` | COMU | Budget notes for steps and time, `--max-time` from the harness | 0 / 6 | 52 / 64 | 4.2M |

The reference passed one task, `js-template`, and 40 hidden tests on 14.5M tokens. COMU passed none,
and 46 hidden tests on 6.6M. The reference's `js-merge` ended at its third step on an empty answer:
no words and no call, after reading four files. It has nothing that asks again, so it scored 0 of 12.
Four of its other five tasks ran to the 100-call limit.

`blind1-comu` passed no task, though every task passed most of its hidden tests: 46 of 64 overall,
and four tasks lost only one to four. Its failures had two shapes:

- **The loop ended the work badly (four tasks).**
  - `py-args` and `py-cron` ended on an answer that only announced the next step ("Now let me add
    comprehensive tests to…:"). COMU took it as the final report. In `py-args` four empty answers
    came first, each spending about 1,000 output tokens with almost nothing to show: most likely a
    tool call the provider could not parse.
  - `js-template` was done and its tests passed, but the model called a tool named `final` eleven
    times, writing and deleting a FINAL_REPORT.md between calls, until the 100-call limit.
  - `ts-router` (9 of 10) added a newline to two files with `echo "" >> …`. COMU's completion gate
    then failed the task as changed from outside; 10 runs across the benchmark's history had ended
    that way, 8 of them on work that passed every hidden test.
- **A sentence of the request that no test checked.** For example:
  - `js-merge`: arrays shared with the layers;
  - `py-cron`: month names in any case, and an error for an expression that never runs;
  - `py-todo`: `list` creating the file, `-1` as a bad id, and a failed `add` creating the file;
  - `ts-router`: `HEAD` falling back to `GET`.

Each loop failure now has a fix:

- an answer that only announces a step is asked for the step;
- an empty answer that spent far more tokens than it shows is told a call was likely lost, and to
  write in parts;
- `final` and other finish-like names end the task;
- files a command changed join the change set.

For the second shape, the review now lists the request a sentence at a time and asks for the test
behind each. These fixes came from reading `blind1-comu`, so later blind runs measure them on tasks
they were built from.

`blind2-comu` passed no task either, but 50 hidden tests to `blind1-comu`'s 46 and the reference's
40, on 3.9M tokens. No task ended on an announced step, a `final` call or a gate failure.

- `js-merge` (11 of 12, up from 8): only the arrays shared with the layers were still wrong.
- `js-template` finished in 51 calls instead of looping to 94. It passed 6 of 8 hidden tests (7 in
  `blind1`).
- `py-args`: a provider stream was cut off ("terminated") after a long answer. The 60-second retry
  budget had counted the time the answer was streaming, so the request was never tried again and the
  task failed. The budget now counts waiting only.
- `py-todo` (9 of 11) listed "`list` rewrites the file, and creates it when there is none", a
  sentence of the bug report, as a requirement it had met. The review's list now keeps a list item
  whole and says a reported problem is to be checked gone, not built.
- `ts-router` (9 of 10) ran out of time. 820 of its 900 seconds were spent waiting for the model,
  155 of them on one answer that reasoned to the 16,384-token cap.

`blind3-comu` scored 46, four under `blind2-comu`. Three tasks ran out of time, with no fault in the
loop to show for it:

- Output came at 81 to 92 tokens a second, and the model reasoned at length on every call. In
  `ts-router` 868 of the 900 seconds were spent receiving 74,000 output tokens over 32 calls; one of
  those answers reasoned to the 16,384-token limit.
- `py-cron` also lost six minutes to three one-off checks of its own code that ran to the 120-second
  command limit. Each was answered "run it again with a larger timeout"; the message now says such a
  check is most likely stuck.
- `py-todo` (9 of 11) again wrote `list` to create the missing file, commented "Create the file when
  it doesn't exist", from the report's "`list` … creates it when there is none". The review's note
  comes too late for that reading, so the working instructions now say it before any code is
  written.

Across the three blind runs, COMU's hidden-test count stayed between 46 and 50 of 64. The
reference's two runs scored 40 and 25: in its second, `js-merge`, `py-args` and `ts-router` each
stopped within five calls on an empty answer. The reference has nothing that asks again, so each
scored nothing or close to it. Neither agent has passed more than one blind task in a run. One run
per build cannot separate a change worth one or two tasks from the noise.

`blind4-comu` scored 43.

- `py-todo` (10 of 11) no longer writes the file from `list`. The working instructions' line on bug
  reports did what the review's note had not. Only `-1` taken as a missing task, not a bad id, failed.
- `js-merge` (11 of 12) copied its arrays this time; dangerous keys deeper down were still merged.
- `py-args` and `py-cron` ran out of time on reasoning: 787 and 886 seconds of model output at 85
  tokens a second. `py-cron`'s module was mid-edit when the time ran out, so all 11 of its hidden
  tests failed with errors.
- `js-template` (7 of 8) reached the 100-call limit, deleting files it had already deleted and running
  the tests again. Ten requests before the limit, COMU now tells the model to finish, and the last
  request goes without tools so the model writes its report.

The near misses are now one test each in three tasks. Time is what the two Python tasks lost.

`blind5-comu` scored 52, the most of any blind run, and no task ran into the harness's time limit.
Given `--max-time 840`, `py-cron` was told to finish with about two minutes left and kept its module
working: 9 of 11 hidden tests, where `blind4` scored none. But the project's tests failed after its
last-request report, the failure was handed back as a repair round, and the tools came back. It
called them until its own time limit, and the task ended with no report. A report given on the last
request now stands: failing checks no longer reopen the loop.

Five of the six tasks missed one or two hidden tests each:

| Task | Hidden tests | What was missed |
| --- | --- | --- |
| `js-merge` | 11 of 12 | dangerous keys deeper than the top level |
| `js-template` | 7 of 8 | the backslash escape |
| `py-todo` | 10 of 11 | `-1` as a bad id |
| `py-cron` | 9 of 11 | month names in any case, Sunday as 7 |
| `ts-router` | 8 of 10 | `HEAD`, and the 400 for a bad escape |

`py-args` missed five.

### Sealed results

| Run | Agent | What it measured | Passed | Tokens |
| --- | --- | --- | --- | --- |
| `sealed1-comu` | COMU | COMU after `blind5`, on six tasks nothing was built from | 1 / 6, 37 of 55 hidden tests | 7.4M |
| `sealed1-reference` | reference | The bar, straight after | 0 / 6, 29 of 55 hidden tests | 9.0M |
| `sealed2-comu` | COMU | Answers capped at 8,192 output tokens (since reverted) | 1 / 6, 31 of 55 hidden tests | 5.4M |
| `sealed3-comu` | COMU | Back at 16,384; a task with no usable answer fails as such | 0 / 6, 33 of 55 hidden tests | 5.4M |
| `sealed2-reference` | reference | The bar a second time | 0 / 6, 30 of 55 hidden tests | 6.6M |

`sealed1-comu` passed `js-limiter`. The others:

- `py-duration`, 10 of 12 hidden tests: the error message for `h` and `-`, and one round trip.
- `js-glob`, 4 of 8: dotfiles, backslash escapes, and `filterFiles` broken.
- `py-ini`: ran to the 100-call limit, 3.8M tokens.
- `py-ledger`: bad amounts were accepted.
- `ts-diffstat`, 3 of 10: binaries, no-newline markers and CRLF missed. It spent 600 of its 743 model
  seconds on four answers of 13,000 to 16,400 tokens of reasoning, each followed by a command of a
  line or two.

The reference passed none, and 29 hidden tests to COMU's 37, counting each hidden test once,
whatever its subtests.

- `py-ini` and `ts-diffstat` stopped within five calls on an empty answer, which it never asks again.
  Its `ts-diffstat` left no module the hidden tests could load.
- `js-glob` and `js-limiter` ran to its 100-call limit.
- Its `js-limiter` passed 5 of 8 hidden tests, where COMU passed the task.

After `sealed1`, this model's answers are capped at 8,192 output tokens, as the reference's are. Of
the 32 answers that went past 8,192 in seven earlier runs, 13 had reasoned to the old limit of
16,384 with nothing to show. `sealed2-comu` was the first run with the cap.

It scored 31 hidden tests to `sealed1-comu`'s 37, so the cap went back to 16,384:

- `js-glob` needed more than 8,192 tokens of reasoning for its first real step. Four answers in a
  row reasoned to the cap, and the task ended as completed, with an empty report and nothing
  changed. A task that gets no usable answer, with nothing changed, now fails with that reason.
- `ts-diffstat` left no module the hidden tests could load.
- `py-ini` passed this time.

On the sealed set, COMU at 16,384 tokens scored 37 and 33 hidden tests; the reference scored 29 and
30. Neither passed more than one task in a run.

The tasks both found hard:

- `js-glob`: dotfiles, escapes, and `filterFiles` broken by a rewrite.
- `py-ledger`: amount validation and all-or-nothing transfers.
- `ts-diffstat`: the many small rules of the diff format.

In its second run, the reference again stopped `py-ini` and `py-ledger` within seven calls.

