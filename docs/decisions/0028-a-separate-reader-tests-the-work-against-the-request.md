# 0028. A separate reader tests the work against the request

Status: accepted, off by default (a host may turn it on)
Area: agent core

## Problem

On the held-out and fresh benchmark tasks (written after COMU's checks were tuned), almost every
failure was the same shape. One sentence of the request was not met, and no test of the model's
checked it:

- an `"error"` event with a non-Error and no listener should throw;
- a task that throws at once should free its slot ("and the queue should go on");
- zero is never `-0.00`;
- nothing skipped means no `skipped:` line.

The model's own tests passed because they encode the model's own reading of the request. The review
before handover (0025) asks the model to check each sentence, but the same model reading the same
conversation mostly agrees with itself.

## Options

1. **A stronger review instruction.** Already tried in 0025's wording; the misses above all came
   after it.
2. **Checks written for each kind of task** (the old-code comparison, the exact-text check). They
   need no model judgment, but each one covers one shape of request.
3. **A separate reader.** Ask the model once more, in a request with no tools and none of the
   conversation, to write tests from the request alone, then run them on the code. It is the
   benchmark's own method: hidden tests written from the request by someone who did not write the code.

## Decision

Option 3, as one step of the review (`acceptance.ts`, `Orchestrator.acceptanceFindings`). It runs
only when all of these hold:

- the last test command ran on the code as it is now;
- the change set has both a test file and a code file;
- COMU may run the command without asking.

- **What the reader sees.** The request, and an outline of the changed code: its definitions, not
  its bodies. It also sees one of the model's test files to imitate (framework, imports, how the
  code is called). With the full code, the reader tested what the code does instead of what the
  request asks.
- **What it is told.** Take every expected value from the request. Where the request reports a bug,
  test that it no longer happens. Keep its reasoning short. Answer at most 10,000 tokens. It gets one
  retry when its answer holds no file. A file glued to the fence's first line, or sent with no fence,
  is still read.
- **Where it runs.** The file goes beside the imitated test file
  (`queue.comu-acceptance.test.js`, `test_comu_acceptance.py`). It runs in a scratch copy with the
  last test command, the imitated file swapped for the new one. Name filters and trailing
  `| tail`/`| head` pipes are dropped, and unittest gets `-v` so failures have names.
- **When it stays silent.** It says nothing when:
  - every test passes, or none does;
  - the failures are the file's own (a syntax error, a missing import, a name it made up);
  - more than two tests fail. That many is more often a misread interface than that many missed
    sentences.
- **What the review gets.** Each failing test, up to four, with its source and the line it stopped
  on. The review is told these tests can be wrong themselves: for each one it must find the sentence
  of the request the test checks, and leave the code alone when there is none.

`OrchestratorContext.acceptanceTests = true` turns it on. It is off by default: see the live run and
the second replay below.

## Evidence

Before building it into the loop, the step was replayed offline on 28 recorded runs:
`fresh1-comu`, `holdout2-comu` and `round15-comu`. Each workspace was rebuilt from its diff, then
the step ran exactly as it does in the loop.

- **Coverage.** 18 runs qualified. 8 runs never qualified: the model changed no test file, or ran no
  test command. One diff no longer applied, and one model request failed on the network.
- **The answer.** It produced a file in all 18, four of them on the retry. It cost about 11,400
  tokens and 81 seconds on average, and at most 22,300 tokens and 176 seconds. A COMU task spends
  0.1M to 1.3M tokens.
- **Runs that failed the hidden tests (9).**
  - `js-emitter`: one clean catch, the exact hidden failure.
  - `js-ndjson`: a test in the right place (multibyte text split between chunks) that was itself
    malformed.
  - `js-retry`: one arguable reading (lower-casing response headers).
  - `ts-money`: one false alarm (how a three-decimal rate prints, which the request does not say).
  - `js-promisify`: the reader's file did not compile, so the step stayed silent.
  - Four misses: `js-queue`, `py-logsum`, `py-plan` and `py-csv` passed the reader's tests.
- **Runs that passed every hidden test (9).** One false alarm: `js-lru`, 8 of 29 failing, from a
  reader that set the clock the wrong way and expected an eviction at the limit, not past it. The
  more-than-two rule now silences it. The other eight stayed quiet.

That is one sure catch and one near one in nine failures, against two false alarms of one test
each. The fresh tasks shaped two parts of the step: the bug-report wording (from `js-queue`) and the
retry (from `ts-money`). So `fresh2-comu`, the first live run with it, is not a clean measure.

**The first live run (`fresh2-comu`).**

- The step ran in three of the six tasks and named nothing.
- Four of its five answers reached the 10,000-token limit while still reasoning. In the replay, most
  first answers had not.
- It wrote one file in three tasks, and cost about three minutes a task.

**A second replay, with thinking off** (`ModelRequest.thinking = false`, 34 recorded runs, the fresh2
ones included).

- Every answer came back on the first try: about 3,000 tokens and 11 seconds on average. That fixes
  the cost.
- It named seven runs, and only one finding was right: `js-emitter` again.
- The other six were the reader's own mistakes, including:
  - a test that passed an error callback and then expected a throw;
  - a tax figure that its own comment worked out differently;
  - an unclosed quote it put on the wrong line;
  - a library call it expected to exit the process.
- Three of the six were on runs that had passed every hidden test.

So with thinking on, the reader rarely finishes in time. With it off, it answers quickly but gets
most expected values wrong. With this model, neither is worth a review that may talk it out of
correct code. The step stays in the code for a host to turn on, for example with a stronger model;
COMU's own hosts leave it off.

## Consequences

- The review can name a missed sentence that none of the model's tests checked. That is the only
  check COMU has for this shape of failure that does not need one written for it.
- A false alarm costs a turn, and can lead a small model to "fix" correct code. The review's
  instruction to find the sentence first is the only guard against that. That risk, measured above,
  is why it is off by default.
- It does nothing when the model changes no test file (5 of the 28 replayed runs) or runs no tests
  (2). Imitating one of the project's existing test files would widen it.
- When on, one or two more model requests per task, on the subagent channel, counted in the task's
  tokens.
