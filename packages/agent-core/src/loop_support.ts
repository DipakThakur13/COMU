import type { FailureDiagnosis, PlanStep, PlanStepStatus, TaskPlan, VerificationResult } from "@comu/protocol";
import type { ToolDefinition } from "@comu/model-core";

/**
 * The pieces of the agent loop that are decisions rather than plumbing: which tools the model is
 * offered, the plan it keeps, how a failed check is handed back to it, and how a repeated call is
 * noticed. See docs/decisions/0024-the-agent-loop-is-the-models.md.
 */

/**
 * The tools offered on every task: read, search, change files, run commands. Seven, each distinct,
 * against the twenty-three COMU used to send; the agents that code well offer about this many.
 */
export const CORE_TOOLS = ["read_file", "list_directory", "find_files", "search_text", "edit_file", "write_file", "execute_command"] as const;

/** The governed git tools, offered when the request is about git. Reading git state is the shell's job. */
const GIT_TOOLS = ["git_create_branch", "git_stage_files", "git_commit", "git_push"];
const GIT_WORDS = /\b(git|commit|commits|push|branch|stage|staged|pull request|PR)\b/i;
/** Workers, offered when the request asks for parallel or delegated work. */
const WORKER_WORDS = /\b(parallel|in parallel|workers?|subagents?|delegate|concurrently)\b/i;

/**
 * The names of the tools offered for this request. A host may name its own set instead
 * (`offeredTools`); MCP servers' tools are always offered, since a person connected them on purpose.
 */
export function offeredToolNames(prompt: string, override?: readonly string[]): Set<string> {
  if (override && override.length > 0) return new Set(override);
  const names = new Set<string>(CORE_TOOLS);
  if (GIT_WORDS.test(prompt)) for (const n of GIT_TOOLS) names.add(n);
  if (WORKER_WORDS.test(prompt)) names.add("delegate_subtask");
  return names;
}

export const UPDATE_PLAN_TOOL: ToolDefinition = {
  name: "update_plan",
  description:
    "Keep a short to-do list for a task with several steps, and update it as you go: mark one step in_progress at a time and mark steps completed as you finish them. Call it in the same answer as the tool call that starts the next step, not in an answer of its own. The user sees it. Skip it for a task you can do in one or two steps.",
  inputSchema: {
    type: "object",
    properties: {
      steps: {
        type: "array",
        items: {
          type: "object",
          properties: {
            step: { type: "string", description: "What the step does, in a few words" },
            status: { type: "string", enum: ["pending", "in_progress", "completed"] }
          },
          required: ["step", "status"]
        }
      }
    },
    required: ["steps"]
  }
};

const STATUS: Record<string, PlanStepStatus> = {
  pending: "PENDING",
  in_progress: "RUNNING",
  completed: "COMPLETED"
};

/** The model's plan from an update_plan call, or why the call is not one. */
export function planFromModel(taskId: string, goal: string, args: unknown, previous?: TaskPlan): TaskPlan | string {
  const raw = (args as { steps?: unknown } | undefined)?.steps;
  if (!Array.isArray(raw) || raw.length === 0) return "update_plan needs steps: a list of { step, status }.";
  const steps: PlanStep[] = [];
  for (const [i, item] of raw.slice(0, 30).entries()) {
    const title = String((item as any)?.step ?? (item as any)?.title ?? "").trim();
    if (!title) return `step ${i + 1} has no text.`;
    const status = STATUS[String((item as any)?.status ?? "pending").toLowerCase()] ?? "PENDING";
    steps.push({ id: `todo-${i + 1}`, type: "IMPLEMENT", title: title.slice(0, 200), description: "", dependencies: [], status, attempts: 0 });
  }
  const now = new Date().toISOString();
  const allDone = steps.every(s => s.status === "COMPLETED");
  return {
    planId: previous?.planId ?? `plan-${taskId}`,
    taskId,
    version: (previous?.version ?? 0) + 1,
    goal: goal.slice(0, 500),
    steps,
    status: allDone ? "COMPLETED" : "EXECUTING",
    createdAt: previous?.createdAt ?? now,
    updatedAt: now
  };
}

/** Longest stretch of a failed check's output handed back to the model. */
const MAX_CHECK_OUTPUT = 6000;

/** What the model is told when the project's checks fail after it said it was done. */
export function checksFailedMessage(
  result: VerificationResult,
  diagnosis: FailureDiagnosis | undefined,
  round: number,
  rounds: number,
  changedNothing = false
): string {
  const failed = result.checks.filter(c => c.status === "FAILED");
  const count = failed.length === 1 ? "one failed" : `${failed.length} failed`;
  const lines = [
    changedNothing
      ? `You have not changed any files, and COMU ran the project's checks: ${count}. The task is not done yet:`
      : `COMU ran the project's checks on your change and ${count}:`
  ];
  for (const check of failed) {
    lines.push("", `${check.name}${check.command ? ` (\`${check.command}\`)` : ""}${typeof check.exitCode === "number" ? `, exit code ${check.exitCode}` : ""}:`);
    const output = String(check.details ?? check.evidence?.stderr ?? check.evidence?.stdout ?? "").trim();
    if (output) lines.push(output.length > MAX_CHECK_OUTPUT ? `…${output.slice(-MAX_CHECK_OUTPUT)}` : output);
  }
  if (diagnosis?.affectedFiles?.length) lines.push("", `Files involved: ${diagnosis.affectedFiles.slice(0, 10).join(", ")}`);
  lines.push(
    "",
    `Find the cause and fix it, run the failing check yourself to confirm, then finish. (Round ${round} of ${rounds}.) If the failure is not caused by your change and cannot be fixed within this task, say so plainly in your final message.`
  );
  return lines.join("\n");
}

const MAX_REVIEW_DIFF = 16_000;
const MAX_REVIEW_REQUEST = 4_000;

/**
 * The pieces of a request with two sides to check: a condition ("throw when there is no listener":
 * the blind and held-out runs met the throw and broke the case with a listener) and a "must not"
 * ("`list` must never write anything", "the result shares no array": met by code that was never
 * tried on the case that would break it). Indexes into the list.
 */
export function sidedRequirements(requirements: readonly string[]): { conditions: number[]; negations: number[] } {
  const conditions: number[] = [];
  const negations: number[] = [];
  requirements.forEach((r, i) => {
    const text = r.replace(/`[^`]*`/g, " ");
    if (/\b(when|whenever|unless|only|if|except|until|as long as)\b/i.test(text)) conditions.push(i);
    if (/\b(never|not|no|nothing|none|without|neither|nor)\b|n't\b/i.test(text)) negations.push(i);
  });
  return { conditions, negations };
}

/** "R2", "R2 and R5", "R2, R5 and R7". */
function listRs(indexes: readonly number[]): string {
  const names = indexes.map(i => `R${i + 1}`);
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The most requirements the review lists, and the most of one it shows. */
const MAX_REQUIREMENTS = 30;
const MAX_REQUIREMENT_CHARS = 600;

/** Abbreviations whose full stop does not end a sentence. */
const ABBREVIATIONS = /\b(e\.g|i\.e|etc|vs|cf|approx|incl|no)\.(?=\s)/gi;

/**
 * The request a piece at a time: each list item whole, and each paragraph's sentences, in order. A
 * fenced code block becomes a mark on the sentence before it (the review shows the request whole). A sentence ends at
 * `.`, `!` or `?` followed by a space and a capital letter, a backtick, a quote or a bracket.
 */
export function requestRequirements(request: string): string[] {
  const withoutCode = request.replace(/\s*```[\s\S]*?```/g, " [the example shown in the request]\n\n");
  // Units in order: each list item (with its continuation lines) and each paragraph.
  const units: Array<{ text: string; item: boolean }> = [];
  let current: string[] = [];
  let item = false;
  const flush = () => {
    if (current.length > 0) units.push({ text: current.join(" "), item });
    current = [];
    item = false;
  };
  for (const raw of withoutCode.split("\n")) {
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    const bullet = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (bullet) {
      flush();
      item = true;
      current.push(bullet[1]!);
    } else {
      current.push(line);
    }
  }
  flush();
  const clip = (text: string) => (text.length > MAX_REQUIREMENT_CHARS ? `${text.slice(0, MAX_REQUIREMENT_CHARS)}…` : text);
  const out: string[] = [];
  for (const unit of units) {
    // A list item stays whole: its sentences read together ("`list` rewrites the file … `list` must
    // never write anything" is a bug and its fix; apart, the first reads as something to build).
    if (unit.item) {
      if (unit.text.split(/\s+/).length >= 3) out.push(clip(unit.text));
      continue;
    }
    const guarded = unit.text.replace(ABBREVIATIONS, "$1\u0000");
    for (const piece of guarded.split(/(?<=[.!?])\s+(?=[A-Z`"'(\[])/)) {
      const sentence = piece.replace(/\u0000/g, ".").trim();
      if (sentence.split(/\s+/).length < 3) continue;
      out.push(clip(sentence));
    }
  }
  return out.slice(0, MAX_REQUIREMENTS);
}

/**
 * The review the model is asked for once, when it first says it is done (decision 0025).
 *
 * The request and the whole diff side by side, and the three things a small model most often gets
 * wrong at the end: a requirement met loosely (a format, an order, an edge case), behaviour it was
 * not asked to change changed anyway, and leftovers. The diff is what makes it a review rather than
 * a reminder: the model sees its change as one piece, as a reviewer would, instead of as the last
 * edit it remembers.
 */
export function reviewMessage(
  request: string,
  diffs: ReadonlyArray<{ path: string; diff: string }>,
  findings: readonly string[] = []
): string {
  const ask = request.length > MAX_REVIEW_REQUEST ? `${request.slice(0, MAX_REVIEW_REQUEST)}…` : request;
  let shown = "";
  const cut: string[] = [];
  for (const { path, diff } of diffs) {
    if (shown.length + diff.length > MAX_REVIEW_DIFF) {
      cut.push(path);
      continue;
    }
    shown += `${diff.trimEnd()}\n`;
  }
  const lines = [
    "Before this is handed over, review your change as a strict reviewer would. The request was:",
    "",
    "<request>",
    ask.trim(),
    "</request>",
    "",
    "Your change, as a diff of every file you changed:",
    "",
    "```diff",
    shown.trimEnd() || "(no textual changes)",
    "```"
  ];
  if (cut.length > 0) lines.push("", `Not shown, to keep this short; read them yourself: ${cut.join(", ")}.`);
  if (findings.length > 0) {
    lines.push("", "COMU checked the change against the request and found:", ...findings.map(f => `- ${f}`), "Fix these first.");
  }
  const requirements = requestRequirements(request);
  if (requirements.length >= 2) {
    const sides = sidedRequirements(requirements);
    lines.push(
      "",
      "The request, a piece at a time:",
      ...requirements.map((r, i) => `R${i + 1}. ${r}`),
      ...(sides.conditions.length > 0
        ? [`${listRs(sides.conditions)} ${sides.conditions.length === 1 ? "holds" : "hold"} only under a condition (when, unless, only, if): test both sides, the case where the condition holds and the case where it does not.`]
        : []),
      ...(sides.negations.length > 0
        ? [`${listRs(sides.negations)} ${sides.negations.length === 1 ? "says" : "say"} something must not happen (never, not, no): test the case that would make it happen, and check that it does not.`]
        : []),
      "",
      "For each piece that asks for something, find the test that checks it: one whose expected value comes from the request's words, and that would fail if the code did not do it. Where a piece asks for several things, each needs its check. Where the request reports a problem (\"X happens\", \"it crashes when Y\", \"`list` rewrites the file\"), that describes what goes wrong now, not something to build: check that it no longer happens, and that what the request says should happen instead does. Where no test checks a piece, write one now, with the request's own expected value, and run it. A piece that only describes the situation needs none. In your final report, list each R number with the test that checks it, or \"describes only\"."
    );
  }
  lines.push(
    "",
    "Check, one at a time:",
    "1. Every requirement in the request, including each example, output format, ordering and edge case it names. Is each met exactly, not approximately? A requirement that names several things (\"an object or an array\", \"GET /users/:id and GET /users\") must hold for each of them: check each one separately. For each one, name the code that makes it hold, in your diff or in code you left as it was (follow the calls you rely on into the functions they reach): if you cannot point to it, it is not met. Pointing is not proof: for each one you can run, run something that would fail if it did not hold (for a limit on how many run at once, count how many are in flight; for an order, use inputs whose order differs) and read what it prints. Are the names, file paths, function signatures, argument shapes and exports exactly as the request gives them (\"exports a class X\" is a named export X; an argument written `{ maxLength }` is an options object), since other code will use them as written? Call your code the way the request describes it, and check it works called that way. For each test you added, check its expected value against the request's own words, not against what the code returns: a test that agrees with a bug hides it.",
    "2. Everything the request did not ask to change: is it still exactly as before (output text, messages, order, return values, errors)? For each removed or changed line in the diff, ask whether it had to change.",
    "3. Leftovers: debugging output, scratch files and folders your commands created (git status lists them), commented-out code, the old form still used somewhere after a rename or a changed signature.",
    "4. Anything a command showed you that you did not expect (a file that was gone, a count of 0, output in another order): find out why before you call the work done; it is often the bug.",
    ...extraChecks(request).map((check, i) => `${5 + i}. ${check}`),
    "Run what you can to confirm it (the tests, the program on the request's own examples). If you find a problem, fix it now and check again. When everything holds, reply with your final report (what you changed, where, how you checked it) and no tool calls."
  );
  return lines.join("\n");
}

/** Checks the review adds for some kinds of request, numbered after the four every review has. */
function extraChecks(request: string): string[] {
  const checks: string[] = [];
  if (asksForSameResults(request)) {
    checks.push(
      "The request asks for the same results as before. Tests that pass are not enough, and neither are a few inputs you pick: compare the old code with the new on generated ones. Take the original from git (`git show HEAD:<path>`) into a scratch folder outside the workspace ($TMPDIR, or /tmp) and import both. Then loop over at least 1,000 random inputs from a seeded generator: sizes from 0 to 50, values drawn from a small pool so that they repeat, in every order (a, b, a and a, b, b, a), with values that compare equal across types mixed in (1, 1.0, True, \"1\"). Compare the two results for each input, order included, print the first input where they differ, and fix the new code until there is none. For a command-line program, run the original copy and the new code with the same arguments and files, leaving out any option the request adds, and compare their output line for line. Then delete the scratch copy."
    );
  }
  const bans = forbiddenEffects(request);
  if (bans.length > 0) {
    checks.push(
      `The request says what must not happen: ${bans.map(b => `"${b}"`).join(", ")}. What the program prints does not show this; the files do. In a scratch folder outside the workspace, set up input it would act on, list it (ls -lR, or each file with its size), run the program that way, list it again and compare. If anything changed that should not have, find the line that makes the change (it may be in a function your change calls, not in the code you changed) and stop it there; then run the check again.`
    );
  }
  if (asksForSpeed(request)) {
    checks.push(
      "The request asks for speed. Time it rather than reason about it: build input at the size the request names (100,000 items if it names none), with many repeated values, time the new code on it, then on twice that size. Linear code takes about twice as long; four times as long means something in it is still quadratic. Look inside every loop for a lookup that scans a list (`x in a_list`, `.index(`, `.includes(`, `indexOf`, a slice, an inner loop over what you are building) and keep a set or dict beside the list for it."
    );
  }
  return checks;
}

/**
 * Calls since the last change to a file, after which the model is told it is going round in
 * circles, and after which its tools are withdrawn so that it has to write its report.
 *
 * A small model sometimes finishes the work and then cannot stop: it runs the tests, looks at the
 * diff, runs the tests again, thirty-eight times, until the task's time runs out (js-async on the
 * benchmark). The calls vary a little each time (`| tail -5`, `| grep ok`), so the repeat note,
 * which needs identical calls, never fires. Counting only starts once something has changed:
 * finding one's way around a repository first is the work, not a loop.
 */
export const STALL_NOTE_AT = 12;
export const STALL_WITHDRAW_AT = 24;

export function stallNote(calls: number): string {
  return `You have made ${calls} tool calls since your last change to any file. If the work is done and checked, stop calling tools now and write your final report. If something is still wrong, change it now rather than inspecting it again.`;
}

export const STALL_WITHDRAWN_NOTE =
  "You have been inspecting without changing anything for too long, so tools are no longer available for this task. Write your final report now: what you changed, in which files, how you checked it, and anything that is still unresolved.";

/** A call's identity for noticing repeats: the tool and its arguments. */
export function callKey(name: string, args: unknown): string {
  try {
    return `${name}:${JSON.stringify(args)}`;
  } catch {
    return `${name}:?`;
  }
}

/** How many times in a row the same call has been made, counting the latest. */
export function repeatCount(recent: readonly string[]): number {
  if (recent.length === 0) return 0;
  const last = recent[recent.length - 1];
  let n = 0;
  for (let i = recent.length - 1; i >= 0 && recent[i] === last; i--) n++;
  return n;
}

export const REPEAT_NOTE =
  "Note: this is the third time in a row you made exactly this call. Repeating it will not change the result: read the error or output above, and try a different approach.";

/**
 * Tool names models trained on other harnesses use to say they are done. None is a COMU tool. A
 * pattern, not a list: in the blind js-template the model, its work done and its tests passing,
 * called `final` eleven times, each answered "UNKNOWN_TOOL", and wrote and deleted a FINAL_REPORT.md
 * between them until the call limit.
 */
const FINISH_NAME = /^(?:final|finali[sz]e|finish|done|complete|completed|submit|end|end_task|stop|attempt_completion|(?:final|finish|complete|submit|end|task)_(?:report|answer|response|task|complete|completed|done|result))$/;

/**
 * When every call in a response is one of those (and not a tool this registry has), the model is
 * done: the text it put in the call, if any, is its final message. Otherwise undefined.
 */
export function finishCall(calls: Array<{ name: string; arguments?: any }> | undefined, isTool: (name: string) => boolean): string | undefined {
  if (!calls || calls.length === 0) return undefined;
  if (!calls.every(c => FINISH_NAME.test(String(c.name).toLowerCase()) && !isTool(c.name))) return undefined;
  const args = calls[0].arguments ?? {};
  const said = [args.result, args.message, args.summary, args.answer, args.text, args.final_answer].find(v => typeof v === "string" && v.trim());
  return typeof said === "string" ? said : " ";
}

/** Whether two plans list the same steps with the same statuses. */
export function samePlan(a: TaskPlan, b: TaskPlan): boolean {
  return a.steps.length === b.steps.length && a.steps.every((s, i) => s.title === b.steps[i].title && s.status === b.steps[i].status);
}

/**
 * What update_plan answers once every step is done. "Continue with the work" sent a model that had
 * finished back for more: in rounds 10 and 11 it called update_plan again with the same finished
 * plan 35 times, each one more request to a provider that limits them, before it wrote its report.
 */
export const PLAN_DONE_NOTE = "Every step in the plan is done. If the work is finished, reply now with your final report and no tool call; if something is left, do it with the other tools.";

/**
 * Said with the finished plan the second time an answer is nothing but it: the next request goes
 * without tools, so the model writes its report. In round 13, py-unicode wrote its report with a
 * plan update beside it at 114 seconds, took "The plan is unchanged" for the tool failing, and
 * tried to get the plan through for another ten minutes.
 */
export const PLAN_REPORT_NOTE = "Every step in the plan is done, and this is the second answer that only says so. Tools are not available for your next answer: reply with your final report. If something is left after all, say what in the report.";

/**
 * Whether a plan has steps and every one is done. The plan a response leaves is the last one its
 * update_plan calls give that can be read, or the current one when none can (`plans` holds the
 * calls' results: a plan, or the reason it could not be read).
 */
export function planFinished(plans: Array<TaskPlan | string>, current: TaskPlan | undefined): TaskPlan | undefined {
  const after = [...plans].reverse().find((p): p is TaskPlan => typeof p !== "string") ?? current;
  return after && after.steps.length > 0 && after.steps.every(s => s.status === "COMPLETED") ? after : undefined;
}

/**
 * Said when an answer was cut off at the output limit before it made a call. Taken as the model
 * stopping, it ran the checks and spent a repair round on work not yet made: in round 12, js-lru
 * reasoned for two minutes and 52,000 characters about whether its test or its code was wrong,
 * reached the limit, and lost all of it. Given at most MAX_TRUNCATED_IN_A_ROW times in a row.
 */
export const TRUNCATED_NOTE =
  "Your last answer was cut off at the output limit while you were still thinking, before you called a tool: nothing was done, and that reasoning is gone. Do not work it all out again from the start. Take the step you had settled on now, with a tool call, and keep your reasoning short; if you are torn between two readings, check one with a quick command instead of reasoning through both.";
export const MAX_TRUNCATED_IN_A_ROW = 3;

/**
 * An answer with no words and no tool call that the provider did not mark as cut off. Fresh run 1's
 * js-semver: after reading three files the model reasoned for 16,384 tokens, the response came back
 * empty without the "length" finish reason, and the task ended with nothing changed. Nobody means
 * "done" by saying nothing; it is asked again, as a cut-off answer is.
 */
export const EMPTY_ANSWER_NOTE =
  "Your last answer was empty: no words and no tool call, so nothing was done. If you were still working it out, take the step you had settled on now, with a tool call, and keep your reasoning short. If the work is done, write your final report.";

/**
 * An empty answer that spent far more output tokens than it shows: the model wrote something that
 * reached neither as words nor as a tool call the provider could read, most often one call too long
 * or malformed to parse. In the blind py-args the model said four times that it would add its tests,
 * each answer spending about 1,000 output tokens with 100 to 800 characters of reasoning to show
 * for it and no call; the task then ended without the tests. Seven runs of fresh1, fresh2 and blind1
 * had answers like these.
 */
export function lostCallSuspected(response: { text?: string; thinking?: string; toolCalls?: unknown[]; usage?: { completionTokens?: number } }): boolean {
  if (response.toolCalls?.length || response.text?.trim()) return false;
  const spent = response.usage?.completionTokens ?? 0;
  const shown = ((response.thinking ?? "").length + (response.text ?? "").length) / 4;
  return spent > 300 && spent > 2 * shown + 200;
}

export function lostCallNote(completionTokens: number): string {
  return `Your last answer used ${completionTokens} output tokens, but none of it arrived as words or as a tool call COMU could read: most likely a call too long or malformed to parse, such as a whole file in one write. Nothing was done. If you were writing a file, write it in parts: a first, short version in one call, then the rest with edit_file, a part per call. Keep each call's arguments short.`;
}

/**
 * A short answer with no tool call that only says what it will do next ("Now let me add the tests
 * to `tests/test_split.py`:"). Taken as the final report, it ended the blind py-args before the
 * tests it announced were written.
 */
export function announcesAction(text: string | undefined): boolean {
  const t = (text ?? "").trim();
  if (!t || t.length > 600) return false;
  const last = t.split(/\n\s*\n/).at(-1)!.trim();
  if (/\blet me know\b/i.test(last)) return false;
  if (/:$/.test(last) && !/^#/.test(last)) return true;
  return /^(?:(?:now|next|first|then|ok(?:ay)?|alright|great|good)[,!.]?\s+)?(?:let me|let's|i(?:'ll| will| am going to|'m going to| need to| should)|we need to)\b/i.test(last);
}

export const ANNOUNCED_NOTE =
  "You said what you would do next but made no tool call, so nothing was done. Make that call now. If the work is already done, write your final report instead.";

/** Requests left when the model is told to finish, and the smallest budget that gets the notes. */
export const BUDGET_NOTE_AT = 10;
export const MIN_STEPS_FOR_BUDGET_NOTES = 30;

export function budgetNote(left: number): string {
  return `You have ${left} more requests in this task before it is stopped. Finish now: if the change is made and checked, write your final report; if not, make the most important remaining change, run the tests once, and report what is done and what is not.`;
}

/**
 * The same for time: with TIME_NOTE_MS left the model is told to finish, and with LAST_REQUEST_MS
 * left its next request goes without tools. A request on this model takes from seconds to over two
 * minutes, so these are wide. Budgets under MIN_TIME_FOR_BUDGET_NOTES get neither.
 */
export const TIME_NOTE_MS = 150_000;
export const LAST_REQUEST_MS = 75_000;
export const MIN_TIME_FOR_BUDGET_NOTES = 5 * 60_000;

export function timeNote(msLeft: number): string {
  const minutes = Math.max(1, Math.round(msLeft / 60_000));
  return `About ${minutes} minute${minutes === 1 ? "" : "s"} of this task's time ${minutes === 1 ? "is" : "are"} left. Finish now: if the change is made and checked, write your final report; if not, make the most important remaining change, keep every file in a working state, and report what is done and what is not.`;
}

export const LAST_REQUEST_NOTE =
  "This is the last request the task's budget allows, and tools are no longer available. Write your final report now: what you changed, in which files, how you checked it, and what is still unresolved.";

export const PLAN_WITHDRAWN_NOTE =
  "You have only updated the plan for three answers in a row: the plan is set, and update_plan is no longer available in this task. Do the work now with the other tools.";

/**
 * Whether the request asks for a change that keeps every result as it was: a speed-up, a cleanup, a
 * refactor. Rounds 3 and 5 passed py-perf and round 6 did not: its rewrite kept the tests green and
 * returned duplicates in another order, and as 1.0 where the original said 1. Only comparing old
 * against new on inputs the tests never had would have shown it.
 */
export function asksForSameResults(request: string): boolean {
  return /\b(without changing (its |their |the )?(results?|behaviou?r|output)|same (results?|output|behaviou?r)|(results?|behaviou?r|output) (must |should )?(stay|stays|remain|remains|be|is|are) (unchanged|the same|identical)|behaviou?r-preserving|refactor(ing)? (it |this )?without|(keep|leave) \S+( \S+)? (working|behaving) (as|the way) (it|they) (does|do) now)\b/i.test(request);
}

/**
 * The clauses of a request that say something must not happen to files or data: "nothing is
 * deleted", "never writes", "without removing". In round 14, js-cli-flag's dry run printed the
 * right lines and deleted the files anyway: the flag reached the code that prints, not the code
 * that deletes. The model saw a file gone after a dry run, and a normal run after it find nothing,
 * took both for a clock problem, and finished.
 */
export function forbiddenEffects(request: string): string[] {
  const verbs = "delete|deletes|remove|removes|write|writes|overwrite|overwrites|modify|modifies|move|moves|rename|renames|create|creates|send|sends|upload|uploads|touch|touches";
  const done = "deleted|removed|written|overwritten|modified|moved|renamed|created|sent|uploaded|touched";
  const doing = "deleting|removing|writing|overwriting|modifying|moving|renaming|creating|sending|uploading|touching";
  const ban = new RegExp(
    [
      `\\b(nothing|no files?|no data|none of (them|the files))\\s+(is|are|gets?|will be|should be|must be)\\s+(${done})\\b`,
      `\\b(never|must not|must never|should not|does not|do not|doesn't|don't|will not|won't)\\s+(${verbs})\\b`,
      `\\bwithout (${doing})\\b`
    ].join("|"),
    "i"
  );
  const clauses = request
    .replace(/```[\s\S]*?```/g, " ")
    .split(/(?<=[.!?;])\s+|\n+/)
    .map(c => c.trim().replace(/[.;!?,:]+$/, ""))
    .filter(c => c.length > 0 && c.length <= 200 && ban.test(c));
  return [...new Set(clauses)].slice(0, 3);
}

/**
 * Whether the request asks for faster code. py-perf ("far too slow on real data … roughly linear
 * time") failed in round 6 with a rewrite that kept `if v not in dups` on a list inside its loop:
 * 31 seconds where 3 were allowed, and the model never timed it.
 */
export function asksForSpeed(request: string): boolean {
  return /\b(too slow|slow on|faster|speed (it |this |them )?up|speed-?up|linear time|quadratic|performance|optimi[sz]e)\b|\bO\(n( log n)?\)|(?<!fail[ -])\bfast\b/i.test(request);
}

/**
 * In a request for speed: a value looked up in a list the code builds, inside a loop. Each lookup
 * scans the list, so the loop is quadratic however the rest is written. Found by indentation: the
 * nearest enclosing line that opens a loop, before the function the lookup is in.
 */
export function speedFindings(request: string, files: ReadonlyArray<{ path: string; content: string }>): string[] {
  if (!asksForSpeed(request)) return [];
  const findings: string[] = [];
  for (const { path, content } of files) {
    const python = /\.py$/.test(path);
    const script = /\.(m|c)?(j|t)sx?$/.test(path);
    if (!python && !script) continue;
    const lines = content.split("\n");
    const lists = new Set<string>();
    for (const line of lines) {
      const m = python ? /^\s*([A-Za-z_]\w*)\s*(?::[^=]*)?=\s*(?:\[\s*\]|list\(\s*\))\s*(#.*)?$/.exec(line) : /^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]*)?=\s*\[\s*\]\s*;?\s*(\/\/.*)?$/.exec(line);
      if (m) lists.add(m[1]);
    }
    if (lists.size === 0) continue;
    const reported = new Set<string>();
    lines.forEach((line, i) => {
      for (const name of lists) {
        if (reported.has(name)) continue;
        const escaped = name.replace(/\$/g, "\\$");
        let hit = false;
        if (python) {
          for (const m of line.matchAll(new RegExp(`\\bin\\s+${escaped}(?![\\w.\\[(])`, "g"))) {
            const iterating = /\bfor\s+([\w\s,()]*)$/.exec(line.slice(0, m.index ?? 0));
            if (iterating && !/\bin\b/.test(iterating[1])) continue;
            hit = true;
          }
          hit ||= new RegExp(`(^|[^\\w.])${escaped}\\.(index|count|remove)\\(`).test(line);
        } else {
          hit = new RegExp(`(^|[^\\w$.])${escaped}\\.(includes|indexOf|lastIndexOf|find|findIndex|some)\\(`).test(line);
        }
        if (!hit || !insideLoop(lines, i, python)) continue;
        reported.add(name);
        const set = python ? "a set (or dict)" : "a Set (or Map)";
        findings.push(
          `${path}:${i + 1}: \`${line.trim()}\` looks a value up in the list \`${name}\` inside a loop. Each lookup scans the whole list, so the loop is quadratic. Keep ${set} beside the list for the lookups, and the list only for order.`
        );
      }
    });
  }
  return findings;
}

/** Whether line `at` is inside a loop, by the lines above it that are indented less. */
function insideLoop(lines: readonly string[], at: number, python: boolean): boolean {
  const indent = (s: string) => /^[ \t]*/.exec(s)![0].replace(/\t/g, "    ").length;
  const loopOnLine = python ? /\bfor\b.*\bin\b/ : /(^|[^\w$])(for|while)\s*\(|\.(forEach|map|filter|reduce|flatMap)\s*\(/;
  if (loopOnLine.test(lines[at]) && !(python && /^\s*for\b/.test(lines[at]))) return true;
  let level = indent(lines[at]);
  for (let i = at - 1; i >= 0 && level > 0; i--) {
    const line = lines[i];
    if (!line.trim() || indent(line) >= level) continue;
    level = indent(line);
    const head = line.trim();
    if (python ? /^(async\s+)?(for|while)\b/.test(head) : /^(for|while|do)\b|\.(forEach|map|filter|reduce|flatMap)\s*\(/.test(head)) return true;
    if (python ? /^(async\s+)?(def|class)\b/.test(head) : /\bfunction\b|=>\s*\{?\s*$|^(async\s+)?[A-Za-z_$][\w$]*\s*\([^)]*\)\s*\{\s*$|^class\b/.test(head)) return false;
  }
  return false;
}

/**
 * The old names a request asks to rename: "Rename the function `calc_total` to `compute_order_total`"
 * gives calc_total. Only names in backticks or written as identifiers, so "rename it to something
 * clearer" gives nothing.
 */
export function renamedNames(request: string): string[] {
  const names = new Set<string>();
  const ident = "`?([A-Za-z_$][\\w$.]*)`?";
  const re = new RegExp(`\\brename\\s+(?:(?:the|a|an|this)\\s+)?(?:(?:function|method|class|variable|constant|module|field|property|parameter|type|interface|component|hook|attribute|column|table|key|option|flag|command)\\s+)?${ident}\\s+(?:to|as|into)\\s+${ident}`, "gi");
  for (const m of request.matchAll(re)) {
    const [old, next] = [m[1].replace(/\.$/, ""), m[2].replace(/\.$/, "")];
    if (old.length < 3 || old === next || /^(it|this|that|them|the|a|an)$/i.test(old)) continue;
    names.add(old);
  }
  return [...names];
}

/** Places a renamed name is still written after the change, as a finding for the review. */
export function renameLeftoverFinding(old: string, hits: ReadonlyArray<{ path: string; line: number; preview: string }>, more: boolean): string | undefined {
  if (hits.length === 0) return undefined;
  const shown = hits.slice(0, 12).map(h => `${h.path}:${h.line}: ${h.preview.trim().slice(0, 120)}`);
  const rest = hits.length > 12 || more ? ` (and more; search for it yourself)` : "";
  return `The request renames \`${old}\`, and it is still written in the workspace${rest}:\n  ${shown.join("\n  ")}\nRename each of these too, including names that only contain it (a test called test_${old}, a ${old}_helper), unless one is plainly about something else; say in your report which you left and why.`;
}

/**
 * Things COMU can see are wrong with a change without running anything, said in the review.
 *
 * Today one: a class or function the request names that a JavaScript or TypeScript module exports
 * only as its default. "Implement src/lru.js exporting a class LRUCache" is imported as
 * `import { LRUCache } from "./src/lru.js"`, which a default export leaves undefined. A small model
 * wrote `export default class LRUCache` in three runs of five, with the guidance in its prompt, and its
 * own tests imported the default, so they passed. Not said when the request asks for a default export.
 */
export function interfaceFindings(request: string, files: ReadonlyArray<{ path: string; content: string }>): string[] {
  if (/\bdefault\s+export|\bexport\s+default\b|\bexports?\s+(it\s+)?as\s+(the\s+)?default\b/i.test(request)) return [];
  const findings: string[] = [];
  for (const { path, content } of files) {
    if (!/\.(m|c)?(j|t)sx?$/.test(path)) continue;
    const names = new Set<string>();
    for (const m of content.matchAll(/export\s+default\s+(?:abstract\s+)?(?:class|(?:async\s+)?function\*?)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
    for (const m of content.matchAll(/export\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/gm)) names.add(m[1]);
    for (const name of names) {
      if (!new RegExp(`(^|[^\\w$])${name.replace(/\$/g, "\\$")}([^\\w$]|$)`).test(request)) continue;
      const escaped = name.replace(/\$/g, "\\$");
      const named =
        new RegExp(`export\\s+(?:declare\\s+)?(?:abstract\\s+)?(?:class|(?:async\\s+)?function\\*?|const|let|var)\\s+${escaped}(?![\\w$])`).test(content) ||
        new RegExp(`export\\s*\\{[^}]*(?:^|[\\s,])${escaped}(?:\\s*[,}]|\\s+as\\s+${escaped}\\b)`).test(content);
      if (named) continue;
      findings.push(
        `${path} exports \`${name}\` only as its default, but the request names \`${name}\`, so other code will import it by name: \`import { ${name} } from "./${path.replace(/^\.\//, "")}"\`, which gets undefined from a default export. Export it by name (\`export class ${name}\` / \`export function ${name}\`); keep \`export default ${name}\` as well if you like, and import it by name in your own tests.`
      );
    }
    findings.push(...optionsFindings(request, path, content));
  }
  return findings;
}

/**
 * A request that writes an argument as an options object, `{ maxLength }` or `new X({ max, ttlMs })`,
 * against a function it names that takes one of those keys as a plain parameter. js-slugify failed in
 * every run of every agent on `slugify(title, maxLength)` for "an optional second argument
 * `{ maxLength }`": the caller's object arrives as maxLength, and the model's own tests passed a bare
 * number, so they passed.
 */
function optionsFindings(request: string, path: string, content: string): string[] {
  const keys = new Set<string>();
  for (const span of request.match(/`[^`]*`/g) ?? []) {
    for (const m of span.matchAll(/\{\s*([A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*)*)\s*\}/g)) {
      for (const key of m[1].split(",")) keys.add(key.trim());
    }
  }
  if (keys.size === 0) return [];
  const mentioned = (name: string) => new RegExp(`(^|[^\\w$])${name.replace(/\$/g, "\\$")}([^\\w$]|$)`).test(request);
  const constructed = new Set(Array.from(request.matchAll(/new\s+([A-Za-z_$][\w$]*)\s*\(/g), m => m[1]));
  const findings: string[] = [];
  const seen = new Set<string>();
  // function f(…), const f = (…) =>, const f = function (…), and methods f(…) { (constructor included).
  const heads = /(?:function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*\*?\s*)?\(|^[ \t]*(?:static\s+|async\s+)*([A-Za-z_$][\w$]*)\s*\()/gm;
  for (const m of content.matchAll(heads)) {
    const name = m[1] ?? m[2] ?? m[3];
    if (!name || ["if", "for", "while", "switch", "catch", "return"].includes(name)) continue;
    const owner = name === "constructor" ? classAround(content, m.index ?? 0) : undefined;
    if (name === "constructor" ? !(owner && constructed.has(owner)) : !mentioned(name)) continue;
    const params = paramsAt(content, (m.index ?? 0) + m[0].length);
    if (params === undefined) continue;
    for (const param of splitTopLevel(params)) {
      const bare = /^\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)\s*\??\s*(?::[^=]*)?(?:=.*)?$/s.exec(param);
      if (!bare || !keys.has(bare[1])) continue;
      const shown = name === "constructor" ? `new ${owner}(…)` : `${name}(…)`;
      const key = `${path}:${shown}:${bare[1]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push(
        `${path}: ${shown} takes \`${bare[1]}\` as a plain parameter, but the request writes it inside an options object (\`{ ${bare[1]} }\`), so callers pass an object: \`${name === "constructor" ? `new ${owner}` : name}(…, { ${bare[1]}: … })\`, and \`${bare[1]}\` would be that whole object. Take the object and read the key from it (e.g. \`{ ${bare[1]} } = {}\` in the parameter list), and call it that way in your tests.`
      );
    }
  }
  return findings;
}

/**
 * Functions a change gave more parameters, with the ones it added. Only named functions whose
 * head can be read in both versions: `function f(`, `const f = (`, a method `f(…) {`, `def f(`.
 */
export function addedParameters(path: string, before: string, after: string): Array<{ name: string; added: string[]; from: number }> {
  const python = /\.py$/.test(path);
  if (!python && !/\.(m|c)?(j|t)sx?$/.test(path)) return [];
  const heads = (content: string) => {
    const found = new Map<string, string[]>();
    const re = python
      ? /^[ \t]*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/gm
      : /(?:function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\s*\*?\s*)?\(|^[ \t]*(?:static\s+|async\s+)*([A-Za-z_$][\w$]*)\s*\((?=[^)]*\)\s*\{))/gm;
    for (const m of content.matchAll(re)) {
      const name = m[1] ?? m[2] ?? m[3];
      if (!name || ["if", "for", "while", "switch", "catch", "return", "function", "constructor"].includes(name) || found.has(name)) continue;
      const params = paramsAt(content, (m.index ?? 0) + m[0].length);
      if (params === undefined) continue;
      found.set(name, splitTopLevel(params).map(p => p.trim()).filter(p => p && p !== "self" && p !== "cls" && p !== "*" && p !== "/"));
    }
    return found;
  };
  const old = heads(before);
  const out: Array<{ name: string; added: string[]; from: number }> = [];
  for (const [name, params] of heads(after)) {
    const was = old.get(name);
    if (!was || params.length <= was.length) continue;
    // Only parameters appended at the end: a reshuffled list is a different change.
    if (!was.every((p, i) => paramName(p) === paramName(params[i]))) continue;
    out.push({ name, added: params.slice(was.length).map(paramName), from: was.length });
  }
  return out;
}

function paramName(param: string): string {
  return param.replace(/^\.\.\.|^\*{1,2}/, "").split(/[=:]/)[0].trim();
}

/**
 * Whether one call site passes a parameter at `index` (or by name, as a Python keyword or a key of
 * an options object): undefined when the call cannot be read from one line.
 */
export function callPasses(line: string, name: string, index: number, param: string): boolean | undefined {
  const escaped = name.replace(/\$/g, "\\$");
  const m = new RegExp(`(^|[^\\w$.])${escaped}\\s*\\(`).exec(line) ?? new RegExp(`\\.${escaped}\\s*\\(`).exec(line);
  if (!m) return undefined;
  const args = paramsAt(line, m.index + m[0].length);
  if (args === undefined) return undefined;
  const list = splitTopLevel(args).map(a => a.trim()).filter(Boolean);
  if (list.some(a => a.startsWith("...") || a.startsWith("*"))) return true;
  if (list.some(a => new RegExp(`^${param}\\s*=(?!=)`).test(a) || new RegExp(`[{,]\\s*${param}\\s*[:,}]`).test(a))) return true;
  return list.length > index;
}

/** A parameter a change added that none of the calls it found passes, as a finding for the review. */
export function unpassedParameterFinding(
  path: string,
  fn: { name: string; added: string[]; from: number },
  calls: ReadonlyArray<{ path: string; line: number; preview: string }>
): string | undefined {
  const sites = calls
    .map(c => ({ ...c, passes: fn.added.map((p, i) => callPasses(c.preview, fn.name, fn.from + i, p)) }))
    .filter(c => c.passes.every(p => p !== undefined));
  if (sites.length === 0) return undefined;
  const unpassed = fn.added.filter((_, i) => sites.every(c => c.passes[i] === false));
  if (unpassed.length === 0) return undefined;
  const shown = sites.slice(0, 6).map(c => `${c.path}:${c.line}: ${c.preview.trim().slice(0, 120)}`);
  const list = unpassed.map(p => `\`${p}\``).join(", ");
  return `${path}: ${fn.name}() gained ${list}, but no call passes ${unpassed.length > 1 ? "them" : "it"}, so ${unpassed.length > 1 ? "they are" : "it is"} always the default:\n  ${shown.join("\n  ")}\nPass ${unpassed.length > 1 ? "them" : "it"} where the behaviour should change (the command-line entry point, the caller the request is about), then run that path and check the effect.`;
}

/**
 * The arguments of the call whose "(" was just opened at `from`, split at the commas between them.
 * Strings, template literals and nested brackets are read whole. Undefined when the call does not
 * close within the text.
 */
export function callArguments(text: string, from: number): string[] | undefined {
  return scanCall(text, from)?.args;
}

function scanCall(text: string, from: number): { args: string[]; end: number } | undefined {
  const args: string[] = [];
  let depth = 0;
  let start = from;
  for (let i = from; i < text.length && i < from + 4000; i++) {
    const c = text[i];
    if (c === '"' || c === "'" || c === "`") {
      // Skip to the closing quote; a template literal's ${…} cannot hold a backtick of its own here.
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === "\\") i++;
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) {
      if (depth === 0) {
        if (c !== ")") return undefined;
        const last = text.slice(start, i).trim();
        if (last) args.push(last);
        return { args, end: i + 1 };
      }
      depth--;
    } else if (c === "," && depth === 0) {
      args.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  return undefined;
}

const NOT_CALLS = new Set(["if", "for", "while", "switch", "catch", "return", "function", "typeof", "require", "import", "super", "await", "yield", "new", "delete", "void", "in", "of"]);

/**
 * Calls to a plain function name on the lines a change added to a JavaScript or TypeScript file,
 * with their arguments: the ones to hold against the function's own parameters. Method calls,
 * constructors, definitions and calls with a spread argument are left out.
 */
export function addedCalls(path: string, before: string, after: string): Array<{ name: string; args: string[]; line: number; preview: string }> {
  if (!/\.(m|c)?(j|t)sx?$/.test(path)) return [];
  const old = new Set(before.split(/\r?\n/).map(l => l.trim()));
  const lines = after.split(/\r?\n/);
  const out: Array<{ name: string; args: string[]; line: number; preview: string }> = [];
  let offset = 0;
  for (const [i, line] of lines.entries()) {
    const at = offset;
    offset += line.length + 1;
    const trimmed = line.trim();
    if (!trimmed || old.has(trimmed) || /^(\/\/|\*|\/\*)/.test(trimmed)) continue;
    for (const m of line.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
      const name = m[1];
      const lead = line.slice(0, m.index ?? 0);
      if (NOT_CALLS.has(name) || /(\bfunction\s*\*?|\bnew|\bclass|\bdef)\s*$/.test(lead)) continue;
      // A method definition (`name(a, b) {`) is not a call.
      if (new RegExp(`^\\s*(static\\s+|async\\s+|get\\s+|set\\s+)*${name.replace(/\$/g, "\\$")}\\s*\\(`).test(line) && /\)\s*\{\s*$/.test(line)) continue;
      const args = callArguments(after, at + (m.index ?? 0) + m[0].length);
      if (!args || args.length === 0 || args.some(a => a.startsWith("..."))) continue;
      out.push({ name, args, line: i + 1, preview: trimmed });
    }
  }
  return out;
}

/**
 * The parameters of the one function called `name` that a file defines (`function name(`,
 * `const name = (…) =>`, `const name = function (`), or undefined: when it defines none or more
 * than one, takes a rest parameter, or the file reads `arguments`.
 */
export function declaredParameters(content: string, name: string): string[] | undefined {
  const n = name.replace(/\$/g, "\\$");
  const heads = Array.from(content.matchAll(new RegExp(`(?:\\bfunction\\s*\\*?\\s*${n}\\s*\\(|\\b(?:const|let|var)\\s+${n}\\s*=\\s*(?:async\\s*)?(?:function\\s*\\*?\\s*)?\\()`, "g")));
  if (heads.length !== 1 || /\barguments\b/.test(content)) return undefined;
  const scanned = scanCall(content, (heads[0].index ?? 0) + heads[0][0].length);
  if (!scanned || scanned.args.some(p => p.startsWith("..."))) return undefined;
  // `const x = (a + b) * 2` is not a function: a parameter list is followed by `=>`, a body, or a type.
  if (!/^\s*(=>|\{|:)/.test(content.slice(scanned.end, scanned.end + 200))) return undefined;
  return scanned.args.map(paramName);
}

/** A call that passes more arguments than its function takes, as a finding. */
export function extraArgumentFinding(
  call: { path: string; name: string; args: string[]; line: number },
  definedIn: string,
  params: string[]
): string | undefined {
  if (call.args.length <= params.length) return undefined;
  const extra = call.args.slice(params.length);
  const nth = (k: number) => `${k}${k % 10 === 1 && k % 100 !== 11 ? "st" : k % 10 === 2 && k % 100 !== 12 ? "nd" : k % 10 === 3 && k % 100 !== 13 ? "rd" : "th"}`;
  const which = extra.length === 1 ? `the ${nth(params.length + 1)} argument, \`${extra[0].slice(0, 60)}\`, is` : `arguments ${params.length + 1} to ${call.args.length} are`;
  const takes = params.length === 0 ? "takes none" : `takes ${params.length} (${params.map(p => `\`${p}\``).join(", ")})`;
  return `${call.path}:${call.line} calls ${call.name}() with ${call.args.length} arguments, but ${call.name} in ${definedIn} ${takes}: ${which} dropped without an error, so passing it changes nothing. Make the function take it and act on it, or stop passing it.`;
}

/** The text between the parenthesis just opened at `from` and the one that closes it. */
function paramsAt(content: string, from: number): string | undefined {
  let depth = 1;
  for (let i = from; i < content.length && i < from + 2000; i++) {
    const c = content[i];
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return content.slice(from, i);
  }
  return undefined;
}

/** Splits a parameter list on its top-level commas. */
function splitTopLevel(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "," && depth === 0) {
      out.push(list.slice(start, i));
      start = i + 1;
    }
  }
  if (list.slice(start).trim()) out.push(list.slice(start));
  return out;
}

/** The name of the class whose body contains `index`, by the nearest `class X` before it. */
function classAround(content: string, index: number): string | undefined {
  const before = content.slice(0, index);
  const all = Array.from(before.matchAll(/class\s+([A-Za-z_$][\w$]*)/g));
  return all.length > 0 ? all[all.length - 1][1] : undefined;
}


/**
 * What a test run printed: the tests it named as passing and as failing, and how many it ran when
 * it says so. Read from node:test (TAP and spec reporters), pytest (`-v` lines and the summary),
 * unittest (`-v` lines and FAIL/ERROR headers), Jest and Vitest.
 */
export interface TestOutcome {
  passed: string[];
  failed: string[];
  total?: number;
  /**
   * The error each failing test stopped on, when it was not an assertion: a TypeError, an import
   * that failed. Assertion failures are each test's own; these are what one cause shared by many
   * tests looks like. Read from node's TAP and pytest's summary.
   */
  errors?: Record<string, string>;
}

/** The test run in `output`, or undefined when it names no tests. */
export function testOutcome(output: string): TestOutcome | undefined {
  const passed = new Set<string>();
  const failed = new Set<string>();
  // node's TAP reports each describe() block as a row of its own; its YAML says `type: 'suite'`.
  const suites = new Set<string>();
  let lastTap: string | undefined;
  let total: number | undefined;
  const errors: Record<string, string> = {};
  // The failing TAP test whose YAML is being read: its error message and the error's name.
  let tapFailure: { test: string; message?: string; name?: string; messageNext?: boolean } | undefined;
  const closeTapFailure = () => {
    if (tapFailure?.message && tapFailure.name && tapFailure.name !== "AssertionError") errors[tapFailure.test] = tapFailure.message;
    tapFailure = undefined;
  };
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, "");
    let m: RegExpMatchArray | null;
    if (lastTap && /^\s*type: '?suite'?$/.test(line)) suites.add(lastTap);
    if (tapFailure) {
      if (tapFailure.messageNext && line.trim()) {
        tapFailure.message = line.trim();
        tapFailure.messageNext = false;
      } else if ((m = line.match(/^\s*error: (\|-?|>-?|'(.*)'|"(.*)"|(\S.*))$/))) {
        if (m[1].startsWith("|") || m[1].startsWith(">")) tapFailure.messageNext = true;
        else tapFailure.message = (m[2] ?? m[3] ?? m[4] ?? "").trim();
      } else if ((m = line.match(/^\s*name: '?([A-Za-z_$][\w$]*)'?$/)) && !tapFailure.name) {
        tapFailure.name = m[1];
      }
    }
    // TAP, as node --test prints it when its output is not a terminal.
    if ((m = line.match(/^\s*(not )?ok \d+ - (.+?)(\s+#\s*(SKIP|TODO)\b.*)?$/i))) {
      closeTapFailure();
      lastTap = m[2];
      if (!m[3]) (m[1] ? failed : passed).add(m[2]);
      if (m[1] && !m[3]) tapFailure = { test: m[2] };
    } else if ((m = line.match(/^\s*([✔✓√])\s+(.+?)(\s+\(?\d+(\.\d+)?\s?m?s\)?)?$/))) {
      passed.add(m[2]);
    } else if ((m = line.match(/^\s*([✖✕×✗])\s+(.+?)(\s+\(?\d+(\.\d+)?\s?m?s\)?)?$/))) {
      // The spec reporter heads its list of failures with "✖ failing tests:".
      if (!/^failing tests:?$/i.test(m[2])) failed.add(m[2]);
    } else if ((m = line.match(/^(\S+::.+?) (PASSED|FAILED|ERROR)\b/))) {
      (m[2] === "PASSED" ? passed : failed).add(m[1]);
    } else if ((m = line.match(/^(FAILED|ERROR) (\S+::.+?)(?: - (.*))?$/))) {
      failed.add(m[2]);
      if (m[3] && !/^(AssertionError\b|assert\b)/.test(m[3])) errors[m[2]] = m[3].trim();
    } else if ((m = line.match(/^(\S+ \([\w.]+\)) \.\.\. (ok|FAIL|ERROR)$/))) {
      (m[2] === "ok" ? passed : failed).add(m[1]);
    } else if ((m = line.match(/^(FAIL|ERROR): (\S+ \([\w.]+\))$/))) {
      failed.add(m[2]);
    }
    // How many ran: TAP, the spec reporter, unittest, Jest, Vitest, then pytest's summary.
    if ((m = line.match(/^(?:# tests|ℹ tests) (\d+)$/) ?? line.match(/^Ran (\d+) tests?\b/) ?? line.match(/^\s*Tests:.*?(\d+) total$/) ?? line.match(/^\s*Tests\s+.*\((\d+)\)$/))) {
      total = Number(m[1]);
    } else if (/\bin \d+(\.\d+)?s\b/.test(line) && /\b\d+ (passed|failed)\b/.test(line)) {
      total = [...line.matchAll(/\b(\d+) (passed|failed|errors?)\b/g)].reduce((sum, x) => sum + Number(x[1]), 0);
    }
  }
  closeTapFailure();
  for (const name of suites) {
    passed.delete(name);
    failed.delete(name);
    delete errors[name];
  }
  for (const name of failed) passed.delete(name);
  if (passed.size + failed.size === 0) return undefined;
  return {
    passed: [...passed],
    failed: [...failed],
    ...(total !== undefined ? { total } : {}),
    ...(Object.keys(errors).length > 0 ? { errors } : {})
  };
}

/**
 * Tests that fail now and passed in the earlier run. When the earlier run named its passing tests,
 * those are the ones; when it named only its failures (pytest or unittest without -v), a test
 * failing now and not then counts only if both runs ran the same number of tests.
 */
export function regressedTests(before: TestOutcome, now: TestOutcome): string[] {
  if (before.passed.length > 0) {
    const passedThen = new Set(before.passed);
    return now.failed.filter(name => passedThen.has(name));
  }
  if (before.total === undefined || before.total !== now.total) return [];
  const failedThen = new Set(before.failed);
  return now.failed.filter(name => !failedThen.has(name));
}

/** Most lines of change shown in a regression note. */
const MAX_REGRESSION_DIFF_LINES = 80;

/**
 * Said when a run of the tests has more failures than the best earlier run of the same command and
 * some of them passed then. A model fixing tests one at a time often breaks one it had fixed, does
 * not notice, and rewrites the file again; the lines it changed since the better run are usually
 * where the break is.
 */
export function regressionNote(command: string, regressed: readonly string[], diffs: ReadonlyArray<{ path: string; diff: string }>): string {
  const names = regressed.slice(0, 8).map(n => `- ${n}`).join("\n") + (regressed.length > 8 ? `\n- and ${regressed.length - 8} more` : "");
  const lines: string[] = [];
  for (const { diff } of diffs) lines.push(...diff.replace(/\s+$/, "").split("\n"));
  const shown = lines.slice(0, MAX_REGRESSION_DIFF_LINES).join("\n") + (lines.length > MAX_REGRESSION_DIFF_LINES ? `\n… (${lines.length - MAX_REGRESSION_DIFF_LINES} more lines)` : "");
  const changed = diffs.length > 0
    ? `What you changed since that run (- is the version those tests passed with, + is now):\n${shown}`
    : "No file has changed since that run, so the tests themselves or something outside the workspace differs.";
  return `COMU compared this with an earlier run of \`${command}\` that had fewer failures. ${regressed.length === 1 ? "This test passed then and fails now" : `These ${regressed.length} tests passed then and fail now`}:\n${names}\n${changed}\nFind which of these changes broke them and fix that, or put back what passed, before you change anything else. Do not rewrite the whole file: that loses what already works.`;
}

/** Runs of a test command, each after a change to the code, that a test fails before it is called stuck. */
export const STUCK_TEST_RUNS = 4;

/** What one run of a test command says against the runs of it before. */
export interface TestRunRecord {
  /** Tests that passed in the best earlier run and fail now, when this run fails more tests than that one. */
  regressed: string[];
  /** The changed files as they were in that best run, to show what changed since; with `regressed` only. */
  bestFiles?: ReadonlyMap<string, string>;
  /** Tests that failed in each of the last STUCK_TEST_RUNS or more runs, with a change between them, and never passed. */
  stuck: string[];
  /** How many such runs the stuck tests have failed in, at least. */
  stuckRuns: number;
  /** With `stuck`: the files the last STUCK_TEST_RUNS - 1 changes went to, and those they left the same. */
  recentlyChanged?: string[];
  recentlyUnchanged?: string[];
}

/** How many tests passed: named, or worked out from the total when only failures are named. */
function passedCount(o: TestOutcome): number {
  if (o.passed.length > 0) return o.passed.length;
  return o.total !== undefined ? Math.max(0, o.total - o.failed.length) : 0;
}

/**
 * Whether a run is at least as good as another: more tests passing, then fewer failing. Passing
 * comes first because a run that crashed (a syntax error, a failed import) names one failure and
 * no passes: by failures alone it would be the best run of the task, and nothing after it would
 * ever count as a step back.
 */
function atLeastAsGood(a: TestOutcome, b: TestOutcome): boolean {
  const pa = passedCount(a);
  const pb = passedCount(b);
  return pa > pb || (pa === pb && a.failed.length <= b.failed.length);
}

/**
 * The runs of each test command in a task, for the two notes a model going round in circles needs:
 * tests it broke again (regressionNote), and tests that no change has made pass (stuckTestsNote).
 */
export class TestRunHistory {
  private readonly byCommand = new Map<
    string,
    {
      best?: { outcome: TestOutcome; files: Map<string, string> };
      failingRuns: Map<string, number>;
      everPassed: Set<string>;
      lastFiles?: Map<string, string>;
      /** Runs with a change since the one before, and the last such run each file changed in. */
      changedRuns: number;
      lastChangedIn: Map<string, number>;
    }
  >();

  record(command: string, outcome: TestOutcome, files: Map<string, string>): TestRunRecord {
    let h = this.byCommand.get(command);
    if (!h) {
      h = { failingRuns: new Map(), everPassed: new Set(), changedRuns: 0, lastChangedIn: new Map() };
      this.byCommand.set(command, h);
    }
    const best = h.best;
    const regressed = best && outcome.failed.length > best.outcome.failed.length ? regressedTests(best.outcome, outcome) : [];

    // A run counts towards "stuck" only if something changed since the last one: rerunning is not trying.
    const changed = !h.lastFiles || h.lastFiles.size !== files.size || [...files].some(([path, content]) => h!.lastFiles!.get(path) !== content);
    if (changed) {
      h.changedRuns++;
      for (const [path, content] of files) if (h.lastFiles?.get(path) !== content) h.lastChangedIn.set(path, h.changedRuns);
    }
    const failing = new Set(outcome.failed);
    for (const name of [...h.failingRuns.keys()]) if (!failing.has(name)) h.failingRuns.delete(name);
    for (const name of outcome.passed) h.everPassed.add(name);
    for (const name of outcome.failed) {
      const runs = h.failingRuns.get(name);
      h.failingRuns.set(name, runs === undefined ? 1 : runs + (changed ? 1 : 0));
    }
    // Only while most tests pass is a test that never does a sign it is the test: with most failing,
    // the suite is broken as a whole (a syntax error, an import, a helper used wrongly).
    const stuck = outcome.passed.length < outcome.failed.length ? [] : outcome.failed.filter(name => (h!.failingRuns.get(name) ?? 0) >= STUCK_TEST_RUNS && !h!.everPassed.has(name));
    const stuckRuns = stuck.length > 0 ? Math.min(...stuck.map(name => h!.failingRuns.get(name) ?? 0)) : 0;

    // Which files the latest changes went to: the last STUCK_TEST_RUNS - 1 runs with a change.
    let recent: { recentlyChanged: string[]; recentlyUnchanged: string[] } | undefined;
    if (stuck.length > 0) {
      const since = h.changedRuns - (STUCK_TEST_RUNS - 1);
      const paths = [...files.keys()];
      recent = {
        recentlyChanged: paths.filter(path => (h!.lastChangedIn.get(path) ?? 0) > since),
        recentlyUnchanged: paths.filter(path => (h!.lastChangedIn.get(path) ?? 0) <= since),
      };
    }

    if (!best || atLeastAsGood(outcome, best.outcome)) h.best = { outcome, files };
    h.lastFiles = files;
    return { regressed, ...(regressed.length > 0 && best ? { bestFiles: best.files } : {}), stuck, stuckRuns, ...recent };
  }
}

/**
 * Said when tests keep failing however the code changes. A model that writes its own tests and
 * then fixes the code against them has no way to see that a test is wrong; it changes the code
 * back and forth instead. In round 10, `js-lru` ran its tests nineteen times; one test expected an
 * eviction from a cache that was not yet full and failed every time, and fixing the code for it
 * broke the tests that were right.
 */
export function stuckTestsNote(command: string, stuck: readonly string[], runs: number, files?: { changed: readonly string[]; ownTests: readonly string[] }): string {
  const names = stuck.slice(0, 8).map(n => `- ${n}`).join("\n") + (stuck.length > 8 ? `\n- and ${stuck.length - 8} more` : "");
  const one = stuck.length === 1;
  const note = `${one ? "This test has" : "These tests have"} failed in each of your last ${runs} runs of \`${command}\`, with the code changed between them, and never passed:\n${names}\nBefore you change the code for ${one ? "it" : "them"} again, check ${one ? "it" : "each"} against the request by hand: follow the test's own steps and work out what the request says the result should be. A test that expects something the request does not say is wrong: fix the test, not the code. If the test is right, follow the path it takes through the code, line by line, to the line that gives the wrong result.`;
  // The changes all went to the code, and the tests are ones written in this task: nothing has checked them.
  if (!files || files.changed.length === 0 || files.ownTests.length === 0) return note;
  const list = (paths: readonly string[]) => paths.map(p => `\`${p}\``).join(", ");
  return `${note}\nYour last ${STUCK_TEST_RUNS - 1} changes went to ${list(files.changed)} and not to ${list(files.ownTests)}. ${files.ownTests.length === 1 ? "That test file was" : "Those test files were"} written in this task, so ${files.ownTests.length === 1 ? "it is" : "they are"} as likely to be wrong as the code. Read the failing ${one ? "test" : "tests"} there now: what ${one ? "it sets" : "they set"} up, what ${one ? "it calls" : "they call"}, and what ${one ? "it expects" : "they expect"}, and fix any step the request does not support (an order, a value, a clock or helper the code under test never sees).`;
}

/** Paths that hold tests by the usual conventions: test/, tests/, __tests__/, *.test.*, *.spec.*, test_*.py, *_test.*. */
export function isTestPath(path: string): boolean {
  const p = path.split("\\").join("/");
  return /(^|\/)(tests?|__tests__|spec)\//.test(p) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(p) || /(^|\/)test_[^/]*\.py$/.test(p) || /_test\.(py|go|rb)$/.test(p);
}

/** A line the request says output should look like: `would delete <path>`, `<N> files deleted`. */
export interface LineFormat {
  /** As the request writes it. */
  text: string;
  /** The whole line; each placeholder is one run of non-space characters. */
  pattern: RegExp;
  /** The fixed start or end, of two words or more, that marks a line as meant to be in this format. */
  prefix?: string;
  suffix?: string;
  /**
   * The fixed starts of every line the request writes out with a placeholder, this one's included
   * (`deleted` of `deleted <path>`): this format's start after one of them is a line built twice.
   */
  starts: string[];
}

const PLACEHOLDER = /<[A-Za-z_][\w -]*>/g;
/** Command lines (`node bin/x.js <dir>`) are how to run something, not what it prints. */
const COMMAND_START = /^(\$ |node |python3? |npm |npx |pnpm |yarn |deno |bun |go |cargo |java |ruby |\.\/)/;

/** The output line formats a request gives in backticks, with <placeholders> in them. */
export function lineFormats(request: string): LineFormat[] {
  const formats: LineFormat[] = [];
  const starts: string[] = [];
  for (const m of request.matchAll(/`([^`\n]+)`/g)) {
    const text = m[1].trim();
    if (!new RegExp(PLACEHOLDER.source).test(text) || COMMAND_START.test(text) || / --?[a-z]/i.test(text)) continue;
    const parts = text.split(PLACEHOLDER);
    if (parts[0].trim() && !starts.includes(parts[0].trim())) starts.push(parts[0].trim());
    const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
    const prefix = words(parts[0]) >= 2 ? parts[0].trimEnd() : undefined;
    const suffix = words(parts[parts.length - 1]) >= 2 ? parts[parts.length - 1].trimStart() : undefined;
    if (!prefix && !suffix) continue;
    const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`^${parts.map(escape).join("\\S+")}$`);
    if (!formats.some(f => f.text === text)) formats.push({ text, pattern, ...(prefix ? { prefix } : {}), ...(suffix ? { suffix } : {}), starts });
  }
  return formats;
}

/** Output lines that start or end like one of the formats and do not fit it. */
export function formatMismatches(formats: readonly LineFormat[], output: string): Array<{ format: string; line: string }> {
  const found: Array<{ format: string; line: string }> = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trimEnd();
    for (const f of formats) {
      const meant = (f.prefix && (line.startsWith(f.prefix) || prefixedTwice(line, f.prefix, f.starts))) || (f.suffix && line.endsWith(f.suffix));
      if (meant && !f.pattern.test(line) && !formats.some(other => other.pattern.test(line))) {
        if (!found.some(x => x.line === line)) found.push({ format: f.text, line });
        break;
      }
    }
  }
  return found;
}

/**
 * The format's start right after the start of another line the request gives: `deleted would
 * delete a.log`, where a new line was passed to code that already prints `deleted ` before it
 * (round 13's js-cli-flag). Not prose or help text that happens to contain the words.
 */
function prefixedTwice(line: string, prefix: string, starts: readonly string[]): boolean {
  const at = line.indexOf(` ${prefix} `);
  return at > 0 && starts.includes(line.slice(0, at).trim());
}

/** The formats some line of the output fits exactly. */
export function formatsSeen(formats: readonly LineFormat[], output: string): string[] {
  const lines = output.split(/\r?\n/).map(l => l.trimEnd());
  return formats.filter(f => lines.some(line => f.pattern.test(line))).map(f => f.text);
}

/**
 * For the review: line formats the request gives that no command in the task has printed. In round
 * 13, js-cli-flag ran its normal cleanup before each dry run, so the dry run found nothing to delete,
 * printed only `0 files would be deleted`, and its `would delete <path>` lines, built wrong, were
 * never seen.
 */
export function unseenFormatsFinding(unseen: readonly string[]): string | undefined {
  if (unseen.length === 0) return undefined;
  const list = unseen.map(f => `\`${f}\``).join(", ");
  return `The request says the output has lines like ${list}, and no command you ran in this task printed ${unseen.length === 1 ? "such a line" : "lines like these"}. Run the program on input it will act on (set that input up again first if an earlier run used it up), and check each line it prints against the request, character for character.`;
}

/**
 * Said when a command prints lines in a format the request gives, but not exactly. In round 11,
 * `js-cli-flag` printed `would delete would delete old.txt` four times while testing its own
 * change and reported it as working: the request says `would delete <path>`.
 */
export function formatMismatchNote(mismatches: ReadonlyArray<{ format: string; line: string }>): string {
  const listed = mismatches.slice(0, 4).map(m => `- \`${m.line}\` does not fit \`${m.format}\``).join("\n");
  return `COMU compared this output with the line formats the request gives. These lines start or end like one of them but do not fit it:\n${listed}\nFind where each such line is built and make it exactly what the request says.`;
}

/** The one error most failing tests stopped on, when there is one: three tests or more, and most of them. */
export function sharedError(outcome: TestOutcome): { message: string; count: number } | undefined {
  const counts = new Map<string, number>();
  for (const message of Object.values(outcome.errors ?? {})) counts.set(message, (counts.get(message) ?? 0) + 1);
  let top: { message: string; count: number } | undefined;
  for (const [message, count] of counts) if (!top || count > top.count) top = { message, count };
  if (!top || top.count < 3 || top.count < outcome.failed.length * 0.6) return undefined;
  return top;
}

/**
 * Said when most failing tests stop on the same error, which is not an assertion. In round 12,
 * `js-lru`'s own test file called node:test's helpers wrongly (`assert is not a function`, then
 * `t.equal is not a function`); twenty tests failed on it for ten runs while the model changed
 * the code under test.
 */
export function sharedErrorNote(shared: { message: string; count: number }, failed: number): string {
  return `${shared.count} of the ${failed} failing tests stop on the same error: \`${shared.message}\`. One cause breaks them all, so it is not in each test's own logic: look at what they share, such as how the test file imports and calls its test and assertion functions, or how the code under test is loaded, and fix that first.`;
}

/**
 * A node test file whose assertions run at its top level, outside test() calls: node reports the
 * file as the one test, failed on an assertion. Each run then shows only the first failing check.
 * In round 13, js-lru's own test file was like this, and it took fifteen runs to see its failures
 * one at a time. Returns the file.
 */
export function topLevelAssertionFile(outcome: TestOutcome, output: string): string | undefined {
  if (outcome.failed.length !== 1 || outcome.passed.length > 0) return undefined;
  const file = outcome.failed[0];
  if (!/\.[cm]?[jt]sx?$/.test(file) || !isTestPath(file)) return undefined;
  // The file's own output, which node passes on as comments: an assertion thrown at the top level.
  return /^# (node:internal\/modules\/run_main|\s*triggerUncaughtException)/m.test(output) && /^# AssertionError/m.test(output) ? file : undefined;
}

export function topLevelAssertionNote(file: string): string {
  return `\`${file}\` stopped at its first failing assertion: its checks run at the top level of the file, not inside test() calls, so each run shows only the first failure and nothing after it. Put each check in its own \`test("what it checks", () => { ... })\` from node:test, so that one run names every check that fails.`;
}

/** A file people run as a program: a Python `__main__` block, or a script with a shebang or that reads its arguments. */
export function isEntryPoint(path: string, content: string): boolean {
  if (isTestPath(path)) return false;
  if (/\.py$/.test(path)) return /^if\s+__name__\s*==\s*["']__main__["']\s*:/m.test(content) || /(^|\/)__main__\.py$/.test(path);
  if (/\.[cm]?[jt]s$/.test(path)) return content.startsWith("#!") || /\bprocess\.argv\b/.test(content);
  return false;
}

/** Commands that look at a file without running it. */
const VIEWERS = new Set(["cat", "head", "tail", "less", "more", "grep", "rg", "sed", "awk", "git", "ls", "wc", "diff", "file", "stat", "echo", "printf", "chmod", "cp", "mv", "rm", "touch", "find", "vi", "vim", "nano", "code"]);

/** How a command could name an entry point: its path, and for Python the module `-m` takes. */
function entryPointPatterns(path: string): { inRequest: RegExp; inCommand: RegExp; inTest: RegExp } {
  const p = path.split("\\").join("/").replace(/^\.\//, "");
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const base = p.split("/").pop() ?? p;
  const names = [esc(p)];
  // A file below the folder a command ran in is named by a shorter path: `node cli.js` from src/.
  if (base !== p) names.push(`(?<![\\w./-])${esc(base)}`);
  if (/\.py$/.test(p)) {
    const module = p.replace(/\.py$/, "").replace(/\/__main__$/, "").split("/").join(".");
    names.push(`-m\\s+${esc(module)}(?![\\w.])`);
    // A test may run it as `[sys.executable, "-m", "app.server"]`, or import it and call its main.
    const inTest = new RegExp(`${names.slice(0, 2).join("|")}|(?<![\\w.])${esc(module)}(?![\\w.])`);
    return { inRequest: new RegExp(`${esc(p)}|${esc(module)}(?![\\w.])`), inCommand: new RegExp(names.join("|")), inTest };
  }
  const inCommand = new RegExp(`(${names.join("|")})(?![\\w-])`);
  return { inRequest: new RegExp(`${esc(p)}|(?<![\\w./-])${esc(base)}(?![\\w-])`), inCommand, inTest: inCommand };
}

/**
 * For the review: programs the request names that the model changed and never ran afterwards. A
 * command counts when the file was as it is now while it ran and the command names it, or runs a
 * test file of the task's that names it (a test that runs the program). In the held-out
 * `py-config`, `app/server.py` handed `load_config` its `--set` values without the `--set`s, so the
 * options were ignored; the model's own tests called `load_config` directly and never ran the
 * server.
 */
export function unrunEntryPoints(
  request: string,
  changed: ReadonlyArray<{ path: string; content: string }>,
  commands: ReadonlyArray<{ command: string; contents: ReadonlyMap<string, string | undefined> }>
): string[] {
  const findings: string[] = [];
  for (const file of changed) {
    if (!isEntryPoint(file.path, file.content)) continue;
    const { inRequest, inCommand, inTest } = entryPointPatterns(file.path);
    if (!inRequest.test(request)) continue;
    const ran = commands.some(({ command, contents }) => {
      if (contents.get(file.path) !== file.content) return false;
      // Each part of a compound command on its own: `cd x && node cli.js`, but not `cat cli.js`.
      for (const part of command.split(/&&|\|\||[;|\n]/)) {
        const words = part.trim().split(/\s+/).filter(w => !/^\w+=/.test(w));
        if (words.length === 0 || VIEWERS.has(words[0].split("/").pop() ?? "")) continue;
        if (inCommand.test(part)) return true;
        // A test run, with a test file of the task's that names the program.
        if (/\b(test|pytest|unittest|jest|vitest|mocha)\b/.test(part)) {
          for (const [path, content] of contents) if (content && isTestPath(path) && inTest.test(content)) return true;
        }
      }
      return false;
    });
    if (ran) continue;
    const how = /\.py$/.test(file.path) ? "it has a `__main__` block" : "it is run from the command line";
    findings.push(
      `\`${file.path}\` is a program (${how}) that the request names, and no command has run it since you last changed it. Your tests of the code it calls do not show it calling that code the right way. Run it as the request describes, with the options and input the request names, and check that what it prints shows each change working.`
    );
  }
  return findings;
}

/** Names the request gives a default for: `` `sleep` (default: a setTimeout-based function) ``. */
export function namesWithDefaults(request: string): string[] {
  const names = new Set<string>();
  const text = request.replace(/```[\s\S]*?```/g, " ");
  for (const m of text.matchAll(/`([A-Za-z_$][\w$]*)`([^`\n]{0,40})/g)) {
    if (/\bdefaults?\b/i.test(m[2])) names.add(m[1]);
  }
  return [...names];
}

/**
 * Defaults the request describes, written as functions that ignore what they are given. A model
 * that tests with fakes for every option writes a placeholder for the real default and never runs
 * it. In the held-out js-retry, the request said `sleep` defaults to "a setTimeout-based function";
 * the code had `sleep = (ms) => Promise.resolve()`, so no retry ever waited, and every test passed
 * because each one passed its own sleep.
 */
export function stubDefaultFindings(request: string, path: string, before: string, after: string): string[] {
  if (!/\.[cm]?[jt]sx?$/.test(path) || isTestPath(path)) return [];
  const names = namesWithDefaults(request);
  if (names.length === 0) return [];
  const old = new Set(before.split("\n").map(l => l.trim()));
  const findings: string[] = [];
  for (const name of names) {
    const esc = name.replace(/\$/g, "\\$");
    const header = new RegExp(`(?<![\\w$.])${esc}\\s*=\\s*(?:async\\s*)?(?:(?:\\(([^()]*)\\)|([A-Za-z_$][\\w$]*))\\s*=>|function\\s*[\\w$]*\\s*\\(([^()]*)\\)\\s*(?=\\{))\\s*`, "g");
    for (const m of after.matchAll(header)) {
      const lineStart = after.lastIndexOf("\n", m.index!) + 1;
      const lineEnd = after.indexOf("\n", m.index!);
      const line = after.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
      if (old.has(line.trim())) continue;
      const body = functionBody(after, m.index! + m[0].length);
      if (body === undefined) continue;
      const declared = (m[1] ?? m[2] ?? m[3] ?? "")
        .split(",")
        .map(p => p.replace(/=.*$/, "").replace(/[{}[\]\s.]/g, ""))
        .filter(p => /^[A-Za-z_$][\w$]*$/.test(p));
      if (declared.length === 0 || /\barguments\b/.test(body)) continue;
      if (declared.some(p => new RegExp(`(?<![\\w$])${p.replace(/\$/g, "\\$")}(?![\\w$])`).test(body))) continue;
      const shown = `${m[0].slice(m[0].indexOf("=") + 1)}${body}`.replace(/\s+/g, " ").trim();
      const lineNo = after.slice(0, m.index!).split("\n").length;
      findings.push(
        `${path}:${lineNo} gives \`${name}\` the default \`${shown.length > 80 ? `${shown.slice(0, 80)}…` : shown}\`, which never uses ${declared.map(p => `\`${p}\``).join(" or ")}: it does nothing with what it is given. The request says what \`${name}\`'s default is; make it do that, and check it once without passing \`${name}\` (a test that always passes its own \`${name}\` never runs the default).`
      );
    }
  }
  return findings;
}

/** A function's body from where it starts: a block to its closing brace, or an expression to the first `,` `;` or closer outside brackets. */
function functionBody(text: string, from: number): string | undefined {
  let depth = 0;
  let quote = "";
  const block = text[from] === "{";
  for (let i = from; i < text.length && i < from + 4000; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) return block ? undefined : text.slice(from, i);
      depth--;
      if (block && depth === 0) return text.slice(from, i + 1);
    } else if (!block && depth === 0 && (c === "," || c === ";" || c === "\n")) return text.slice(from, i);
  }
  return block ? undefined : text.slice(from);
}

/** The ways a file says "run this when I am the program": each one's lines, found by its pattern. */
const ENTRY_GUARDS: ReadonlyArray<{ pattern: RegExp; shown: string }> = [
  { pattern: /^if\s+__name__\s*==\s*["']__main__["']\s*:/m, shown: 'if __name__ == "__main__":' },
  { pattern: /^if\s*\(\s*require\.main\s*===?\s*module\s*\)/m, shown: "if (require.main === module)" },
  { pattern: /^if\s*\(\s*import\.meta\.(?:url|main|filename)\b[^\n]*\)/m, shown: "the `import.meta` check" }
];

/** A call at the top level of a file: `main()`, `sys.exit(main())`, `await main();`, `main().catch(…)`. */
const TOP_LEVEL_CALL = /^(?:await\s+|sys\.exit\(|process\.exit\(|raise\s+SystemExit\()?[A-Za-z_$][\w$.]*\([^\n]*\)[^\n]*$/m;

/**
 * A program's entry point that an edit took away: the `if __name__ == "__main__":` block, a
 * `require.main` or `import.meta` check, or the top-level call in a `__main__.py` or a script with
 * a `#!` line. Without it the program runs, prints nothing and exits 0, which no error points at.
 * In fresh2's py-logsum the model's edit to `logsum/__main__.py` replaced the file's last lines,
 * `if __name__ == "__main__": sys.exit(main())` among them; `python -m logsum` then printed nothing,
 * and the model spent its last sixty calls looking for why.
 */
export function lostEntryPointFindings(path: string, before: string, after: string): string[] {
  if (!before || isTestPath(path) || !/\.(py|[cm]?[jt]sx?)$/.test(path)) return [];
  const lost: string[] = [];
  for (const guard of ENTRY_GUARDS) {
    if (guard.pattern.test(before) && !guard.pattern.test(after)) lost.push(`its \`${guard.shown.replace(/`/g, "")}\` block`);
  }
  const script = /(^|\/)__main__\.py$/.test(path) || before.startsWith("#!");
  if (lost.length === 0 && script && TOP_LEVEL_CALL.test(before) && !TOP_LEVEL_CALL.test(after)) {
    lost.push(`its top-level \`${before.match(TOP_LEVEL_CALL)![0].trim()}\``);
  }
  return lost.map(
    what =>
      `${path} has lost ${what}, which was there before your changes: run as a program, it now does nothing and prints nothing. Put it back, unless the request asks for it to go.`
  );
}

/** Changes to one code file with no test run between them, after which the model is told to test. */
export const UNTESTED_CHANGES_NOTE_AT = 5;

/** Whether the request forbids changing the tests. */
export function testsAreFixed(request: string): boolean {
  return /\b(do not|don't|must not|never|without) (change|changing|modify|modifying|edit|editing|touch|touching) (the |any )?(existing )?tests?\b/i.test(request);
}

/**
 * Said when the model keeps changing a file and checks it only with one-off commands. Each print
 * shows a case or two, and nothing compares one version with the next, so a change that fixes one
 * case and breaks two goes unseen. In the held-out py-csv, the model rewrote its parser about forty
 * times in twelve minutes, checking each version with `python3 -c "print(parse(...))"`, and never
 * wrote the tests the request asked for; with tests, COMU would have named each case a rewrite
 * broke (regressionNote).
 */
export function untestedChangesNote(path: string, changes: number, request: string): string {
  const where = testsAreFixed(request)
    ? "in a new test file of their own (the request says not to change the existing tests)"
    : "in the project's tests";
  return `You have changed \`${path}\` ${changes} times since the last test run, checking it with one-off commands. A one-off command shows a case or two, and nothing compares one version with the next, so a change that fixes one case and breaks another goes unseen. Write the request's cases as tests now, ${where}, one test per case with the exact result the request gives, and run them after every change: COMU compares each test run with the ones before and names any test a change broke. Then change the code one piece at a time, keeping what already passes, instead of rewriting the whole file.`;
}

/** Functions the request names in backticks: `next_billing_date`, `withRetry(transport, options)`, `cache.get`. */
export function requestedNames(request: string): string[] {
  const names = new Set<string>();
  const text = request.replace(/```[\s\S]*?```/g, " ");
  for (const m of text.matchAll(/`([^`\n]+)`/g)) {
    const name = m[1].trim().match(/^(?:[A-Za-z_$][\w$]*\.)*([A-Za-z_$][\w$]*)(?:\(.*\))?$/)?.[1];
    if (name && name.length > 2) names.add(name);
  }
  return [...names];
}

/** A Python function's definition, from `def` to the last line indented under it. */
function pythonDefinition(text: string, name: string): string | undefined {
  const m = new RegExp(`^([ \\t]*)(?:async\\s+)?def\\s+${name}\\s*\\(`, "m").exec(text);
  if (!m) return undefined;
  const indent = m[1].length;
  const lines = text.slice(m.index).split("\n");
  const kept = [lines[0]];
  for (const line of lines.slice(1)) {
    const trimmed = line.trimStart();
    if (trimmed && line.length - trimmed.length <= indent && !/^[)\]#]/.test(trimmed)) break;
    kept.push(line);
  }
  return kept.join("\n").trimEnd();
}

/** A JavaScript or TypeScript function's definition: `function name(…) {…}`, `name = (…) => …`, or a method `name(…) {…}`. */
function scriptDefinition(text: string, name: string): string | undefined {
  const esc = name.replace(/\$/g, "\\$");
  const heads = [
    new RegExp(`function\\s*\\*?\\s*${esc}\\s*\\(`),
    new RegExp(`(?<![\\w$.])${esc}\\s*[=:]\\s*(?:async\\s*)?function\\s*\\*?\\s*[\\w$]*\\s*\\(`),
    new RegExp(`(?<![\\w$.])${esc}\\s*[=:]\\s*(?:async\\s*)?\\(`),
    new RegExp(`(?<![\\w$.])${esc}\\s*[=:]\\s*(?:async\\s*)?[A-Za-z_$][\\w$]*\\s*=>`),
    new RegExp(`^[ \\t]*(?:(?:public|private|protected|static|async|override)\\s+)*${esc}\\s*(?:<[^>()]*>)?\\(`, "m")
  ];
  for (const head of heads) {
    const m = head.exec(text);
    if (!m) continue;
    let i = m.index + m[0].length;
    let arrow = m[0].endsWith("=>");
    if (!arrow) {
      const params = functionBody(text, i);
      if (params === undefined) continue;
      i += params.length + 1;
      const rest = text.slice(i).match(/^\s*(?::\s*[^={;]+)?\s*(=>)?\s*/)!;
      arrow = rest[1] !== undefined;
      i += rest[0].length;
    } else {
      i += text.slice(i).match(/^\s*/)![0].length;
    }
    if (text[i] !== "{" && !arrow) continue;
    const body = functionBody(text, i);
    if (body === undefined) continue;
    return text.slice(m.index, i) + body;
  }
  return undefined;
}

/** The definition of `name` in a code file, or undefined when the file does not define it. */
export function definitionOf(path: string, text: string, name: string): string | undefined {
  if (/\.py$/.test(path)) return pythonDefinition(text, name);
  if (/\.[cm]?[jt]sx?$/.test(path)) return scriptDefinition(text, name);
  return undefined;
}

/** Functions the request names that a change to a code file (not a test) added or rewrote, and whether each is new. */
export function changedRequestedFunctions(request: string, path: string, before: string, after: string): Array<{ name: string; added: boolean }> {
  if (isTestPath(path)) return [];
  const changed: Array<{ name: string; added: boolean }> = [];
  for (const name of requestedNames(request)) {
    const now = definitionOf(path, after, name);
    if (now === undefined) continue;
    const was = definitionOf(path, before, name);
    if (was !== now) changed.push({ name, added: was === undefined });
  }
  return changed;
}

/**
 * Said in the review of a function the request names, which the change added or rewrote, when the
 * project has tests and none of them calls it. A model that checks with prints reads what the code
 * returns and takes it for right. In the held-out py-dates, the request said `next_billing_date`
 * must give the same dates as the schedule; the model added "if the date is today, take the next
 * one", printed the result, and handed it over. The project's two tests never called the function,
 * and the model added none.
 */
export function untestedFunctionFinding(path: string, name: string, added: boolean, request: string): string {
  const where = testsAreFixed(request) ? "in a new test file of its own (the request says not to change the existing tests)" : "with the project's tests";
  return `The request names \`${name}\`, and your change ${added ? "added it to" : "rewrote it in"} \`${path}\`, but no test calls it: the project's tests do not, and you added none. A print shows what it returns, not whether that is right. Add a test ${where} that calls \`${name}\` on the request's own examples and the edge cases the request names, with each expected value taken from the request's words, not from what the code returns now. Run it; if it fails, fix the code, not the expected value.`;
}

/**
 * `parseInt` added to a script file when the request says a value must be a whole number. It reads
 * the digits at the start and drops the rest, so text that is not a whole number gets through as
 * one. In the held-out js-retry, a `retry-after` of "1.5" was to be ignored as not a whole number
 * of seconds; `parseInt("1.5")` made it 1, and the retry waited one second.
 */
export function lenientParseFindings(request: string, path: string, before: string, after: string): string[] {
  if (!/\.[cm]?[jt]sx?$/.test(path) || isTestPath(path)) return [];
  if (!/\b(whole numbers?|integers?)\b/i.test(request)) return [];
  const old = new Set(before.split("\n").map(l => l.trim()));
  const lines = after.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (old.has(line.trim()) || !/(?<![\w$])(?:Number\.)?parseInt\s*\(/.test(line)) continue;
    const shown = line.trim().length > 80 ? `${line.trim().slice(0, 80)}…` : line.trim();
    return [
      `${path}:${i + 1} reads a number with \`parseInt\` (\`${shown}\`), which takes the digits at the start and drops the rest: \`parseInt("1.5")\` is 1 and \`parseInt("10s")\` is 10. The request says the value must be a whole number, so text like that must not pass as one. Check the whole text first (\`/^\\d+$/.test(text.trim())\`) and treat anything else as the request says; then try it on "1.5".`
    ];
  }
  return [];
}

/** Exact text the request gives in backticks: words with spaces, not code, a command, an option or a line format. */
export function requestedTexts(request: string): string[] {
  const texts = new Set<string>();
  const prose = request.replace(/```[\s\S]*?```/g, " ");
  for (const m of prose.matchAll(/`([^`\n]+)`/g)) {
    const t = m[1];
    if (!/ /.test(t) || t.trim().length < 6 || /[<>=(){};[\]]/.test(t) || /^--?[a-z]/.test(t) || COMMAND_START.test(t) || /^(cd|git|ls|cat) /.test(t) || /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) \//.test(t)) continue;
    texts.add(t);
  }
  return [...texts];
}

/**
 * Exact text the request gives that the changed code writes in a string, when the project has
 * tests and none of them contains it. A test that checks only that something is thrown, or only part
 * of the output, passes whatever the text and whichever case produces it. In the second held-out
 * run, `js-emitter` was to throw an `Error` with the message `Unhandled error event` when the first
 * argument is not an `Error`; the code threw the argument itself, and its tests checked
 * `assert.throws(fn, Error)` with no argument and with an `Error`, never with anything else.
 */
export function untestedTextFindings(request: string, files: ReadonlyArray<{ path: string; content: string }>, testTexts: readonly string[]): string[] {
  const findings: string[] = [];
  for (const text of requestedTexts(request)) {
    if (testTexts.some(t => t.includes(text))) continue;
    const file = files.find(
      f => !isTestPath(f.path) && f.content.split("\n").some(line => {
        const at = line.indexOf(text);
        return at > 0 && /["'`]/.test(line.slice(0, at));
      })
    );
    if (!file) continue;
    findings.push(
      `The request gives the exact text \`${text}\`, and \`${file.path}\` writes it, but no test checks for it. A test that checks only that something is thrown, or only part of the output, passes whatever the text is and whichever case produces it. Add a test for each case the request says produces it, and for each case it says produces something else, checking the exact text.`
    );
    if (findings.length === 3) break;
  }
  return findings;
}

/**
 * A test command with the pipes that cut its output short (`| tail -5`, `| head -40`) taken off its
 * end, for a run COMU reads itself: the test names it needs are in the lines those pipes drop. The
 * first fresh run's py-logsum ended its testing with `pytest -v 2>&1 | tail -5`.
 */
export function fullOutputCommand(command: string): string {
  let out = command;
  for (;;) {
    const next = out.replace(/\s*\|\s*(tail|head)(\s+(-n\s*|-c\s*|--lines=)?[+-]?\d+)?\s*$/, "");
    if (next === out) return out;
    out = next;
  }
}

/** Whether the request reports something broken, so that a test written for it should fail on the code as it was. */
export function reportsBugs(request: string): boolean {
  return /\b(bugs?|crash(es|ed|ing)?|broken|reported|regressions?|does not work|doesn't work|(is|are|comes?) (out )?wrong)\b/i.test(request);
}

/** The text a test is found by in its file: a unittest or pytest id's function name, or the title as written. */
export function testKey(name: string): string {
  const unittest = name.match(/^(\w+) \([\w.]+\)$/);
  if (unittest) return unittest[1];
  const pytest = name.match(/::(\w+)(?:\[.*\])?$/);
  if (pytest) return pytest[1];
  return name.replace(/^.* > /, "").trim();
}

/** Tests in `names` that a test file changed in the task has now and did not have before. */
export function addedTests(names: readonly string[], testFiles: ReadonlyArray<{ before: string; after: string }>): string[] {
  return names.filter(name => {
    const key = testKey(name);
    return key.length > 2 && testFiles.some(f => f.after.includes(key) && !f.before.includes(key));
  });
}

/**
 * Said when tests the model added for a reported problem pass on the code as it was. Such a test
 * does not set up what the report describes, so it passes whether the problem is fixed or not. In
 * the second held-out run, `js-ndjson` was to decode characters split across chunks; the model's
 * test wrote each character in one chunk, passed on the old code too, and the fix it approved did
 * not handle a split character.
 */
export function passesOnOldCodeFinding(command: string, tests: readonly string[]): string {
  const shown = tests.slice(0, 8).map(t => `\`${t}\``).join(", ");
  const more = tests.length > 8 ? ` and ${tests.length - 8} more` : "";
  return `COMU ran \`${command}\` on a copy of the project with your changes to the code taken out and your tests kept. These tests you added passed there too: ${shown}${more}. A test that passes on the code as it was does not show a reported problem fixed. For each, find the problem in the request it is meant to show and make the test set it up exactly as the request describes (the input, the order, how and in what pieces it arrives); check that it fails on the old code and passes on yours. A test of behaviour that was already right can stay, but each reported problem needs one that fails on the old code.`;
}
