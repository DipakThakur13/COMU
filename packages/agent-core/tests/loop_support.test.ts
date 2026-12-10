import { describe, it, expect } from "vitest";
import { CORE_TOOLS, REPEAT_NOTE, callKey, checksFailedMessage, finishCall, offeredToolNames, planFromModel, planFinished, forbiddenEffects, callArguments, addedCalls, declaredParameters, extraArgumentFinding, repeatCount, reviewMessage, interfaceFindings, asksForSameResults, asksForSpeed, speedFindings, renamedNames, renameLeftoverFinding, addedParameters, callPasses, unpassedParameterFinding, testOutcome, regressedTests, regressionNote, TestRunHistory, stuckTestsNote, STUCK_TEST_RUNS, lineFormats, formatMismatches, formatMismatchNote, sharedError, sharedErrorNote, isTestPath, formatsSeen, unseenFormatsFinding, topLevelAssertionFile, topLevelAssertionNote, isEntryPoint, unrunEntryPoints, namesWithDefaults, stubDefaultFindings, testsAreFixed, untestedChangesNote, requestedNames, definitionOf, changedRequestedFunctions, untestedFunctionFinding, lenientParseFindings, requestedTexts, untestedTextFindings, reportsBugs, addedTests, passesOnOldCodeFinding, lostEntryPointFindings, requestRequirements, lostCallSuspected, announcesAction, sidedRequirements } from "../src/loop_support.js";
import type { VerificationResult } from "@comu/protocol";

describe("the tools a task is offered", () => {
  it("is the small core set for an ordinary request", () => {
    expect([...offeredToolNames("Fix the pagination bug")].sort()).toEqual([...CORE_TOOLS].sort());
  });

  it("adds the governed git tools when the request is about git", () => {
    const names = offeredToolNames("Fix it and commit the change");
    for (const n of ["git_commit", "git_push", "git_stage_files", "git_create_branch"]) expect(names.has(n)).toBe(true);
    expect(offeredToolNames("Fix the bug").has("git_commit")).toBe(false);
  });

  it("adds workers when the request asks for parallel work", () => {
    expect(offeredToolNames("Use workers in parallel to update each module").has("delegate_subtask")).toBe(true);
    expect(offeredToolNames("Update each module").has("delegate_subtask")).toBe(false);
  });

  it("takes a host's own list instead", () => {
    expect([...offeredToolNames("anything", ["read_file", "web_docs"])]).toEqual(["read_file", "web_docs"]);
  });
});

describe("the model's plan", () => {
  it("becomes a plan the interface can show, versioned as it changes", () => {
    const first = planFromModel("t1", "Add a limiter", { steps: [{ step: "Find the route", status: "in_progress" }, { step: "Add it", status: "pending" }] });
    expect(typeof first).toBe("object");
    if (typeof first === "string") return;
    expect(first.steps.map(s => [s.title, s.status])).toEqual([["Find the route", "RUNNING"], ["Add it", "PENDING"]]);
    expect(first.version).toBe(1);
    const second = planFromModel("t1", "Add a limiter", { steps: [{ step: "Find the route", status: "completed" }, { step: "Add it", status: "completed" }] }, first);
    if (typeof second === "string") throw new Error(second);
    expect(second.version).toBe(2);
    expect(second.planId).toBe(first.planId);
    expect(second.status).toBe("COMPLETED");
  });

  it("refuses a call that is not a plan, saying why", () => {
    expect(planFromModel("t", "g", {})).toMatch(/needs steps/);
    expect(planFromModel("t", "g", { steps: [{ step: "", status: "pending" }] })).toMatch(/step 1 has no text/);
  });

  it("is finished when the last readable plan an answer gives, or the current one, has every step done", () => {
    const plan = (...statuses: string[]) => planFromModel("t", "g", { steps: statuses.map((status, i) => ({ step: `Step ${i + 1}`, status })) }) as any;
    const done = plan("completed", "completed");
    const open = plan("completed", "in_progress");
    expect(planFinished([done], undefined)).toBe(done);
    expect(planFinished([done, open], undefined)).toBeUndefined();
    expect(planFinished([open, done], undefined)).toBe(done);
    // A call that cannot be read leaves the plan as it was.
    expect(planFinished(["update_plan needs steps"], done)).toBe(done);
    expect(planFinished(["update_plan needs steps"], open)).toBeUndefined();
    expect(planFinished([], undefined)).toBeUndefined();
  });
});

describe("handing a failed check back to the model", () => {
  const result: VerificationResult = {
    verificationId: "v",
    taskId: "t",
    status: "FAILED",
    summary: "1 failed",
    durationMs: 1,
    timestamp: "",
    checks: [
      { id: "c1", name: "Test Suite", required: true, status: "FAILED", command: "npm test", exitCode: 1, details: "AssertionError: expected 3 to equal 2" },
      { id: "c2", name: "Typecheck", required: false, status: "PASSED" }
    ]
  };

  it("names the check, its command and its output, and says what to do", () => {
    const text = checksFailedMessage(result, undefined, 1, 3);
    expect(text).toMatch(/COMU ran the project's checks on your change and one failed/);
    expect(text).toContain("Test Suite (`npm test`), exit code 1:");
    expect(text).toContain("AssertionError: expected 3 to equal 2");
    expect(text).toMatch(/Find the cause and fix it/);
    expect(text).toContain("(Round 1 of 3.)");
    expect(text).not.toContain("Typecheck");
  });

  it("says so when nothing was changed", () => {
    const text = checksFailedMessage(result, undefined, 1, 3, true);
    expect(text).toMatch(/^You have not changed any files, and COMU ran the project's checks: one failed\./);
    expect(text).toContain("AssertionError: expected 3 to equal 2");
  });

  it("keeps the end of a long output", () => {
    const long: VerificationResult = { ...result, checks: [{ ...result.checks[0], details: `${"x".repeat(9000)}THE END` }] };
    const text = checksFailedMessage(long, undefined, 2, 3);
    expect(text).toContain("THE END");
    expect(text.length).toBeLessThan(7000);
  });
});

describe("noticing a repeated call", () => {
  it("counts the same call made in a row, and only in a row", () => {
    const a = callKey("read_file", { path: "a" });
    const b = callKey("read_file", { path: "b" });
    expect(repeatCount([a, a, a])).toBe(3);
    expect(repeatCount([a, b, a])).toBe(1);
    expect(repeatCount([])).toBe(0);
    expect(REPEAT_NOTE).toMatch(/try a different approach/);
  });
});

describe("a model saying it is done the way another harness taught it", () => {
  const none = () => false;
  it("takes finish, attempt_completion and submit as done, with what was said in the call", () => {
    expect(finishCall([{ name: "attempt_completion", arguments: { result: "Fixed the bug." } }], none)).toBe("Fixed the bug.");
    expect(finishCall([{ name: "finish", arguments: {} }], none)).toBe(" ");
    for (const name of ["final", "Final", "finalize", "final_report", "final_answer", "complete_task", "task_complete", "task_done", "submit_result", "end_task", "done"]) {
      expect(finishCall([{ name, arguments: {} }], none)).toBe(" ");
    }
  });

  it("does not take a tool merely named like work as done", () => {
    for (const name of ["finalize_order", "complete_path", "submit_form", "ending", "stop_server", "report"]) {
      expect(finishCall([{ name, arguments: {} }], none)).toBeUndefined();
    }
  });

  it("leaves real tool calls alone, and a registered tool of that name", () => {
    expect(finishCall([{ name: "read_file" }], none)).toBeUndefined();
    expect(finishCall([{ name: "finish" }, { name: "read_file" }], none)).toBeUndefined();
    expect(finishCall([{ name: "submit" }], name => name === "submit")).toBeUndefined();
    expect(finishCall([], none)).toBeUndefined();
  });
});

describe("the review message", () => {
  it("puts the request and every diff in front of the model, and says what to check", () => {
    const text = reviewMessage("Add a --dry-run flag", [
      { path: "bin/cli.js", diff: "--- a/bin/cli.js\n+++ b/bin/cli.js\n-console.log(`deleted ${p}`)\n+console.log(p)\n" }
    ]);
    expect(text).toContain("<request>\nAdd a --dry-run flag\n</request>");
    expect(text).toContain("+console.log(p)");
    expect(text).toMatch(/Everything the request did not ask to change: is it still exactly as before/);
    expect(text).toMatch(/names, file paths, function signatures, argument shapes and exports exactly as the request gives them/);
    expect(text).toMatch(/reply with your final report .* and no tool calls/);
  });

  it("lists the request a piece at a time, list items whole, and asks for the test that checks each", () => {
    const request = [
      "Invoices are wrong by a cent, e.g. on large amounts. One came out as:",
      "",
      "```",
      "Total: 2284.35",
      "```",
      "",
      "Their rules:",
      "",
      "- Tax is the subtotal times the rate, rounded once. It is not worked out line by line.",
      "- Amounts print with two decimals (`1,234.50`), and zero is never `-0.00`.",
      "  A credit prints with a minus sign.",
      "",
      "Add tests in `test/`."
    ].join("\n");
    expect(requestRequirements(request)).toEqual([
      "Invoices are wrong by a cent, e.g. on large amounts.",
      "One came out as: [the example shown in the request]",
      "Tax is the subtotal times the rate, rounded once. It is not worked out line by line.",
      "Amounts print with two decimals (`1,234.50`), and zero is never `-0.00`. A credit prints with a minus sign.",
      "Add tests in `test/`."
    ]);
    const text = reviewMessage(request, []);
    expect(text).toContain("The request, a piece at a time:\nR1. Invoices are wrong by a cent, e.g. on large amounts.\nR2. One came out as:");
    expect(text).toContain("R4. Amounts print with two decimals (`1,234.50`), and zero is never `-0.00`. A credit prints with a minus sign.");
    expect(text).toMatch(/list each R number with the test that checks it/);
    expect(text).toMatch(/describes what goes wrong now, not something to build/);
  });

  it("names the pieces with a condition or a must-not, so both sides get a test", () => {
    const pieces = [
      "Emitting `\"error\"` when there is no `\"error\"` listener does nothing. It should throw the first argument.",
      "`list` rewrites the file. `list` must never write anything.",
      "Add tests in `test/`.",
      "The result shares no plain object or array with the layers."
    ];
    expect(sidedRequirements(pieces)).toEqual({ conditions: [0], negations: [0, 1, 3] });
    // Words inside code spans are names, not conditions.
    expect(sidedRequirements(["Rename `only_if` to `when_not`."])).toEqual({ conditions: [], negations: [] });
    const text = reviewMessage(pieces.map(p => `- ${p}`).join("\n"), []);
    expect(text).toContain("R1 holds only under a condition (when, unless, only, if): test both sides");
    expect(text).toContain("R1, R2 and R4 say something must not happen");
  });

  it("lists nothing for a request of one sentence", () => {
    expect(reviewMessage("Add a --dry-run flag to the CLI.", [])).not.toContain("a piece at a time");
  });

  it("leaves out what does not fit and names it", () => {
    const big = { path: "big.js", diff: "x".repeat(20_000) };
    const small = { path: "small.js", diff: "+small change" };
    const text = reviewMessage("Do it", [big, small]);
    expect(text).toContain("+small change");
    expect(text).not.toContain("x".repeat(100));
    expect(text).toContain("Not shown, to keep this short; read them yourself: big.js.");
  });
});

describe("interface findings in the review", () => {
  const ask = "Implement `src/lru.js` exporting a class `LRUCache` (ES module), and write tests for it.";

  it("names a class the request asks for that is exported only as the default", () => {
    const findings = interfaceFindings(ask, [{ path: "src/lru.js", content: "export default class LRUCache {\n  constructor() {}\n}\n" }]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatch(/src\/lru\.js exports `LRUCache` only as its default/);
    expect(findings[0]).toMatch(/import \{ LRUCache \} from "\.\/src\/lru\.js"/);
    // The same through a trailing default export of a declared class.
    expect(interfaceFindings(ask, [{ path: "src/lru.js", content: "class LRUCache {}\nexport default LRUCache;\n" }])).toHaveLength(1);
  });

  it("is quiet when the name is exported by name too, when the request asks for a default, or names something else", () => {
    const quiet = (request: string, content: string, path = "src/lru.js") => expect(interfaceFindings(request, [{ path, content }])).toEqual([]);
    quiet(ask, "export class LRUCache {}\nexport default LRUCache;\n");
    quiet(ask, "class LRUCache {}\nexport { LRUCache };\nexport default LRUCache;\n");
    quiet(ask, "class LRUCache {}\nexport { Other, LRUCache as LRUCache };\nexport default LRUCache;\n");
    quiet("Add `src/lru.js` with a default export `LRUCache`.", "export default class LRUCache {}\n");
    quiet(ask, "export default class Cache {}\n");
    quiet(ask, "export default class LRUCache {}\n", "src/lru.py");
    // A name that only contains the requested one is not it.
    quiet("Export a function `parse`.", "export default function parseAll() {}\n");
  });

  it("puts what it found into the review message", () => {
    const text = reviewMessage(ask, [{ path: "src/lru.js", diff: "+export default class LRUCache {}" }], ["src/lru.js exports `LRUCache` only as its default"]);
    expect(text).toMatch(/COMU checked the change against the request and found:\n- src\/lru\.js exports `LRUCache` only as its default\nFix these first\./);
  });
});

describe("options-object findings in the review", () => {
  const slug = "Make `slugify` (src/text.js) better: an optional second argument `{ maxLength }` cuts the slug.";

  it("names a plain parameter the request gives inside an options object", () => {
    const findings = interfaceFindings(slug, [{ path: "src/text.js", content: "export function slugify(title, maxLength) {\n  return title;\n}\n" }]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatch(/src\/text\.js: slugify\(…\) takes `maxLength` as a plain parameter/);
    expect(findings[0]).toMatch(/slugify\(…, \{ maxLength: … \}\)/);
    // Arrow functions and TypeScript annotations too.
    expect(interfaceFindings(slug, [{ path: "src/text.ts", content: "export const slugify = (title: string, maxLength?: number) => title;\n" }])).toHaveLength(1);
  });

  it("checks a constructor the request calls with new", () => {
    const lru = "Implement `src/lru.js` exporting a class `LRUCache`: `new LRUCache({ max, ttlMs, now })`; `set(key, value, { ttlMs } = {})`.";
    const content = "export class LRUCache {\n  constructor(max, ttlMs, now = Date.now) {}\n  set(key, value, { ttlMs } = {}) { return this; }\n}\n";
    const findings = interfaceFindings(lru, [{ path: "src/lru.js", content }]);
    expect(findings.map(f => f.match(/takes `(\w+)`/)?.[1])).toEqual(["max", "ttlMs", "now"]);
    expect(findings[0]).toMatch(/new LRUCache\(…\) takes `max`/);
  });

  it("is quiet for an options object taken as one, and for helpers the request does not name", () => {
    const quiet = (content: string) => expect(interfaceFindings(slug, [{ path: "src/text.js", content }])).toEqual([]);
    quiet("export function slugify(title, { maxLength } = {}) {}\n");
    quiet("export function slugify(title, options = {}) { const { maxLength } = options; }\n");
    quiet("function cut(slug, maxLength) {}\nexport function slugify(title, { maxLength } = {}) { return cut(title, maxLength); }\n");
    expect(interfaceFindings("Add a `slugify(title, maxLength)` function.", [{ path: "src/text.js", content: "export function slugify(title, maxLength) {}\n" }])).toEqual([]);
  });
});

describe("a request for the same results", () => {
  it("is recognised, and the review asks for old against new on generated inputs", () => {
    const perf = "dedupe.py is far too slow. Make `find_duplicates` fast without changing their results in any way.";
    expect(asksForSameResults(perf)).toBe(true);
    expect(asksForSameResults("Speed it up; the output must stay the same.")).toBe(true);
    expect(asksForSameResults("Clean this up, behaviour should remain unchanged.")).toBe(true);
    expect(asksForSameResults("Add a --dry-run flag.")).toBe(false);
    // Rounds 11 and 12's js-cli-flag: the normal run lost its `deleted ` prefix, and nothing compared it with the original.
    expect(asksForSameResults("Add a `--dry-run` option. Without the flag, behaviour is unchanged.")).toBe(true);
    expect(asksForSameResults("Keep `excerpt` working as it does now, and add tests.")).toBe(true);
    expect(asksForSameResults("Fix the bug where results are wrong.")).toBe(false);
    const text = reviewMessage(perf, [{ path: "dedupe.py", diff: "-a\n+b" }]);
    expect(text).toMatch(/5\. The request asks for the same results as before/);
    expect(text).toMatch(/git show HEAD:<path>/);
    expect(reviewMessage("Add a --dry-run flag.", [{ path: "a.js", diff: "+x" }])).not.toMatch(/5\. The request asks/);
  });
});

describe("a request that says what must not happen", () => {
  const flag = "Add a `--dry-run` option to the cleanup CLI (`node bin/cleanup.js <dir> --days N`). With it, nothing is deleted; instead it prints `would delete <path>` for each file that would be removed (same paths and order as the normal `deleted <path>` lines), then a final line `<N> files would be deleted`. Without the flag, behaviour is unchanged.";

  it("has those clauses found, and the review asks for the files to be listed before and after", () => {
    // Round 14's js-cli-flag: the dry run printed the right lines and deleted the files anyway.
    expect(forbiddenEffects(flag)).toEqual(["With it, nothing is deleted"]);
    expect(forbiddenEffects("Add --check. It never writes to disk; it only reports.")).toEqual(["It never writes to disk"]);
    expect(forbiddenEffects("The importer must not modify the source file.")).toEqual(["The importer must not modify the source file"]);
    expect(forbiddenEffects("No files are touched in preview mode.")).toEqual(["No files are touched in preview mode"]);
    expect(forbiddenEffects("Sync only what changed, without uploading the rest again.")).toEqual(["Sync only what changed, without uploading the rest again"]);
    const text = reviewMessage(flag, [{ path: "bin/cleanup.js", diff: "+x" }]);
    expect(text).toContain('The request says what must not happen: "With it, nothing is deleted"');
    expect(text).toMatch(/list it again and compare/);
  });

  it("is not found in requests about results or about which files to edit", () => {
    expect(forbiddenEffects("Make it faster without changing its results.")).toEqual([]);
    expect(forbiddenEffects("Do not change the existing tests.")).toEqual([]);
    expect(forbiddenEffects("Do not change anything else in the file.")).toEqual([]);
    expect(forbiddenEffects("Rename it everywhere. Do not keep the old name as an alias.")).toEqual([]);
    expect(reviewMessage("Fix the bug.", [{ path: "a.js", diff: "+x" }])).not.toMatch(/must not happen/);
  });
});

describe("calls that pass more than the function takes", () => {
  it("reads a call's arguments whole: strings, template literals, callbacks and nested calls", () => {
    const text = "f(a, \"x, y\", `deleted ${p}, ok`, (q) => g(q, 1), { k: [1, 2] })";
    expect(callArguments(text, 2)).toEqual(["a", "\"x, y\"", "`deleted ${p}, ok`", "(q) => g(q, 1)", "{ k: [1, 2] }"]);
    expect(callArguments("f()", 2)).toEqual([]);
    expect(callArguments("f(a, b", 2)).toBeUndefined();
  });

  it("finds plain calls on added lines only, not methods, constructors, definitions or spreads", () => {
    const before = "const n = cleanup(dir, days, log);\n";
    const after = [
      "const n = cleanup(dir, days, log);",
      "const m = cleanup(dir, days, log, dryRun);",
      "obj.cleanup(a, b, c, d);",
      "new Cleaner(a, b);",
      "function helper(a, b) {",
      "  return other(...args);",
      "}",
      "if (ready(x)) run(y, z);"
    ].join("\n");
    expect(addedCalls("bin/cli.js", before, after).map(c => `${c.name}/${c.args.length}@${c.line}`)).toEqual(["cleanup/4@2", "ready/1@8", "run/2@8"]);
    expect(addedCalls("tool.py", before, after)).toEqual([]);
  });

  it("reads the parameters of a file's one definition, and gives up on rest parameters, arguments and look-alikes", () => {
    expect(declaredParameters("export function cleanup(dir, days, onDelete = () => {}) {}", "cleanup")).toEqual(["dir", "days", "onDelete"]);
    expect(declaredParameters("export const f = async (a, { b } = {}) => a;", "f")).toEqual(["a", "{ b }"]);
    expect(declaredParameters("const g = function (x) { return x; };", "g")).toEqual(["x"]);
    expect(declaredParameters("function h(a: string, b?: number): void {}", "h")).toEqual(["a", "b?"]);
    expect(declaredParameters("function g(...xs) {}", "g")).toBeUndefined();
    expect(declaredParameters("function g(a) { return arguments.length; }", "g")).toBeUndefined();
    expect(declaredParameters("const total = (a + b) * 2;", "total")).toBeUndefined();
    expect(declaredParameters("function f(a) {}\nfunction f(a, b) {}", "f")).toBeUndefined();
  });

  it("is a finding only when the call passes more than the definition takes", () => {
    const call = { path: "bin/cleanup.js", name: "cleanup", args: ["options.dir", "options.days", "onDelete", "options.dryRun"], line: 24 };
    expect(extraArgumentFinding(call, "lib/cleanup.js", ["dir", "days", "onDelete"])).toBe(
      "bin/cleanup.js:24 calls cleanup() with 4 arguments, but cleanup in lib/cleanup.js takes 3 (`dir`, `days`, `onDelete`): the 4th argument, `options.dryRun`, is dropped without an error, so passing it changes nothing. Make the function take it and act on it, or stop passing it."
    );
    expect(extraArgumentFinding(call, "lib/cleanup.js", ["dir", "days", "onDelete", "dryRun"])).toBeUndefined();
    expect(extraArgumentFinding({ ...call, args: ["a", "b", "c", "d", "e"] }, "lib/cleanup.js", ["dir", "days", "onDelete"])).toMatch(/arguments 4 to 5 are dropped/);
  });
});

describe("a request for speed", () => {
  const perf = "dedupe.py is far too slow on real data (hundreds of thousands of records). Make `find_duplicates` and `merge_records` fast (roughly linear time) without changing their results in any way.";

  it("is recognised, and the review asks for the code to be timed at two sizes", () => {
    expect(asksForSpeed(perf)).toBe(true);
    expect(asksForSpeed("Optimize the parser.")).toBe(true);
    expect(asksForSpeed("Make the import faster.")).toBe(true);
    expect(asksForSpeed("It must run in O(n) time.")).toBe(true);
    expect(asksForSpeed("Add a --fail-fast flag that makes it fail fast.")).toBe(false);
    expect(asksForSpeed("Add a --dry-run flag.")).toBe(false);
    const text = reviewMessage(perf, [{ path: "dedupe.py", diff: "-a\n+b" }]);
    expect(text).toMatch(/5\. The request asks for the same results as before/);
    expect(text).toMatch(/6\. The request asks for speed\. Time it/);
    expect(reviewMessage("Make the import faster.", [{ path: "a.js", diff: "+x" }])).toMatch(/5\. The request asks for speed/);
  });

  it("finds a lookup in a list the code builds, inside a loop, in Python", () => {
    // Round 6's py-perf rewrite: linear but for the list scan, 31 seconds where 3 were allowed.
    const content = [
      "def find_duplicates(records, key):",
      "    seen = set()",
      "    dups = []",
      "    for r in records:",
      "        v = r[key]",
      "        if v in seen:",
      "            if v not in dups:",
      "                dups.append(v)",
      "        else:",
      "            seen.add(v)",
      "    return dups",
      "",
      "def merge_records(records, key):",
      "    merged = []",
      "    for m in merged:",
      "        pass",
      "    return merged",
      ""
    ].join("\n");
    const findings = speedFindings(perf, [{ path: "dedupe.py", content }]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatch(/^dedupe\.py:7: `if v not in dups:` looks a value up in the list `dups` inside a loop/);
    expect(findings[0]).toMatch(/a set \(or dict\)/);
  });

  it("finds one in a comprehension, and in JavaScript", () => {
    const py = "def f(xs):\n    out = []\n    return [x for x in xs if x not in out]\n";
    expect(speedFindings(perf, [{ path: "f.py", content: py }])).toHaveLength(1);
    const js = "export function uniq(xs) {\n  const out = [];\n  for (const x of xs) {\n    if (!out.includes(x)) out.push(x);\n  }\n  return out;\n}\n";
    const found = speedFindings("Make uniq fast.", [{ path: "src/uniq.js", content: js }]);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/src\/uniq\.js:4: .*`out`.*a Set \(or Map\)/);
  });

  it("is quiet without a loop, for sets, for iterating a list, and when speed was not asked for", () => {
    const quiet = (content: string, path = "a.py", request = perf) => expect(speedFindings(request, [{ path, content }])).toEqual([]);
    quiet("def f(v):\n    out = []\n    return v in out\n");
    quiet("def f(xs):\n    seen = set()\n    for x in xs:\n        if x in seen:\n            pass\n");
    quiet("def f(xs):\n    out = []\n    for x in out:\n        print(x)\n");
    quiet("def f(xs):\n    out = []\n    for x in xs:\n        if x not in out:\n            out.append(x)\n", "a.py", "Add a --dry-run flag.");
    quiet("export function f(xs) {\n  const out = [];\n  return out.includes(1);\n}\n", "a.js");
  });
});

describe("leftovers of a rename", () => {
  it("finds the old names a request renames", () => {
    const req = "Rename the function `calc_total` to `compute_order_total` everywhere in this repository: its definition, every caller and import.";
    expect(renamedNames(req)).toEqual(["calc_total"]);
    expect(renamedNames("Please rename UserStore to AccountStore and rename the method `load` to `fetch`.")).toEqual(["UserStore", "load"]);
    expect(renamedNames("Rename it to something clearer.")).toEqual([]);
    expect(renamedNames("Add a --rename flag.")).toEqual([]);
  });

  it("lists where the old name is still written, names that only contain it included", () => {
    const finding = renameLeftoverFinding("calc_total", [{ path: "tests/test_totals.py", line: 9, preview: "    def test_calc_total(self):" }], false);
    expect(finding).toMatch(/renames `calc_total`, and it is still written in the workspace:/);
    expect(finding).toMatch(/tests\/test_totals\.py:9: def test_calc_total\(self\):/);
    expect(finding).toMatch(/a test called test_calc_total/);
    expect(renameLeftoverFinding("calc_total", [], false)).toBeUndefined();
  });
});

describe("a parameter a change added that no call passes", () => {
  // js-cli-flag, rounds 5 and 9: the flag reached cleanup()'s signature and never its caller.
  const before = "export function cleanup(dir, days, onDelete = () => {}) {\n  return 0;\n}\n";
  const after = "export function cleanup(dir, days, onDelete = () => {}, dryRun = false) {\n  return 0;\n}\n";

  it("finds the parameters appended to a function", () => {
    expect(addedParameters("lib/cleanup.js", before, after)).toEqual([{ name: "cleanup", added: ["dryRun"], from: 3 }]);
    expect(addedParameters("lib/cleanup.js", before, before)).toEqual([]);
    expect(addedParameters("a.py", "def f(a, b):\n    pass\n", "def f(a, b, dry_run=False):\n    pass\n")).toEqual([{ name: "f", added: ["dry_run"], from: 2 }]);
    expect(addedParameters("a.py", "def f(self, a):\n    pass\n", "def f(self, a, *, quick=False):\n    pass\n")).toEqual([{ name: "f", added: ["quick"], from: 1 }]);
  });

  it("reads whether a call passes one, by position, keyword or options key", () => {
    expect(callPasses("const removed = cleanup(options.dir, options.days, onDelete);", "cleanup", 3, "dryRun")).toBe(false);
    expect(callPasses("const removed = cleanup(options.dir, options.days, onDelete, options.dryRun);", "cleanup", 3, "dryRun")).toBe(true);
    expect(callPasses("f(a, b, dry_run=True)", "f", 2, "dry_run")).toBe(true);
    expect(callPasses("run(x, { dryRun: true })", "run", 2, "dryRun")).toBe(true);
    expect(callPasses("cleanup(options.dir,", "cleanup", 3, "dryRun")).toBeUndefined();
  });

  it("is said when every call leaves it out, and not when one passes it", () => {
    const fn = addedParameters("lib/cleanup.js", before, after)[0];
    const finding = unpassedParameterFinding("lib/cleanup.js", fn, [
      { path: "bin/cleanup.js", line: 19, preview: "const removed = cleanup(options.dir, options.days, onDelete);" }
    ]);
    expect(finding).toMatch(/^lib\/cleanup\.js: cleanup\(\) gained `dryRun`, but no call passes it, so it is always the default:/);
    expect(finding).toContain("bin/cleanup.js:19: const removed = cleanup(options.dir, options.days, onDelete);");
    expect(
      unpassedParameterFinding("lib/cleanup.js", fn, [
        { path: "bin/cleanup.js", line: 19, preview: "const removed = cleanup(options.dir, options.days, onDelete, options.dryRun);" },
        { path: "test/cleanup.test.js", line: 4, preview: "cleanup(dir, 1)" }
      ])
    ).toBeUndefined();
    expect(unpassedParameterFinding("lib/cleanup.js", fn, [])).toBeUndefined();
  });
});

describe("reading a test run", () => {
  it("reads node:test's TAP, leaving out skipped tests", () => {
    const out = "TAP version 13\n# Subtest: LRUCache\n    ok 1 - stores an entry\n    not ok 2 - removes expired entry on get\n    ok 3 - later # SKIP\nnot ok 1 - LRUCache\n1..1\n# tests 3\n# pass 1\n# fail 1";
    expect(testOutcome(out)).toEqual({ passed: ["stores an entry"], failed: ["removes expired entry on get", "LRUCache"], total: 3 });
  });

  it("reads the spec reporter, without its 'failing tests' heading", () => {
    const out = "▶ LRUCache\n  ✔ stores an entry (0.4ms)\n  ✖ evicts the oldest (1.2ms)\n✖ LRUCache (2.1ms)\nℹ tests 2\n\n✖ failing tests:\n\n✖ evicts the oldest (1.2ms)";
    expect(testOutcome(out)).toEqual({ passed: ["stores an entry"], failed: ["evicts the oldest", "LRUCache"], total: 2 });
  });

  it("reads pytest -v, and pytest's summary when it lists only failures", () => {
    const verbose = "tests/test_page.py::test_first PASSED                [ 50%]\ntests/test_page.py::test_last[3] FAILED             [100%]\n=== 1 failed, 1 passed in 0.12s ===";
    expect(testOutcome(verbose)).toEqual({ passed: ["tests/test_page.py::test_first"], failed: ["tests/test_page.py::test_last[3]"], total: 2 });
    const quiet = ".F.\nFAILED tests/test_page.py::test_last - AssertionError: assert 2 == 3\n1 failed, 2 passed in 0.05s";
    expect(testOutcome(quiet)).toEqual({ passed: [], failed: ["tests/test_page.py::test_last"], total: 3 });
  });

  it("reads unittest, verbose or not", () => {
    const verbose = "test_a (tests.test_x.T.test_a) ... ok\ntest_b (tests.test_x.T.test_b) ... FAIL\n\nRan 2 tests in 0.001s";
    expect(testOutcome(verbose)).toEqual({ passed: ["test_a (tests.test_x.T.test_a)"], failed: ["test_b (tests.test_x.T.test_b)"], total: 2 });
    const quiet = ".F\n======\nFAIL: test_b (tests.test_x.T.test_b)\n------\nTraceback...\nRan 2 tests in 0.001s\n\nFAILED (failures=1)";
    expect(testOutcome(quiet)).toEqual({ passed: [], failed: ["test_b (tests.test_x.T.test_b)"], total: 2 });
  });

  it("reads Jest, and says nothing for output that names no tests", () => {
    const jest = "  slugify\n    ✓ lowercases (3 ms)\n    ✕ strips accents (2 ms)\nTests:       1 failed, 1 passed, 2 total";
    expect(testOutcome(jest)).toEqual({ passed: ["lowercases"], failed: ["strips accents"], total: 2 });
    expect(testOutcome("Exit code 0\nhello")).toBeUndefined();
  });
});

describe("tests that passed before and fail now", () => {
  it("are the passing tests of the earlier run that fail now", () => {
    const before = { passed: ["stores", "expires"], failed: ["orders keys"] };
    expect(regressedTests(before, { passed: ["expires"], failed: ["stores", "orders keys", "a new test"] })).toEqual(["stores"]);
  });

  it("when only failures were named, count only if the same number of tests ran", () => {
    const before = { passed: [], failed: ["t::a"], total: 3 };
    expect(regressedTests(before, { passed: [], failed: ["t::a", "t::b"], total: 3 })).toEqual(["t::b"]);
    expect(regressedTests(before, { passed: [], failed: ["t::a", "t::b"], total: 4 })).toEqual([]);
  });

  it("are named with the lines changed since, and a plain word when nothing changed", () => {
    const note = regressionNote("npm test", ["stores"], [{ path: "src/lru.js", diff: "--- a/src/lru.js\n+++ b/src/lru.js\n@@ -1 +1 @@\n-v2\n+v3\n" }]);
    expect(note).toContain("COMU compared this with an earlier run of `npm test` that had fewer failures. This test passed then and fails now:\n- stores");
    expect(note).toContain("(- is the version those tests passed with, + is now):\n--- a/src/lru.js");
    expect(note).toMatch(/Do not rewrite the whole file/);
    expect(regressionNote("npm test", ["a", "b"], [])).toMatch(/These 2 tests passed then and fail now[\s\S]*No file has changed since that run/);
  });
});

describe("the runs of a test command in a task", () => {
  const run = (passed: string[], failed: string[]) => ({ passed, failed });
  const files = (v: string) => new Map([["src/lru.js", v]]);

  it("leaves out node's describe() rows, which only repeat their tests", () => {
    const out = "# Subtest: has\n    not ok 1 - does not change recency\n      ---\n      type: 'test'\n      ...\n    1..1\nnot ok 1 - has\n  ---\n  type: 'suite'\n  ...\nok 2 - size\n  ---\n  type: 'suite'\n  ...";
    expect(testOutcome(out)).toEqual({ passed: [], failed: ["does not change recency"] });
  });

  it("names tests that passed in the best run and fail now, with that run's files", () => {
    const h = new TestRunHistory();
    h.record("npm test", run(["a"], ["b", "c"]), files("v1"));
    h.record("npm test", run(["a", "b"], ["c"]), files("v2"));
    const now = h.record("npm test", run(["b"], ["a", "c"]), files("v3"));
    expect(now.regressed).toEqual(["a"]);
    expect(now.bestFiles?.get("src/lru.js")).toBe("v2");
    // Another command keeps its own runs.
    expect(h.record("node --test", run(["b"], ["a", "c"]), files("v3")).regressed).toEqual([]);
  });

  it("does not keep a run that crashed as the best one", () => {
    // Round 11's js-lru: the first run failed to load (one failure, nothing passed); by failures
    // alone it stayed the best run, and later steps back were never named.
    const h = new TestRunHistory();
    h.record("node --test", run([], ["test/lru.test.js"]), files("v1"));
    h.record("node --test", run(["a", "b", "c"], ["d"]), files("v2"));
    expect(h.record("node --test", run(["a"], ["b", "c", "d"]), files("v3")).regressed).toEqual(["b", "c"]);
    // pytest -q names only failures: what passed is worked out from the total.
    const quiet = new TestRunHistory();
    quiet.record("pytest -q", { passed: [], failed: ["t::crash"], total: 1 }, files("v1"));
    quiet.record("pytest -q", { passed: [], failed: ["t::a"], total: 4 }, files("v2"));
    expect(quiet.record("pytest -q", { passed: [], failed: ["t::a", "t::b"], total: 4 }, files("v3")).regressed).toEqual(["t::b"]);
  });

  it(`calls a test stuck after ${STUCK_TEST_RUNS} runs with changes between them, if it never passed`, () => {
    const h = new TestRunHistory();
    const results = [1, 2, 3, 4].map(i => h.record("npm test", run(["a"], ["wrong test"]), files(`v${i}`)));
    expect(results.map(r => r.stuck)).toEqual([[], [], [], ["wrong test"]]);
    expect(results[3].stuckRuns).toBe(4);
  });

  it("does not count a rerun with nothing changed, a test that once passed, or a suite that is broken as a whole", () => {
    const h = new TestRunHistory();
    for (let i = 0; i < 6; i++) h.record("npm test", run(["a"], ["b"]), files("same"));
    expect(h.record("npm test", run(["a"], ["b"]), files("same")).stuck).toEqual([]);

    const once = new TestRunHistory();
    once.record("npm test", run(["a", "b"], []), files("v0"));
    const later = [1, 2, 3, 4, 5].map(i => once.record("npm test", run(["a"], ["b"]), files(`v${i}`)));
    expect(later.at(-1)!.stuck).toEqual([]);

    const broken = new TestRunHistory();
    const all = [1, 2, 3, 4, 5].map(i => broken.record("npm test", run([], ["a", "b"]), files(`v${i}`)));
    expect(all.at(-1)!.stuck).toEqual([]);
  });

  it("names the files the latest changes went to while a test is stuck, and those they left the same", () => {
    // Round 12's js-lru: the test file was edited early on, then src/lru.js was rewritten seven
    // times against it. Only the latest changes count, or the early edits would hide that.
    const h = new TestRunHistory();
    const snap = (code: string, test: string) => new Map([["src/lru.js", code], ["test/lru.test.js", test]]);
    h.record("node --test", run(["a"], ["b"]), snap("c1", "t1"));
    h.record("node --test", run(["a"], ["b"]), snap("c1", "t2"));
    h.record("node --test", run(["a"], ["b"]), snap("c2", "t2"));
    const first = h.record("node --test", run(["a"], ["b"]), snap("c3", "t2"));
    expect(first.stuck).toEqual(["b"]);
    expect(first.recentlyChanged).toEqual(["src/lru.js", "test/lru.test.js"]);
    const next = h.record("node --test", run(["a"], ["b"]), snap("c4", "t2"));
    expect(next.stuckRuns).toBe(5);
    expect(next.recentlyChanged).toEqual(["src/lru.js"]);
    expect(next.recentlyUnchanged).toEqual(["test/lru.test.js"]);
    // A rerun with nothing changed does not move the window.
    expect(h.record("node --test", run(["a"], ["b"]), snap("c4", "t2")).recentlyChanged).toEqual(["src/lru.js"]);
  });

  it("points at test files written in the task when only the code changed", () => {
    const plain = stuckTestsNote("node --test", ["b"], 4);
    expect(stuckTestsNote("node --test", ["b"], 4, { changed: ["src/lru.js"], ownTests: [] })).toBe(plain);
    const note = stuckTestsNote("node --test", ["b"], 4, { changed: ["src/lru.js"], ownTests: ["test/lru.test.js"] });
    expect(note.startsWith(plain)).toBe(true);
    expect(note).toContain("Your last 3 changes went to `src/lru.js` and not to `test/lru.test.js`. That test file was written in this task, so it is as likely to be wrong as the code.");
    expect(note).toMatch(/Read the failing test there now/);
  });

  it("tells test files by their paths", () => {
    for (const p of ["test/lru.test.js", "tests/test_api.py", "src/__tests__/a.ts", "a.spec.ts", "pkg/x_test.go", "test_cli.py", "lib/b.test.mjs"]) expect(isTestPath(p)).toBe(true);
    for (const p of ["src/lru.js", "testing.py", "src/contest.js", "latest/a.js"]) expect(isTestPath(p)).toBe(false);
  });

  it("asks for the stuck test to be checked by hand against the request", () => {
    const note = stuckTestsNote("node --test", ["does not change recency"], 5);
    expect(note).toContain("This test has failed in each of your last 5 runs of `node --test`, with the code changed between them, and never passed:\n- does not change recency");
    expect(note).toMatch(/check it against the request by hand/);
    expect(note).toMatch(/fix the test, not the code\. If the test is right, follow the path it takes/);
  });
});

describe("output in a format the request gives", () => {
  const request =
    "Add a `--dry-run` option to the cleanup CLI (`node bin/cleanup.js <dir> --days N`). With it, it prints `would delete <path>` for each file (same as the normal `deleted <path>` lines), then a final line `<N> files would be deleted`.";

  it("reads the formats with two fixed words or more, and not command lines", () => {
    expect(lineFormats(request).map(f => [f.text, f.prefix, f.suffix])).toEqual([
      ["would delete <path>", "would delete", undefined],
      ["<N> files would be deleted", undefined, "files would be deleted"]
    ]);
    expect(lineFormats("Show the price as ` (-<discountPercent>%)` after the name.")).toEqual([]);
  });

  it("names lines that start or end like a format and do not fit it", () => {
    const out = "would delete would delete old.txt\nwould delete a.log\n2 files would be deleted\nTotal: 2 files would be deleted\ndeleted x";
    expect(formatMismatches(lineFormats(request), out)).toEqual([
      { format: "would delete <path>", line: "would delete would delete old.txt" },
      { format: "<N> files would be deleted", line: "Total: 2 files would be deleted" }
    ]);
    expect(formatMismatchNote(formatMismatches(lineFormats(request), "would delete would delete old.txt"))).toContain(
      "- `would delete would delete old.txt` does not fit `would delete <path>`"
    );
  });

  it("names a format's start after the start of another line the request gives, and not prose or help text", () => {
    // Round 13: the dry-run path passed `would delete <path>` to code that prints `deleted ` first.
    expect(lineFormats(request)[0].starts).toEqual(["would delete", "deleted"]);
    const out = "deleted would delete a.log\n  --dry-run  prints 'would delete <path>' for each file\nusage: would delete files\nnothing would delete them";
    expect(formatMismatches(lineFormats(request), out)).toEqual([{ format: "would delete <path>", line: "deleted would delete a.log" }]);
  });

  it("knows which formats some output has printed, and names the ones none has in the review", () => {
    const formats = lineFormats(request);
    // Round 13: each dry run came after a normal run that had deleted the files it would have listed.
    expect(formatsSeen(formats, "deleted a.log\n1 files deleted\n0 files would be deleted")).toEqual(["<N> files would be deleted"]);
    expect(formatsSeen(formats, "would delete a.log\n1 files would be deleted")).toEqual(["would delete <path>", "<N> files would be deleted"]);
    expect(unseenFormatsFinding([])).toBeUndefined();
    const finding = unseenFormatsFinding(["would delete <path>"])!;
    expect(finding).toContain("The request says the output has lines like `would delete <path>`, and no command you ran in this task printed such a line.");
    expect(finding).toMatch(/set that input up again first if an earlier run used it up/);
  });
});

describe("a node test file with its checks at the top level", () => {
  const fileRun = (comment: string) =>
    `> node --test test/*.test.js\n\nTAP version 13\n${comment}\n# Node.js v22.23.5\n# Subtest: test/lru.test.js\nnot ok 1 - test/lru.test.js\n  ---\n  type: 'test'\n  error: 'test failed'\n  code: 'ERR_TEST_FAILURE'\n  ...\n1..1\n# tests 1\n# pass 0\n# fail 1\n`;

  it("is named when node reports the file itself failed on an assertion thrown at its top level", () => {
    // Round 13's js-lru: fifteen runs, each showing only the first failing check.
    const out = fileRun("# node:internal/modules/run_main:123\n#     triggerUncaughtException(\n#     ^\n# AssertionError [ERR_ASSERTION]: expired get returns undefined\n# + actual - expected");
    const outcome = testOutcome(out)!;
    expect(outcome.failed).toEqual(["test/lru.test.js"]);
    expect(topLevelAssertionFile(outcome, out)).toBe("test/lru.test.js");
    expect(topLevelAssertionNote("test/lru.test.js")).toContain("`test/lru.test.js` stopped at its first failing assertion");
    expect(topLevelAssertionNote("test/lru.test.js")).toMatch(/its own `test\("what it checks", \(\) => \{ \.\.\. \}\)` from node:test/);
  });

  it("is not named for a file that fails to load, or for named tests that fail", () => {
    const load = fileRun("# file:///w/test/lru.test.js:2\n# import LRUCache from '../src/lru.js';\n# SyntaxError: The requested module '../src/lru.js' does not provide an export named 'default'");
    expect(topLevelAssertionFile(testOutcome(load)!, load)).toBeUndefined();
    const named = "not ok 1 - expires entries\n  ---\n  error: 'x'\n  name: 'AssertionError'\n  ...\n# AssertionError: x\n# tests 1\n";
    expect(topLevelAssertionFile(testOutcome(named)!, named)).toBeUndefined();
  });
});

describe("one error shared by most failing tests", () => {
  const tap = (n: number, message: string, name = "TypeError") =>
    `not ok ${n} - test ${n}\n  ---\n  type: 'test'\n  error: '${message}'\n  code: 'ERR_TEST_FAILURE'\n  name: '${name}'\n  ...`;

  it("reads each failing test's error from TAP, leaving out assertions", () => {
    const out = [
      tap(1, "assert.strictEqual is not a function"),
      "not ok 2 - test 2\n  ---\n  error: |-\n    Expected values to be strictly equal:\n\n    1 !== 2\n  code: 'ERR_ASSERTION'\n  name: 'AssertionError'\n  ...",
      "ok 3 - test 3"
    ].join("\n");
    expect(testOutcome(out)?.errors).toEqual({ "test 1": "assert.strictEqual is not a function" });
  });

  it("reads pytest's summary, leaving out assertions", () => {
    const out = "FAILED tests/t.py::a - NameError: name 'now' is not defined\nFAILED tests/t.py::b - AssertionError: assert 1 == 2\n2 failed in 0.1s";
    expect(testOutcome(out)?.errors).toEqual({ "tests/t.py::a": "NameError: name 'now' is not defined" });
  });

  it("is named when three tests or more, and most of the failing ones, stop on it", () => {
    const out = [1, 2, 3, 4].map(n => tap(n, n === 4 ? "x is not defined" : "assert is not a function")).join("\n");
    const outcome = testOutcome(out)!;
    expect(sharedError(outcome)).toEqual({ message: "assert is not a function", count: 3 });
    expect(sharedErrorNote(sharedError(outcome)!, 4)).toMatch(/^3 of the 4 failing tests stop on the same error: `assert is not a function`\. One cause breaks them all/);
    expect(sharedError(testOutcome([1, 2].map(n => tap(n, "assert is not a function")).join("\n"))!)).toBeUndefined();
  });

  it("keeps the stuck-test note for runs where most tests pass", () => {
    const h = new TestRunHistory();
    const results = [1, 2, 3, 4].map(i => h.record("t", { passed: ["a"], failed: ["b", "c"] }, new Map([["f", `v${i}`]])));
    expect(results[3].stuck).toEqual([]);
  });
});

describe("programs changed and never run", () => {
  const server = { path: "app/server.py", content: 'import sys\n\ndef main(argv):\n    pass\n\nif __name__ == "__main__":\n    main(sys.argv[1:])\n' };
  const cli = { path: "bin/todo.js", content: "#!/usr/bin/env node\nconsole.log(1);\n" };
  const request = "Change load_config. Also make `app/server.py` pass its `--set` options through, and `bin/todo.js` use await.";
  const at = (files: Array<{ path: string; content: string }>) => new Map(files.map(f => [f.path, f.content] as const));

  it("knows a program from a library", () => {
    expect(isEntryPoint(server.path, server.content)).toBe(true);
    expect(isEntryPoint("app/config.py", "def load_config():\n    pass\n")).toBe(false);
    expect(isEntryPoint("pkg/__main__.py", "run()\n")).toBe(true);
    expect(isEntryPoint(cli.path, cli.content)).toBe(true);
    expect(isEntryPoint("src/cli.js", "const file = process.argv[2];\n")).toBe(true);
    expect(isEntryPoint("src/lib.js", "export const x = 1;\n")).toBe(false);
    expect(isEntryPoint("tests/test_server.py", 'if __name__ == "__main__":\n    unittest.main()\n')).toBe(false);
  });

  it("names a program the request names that no command ran since its last change", () => {
    const findings = unrunEntryPoints(request, [server, cli], [
      { command: "python3 -m unittest tests.test_config", contents: at([server, cli]) },
      { command: "cat app/server.py && git diff bin/todo.js", contents: at([server, cli]) }
    ]);
    expect(findings).toHaveLength(2);
    expect(findings[0]).toMatch(/^`app\/server\.py` is a program \(it has a `__main__` block\) that the request names, and no command has run it since you last changed it\./);
    expect(findings[1]).toMatch(/^`bin\/todo\.js` is a program \(it is run from the command line\)/);
  });

  it("counts a run by path, by module or from its folder, but only of the file as it is now", () => {
    const old = { ...server, content: "old" };
    expect(unrunEntryPoints(request, [server], [{ command: "python3 -m app.server --set server.port=1", contents: at([old]) }])).toHaveLength(1);
    expect(unrunEntryPoints(request, [server], [{ command: "cd /w && python3 -m app.server --set server.port=1", contents: at([server]) }])).toEqual([]);
    expect(unrunEntryPoints(request, [server], [{ command: "python3 app/server.py c.json", contents: at([server]) }])).toEqual([]);
    expect(unrunEntryPoints(request, [cli], [{ command: "cd bin && node todo.js f.json list", contents: at([cli]) }])).toEqual([]);
    expect(unrunEntryPoints(request, [cli], [{ command: "./bin/todo.js f.json list", contents: at([cli]) }])).toEqual([]);
    expect(unrunEntryPoints(request, [server], [{ command: "python3 -m app.server_old", contents: at([server]) }])).toHaveLength(1);
  });

  it("counts a test run when a test file of the task's runs the program", () => {
    const test = { path: "tests/test_server.py", content: 'subprocess.run([sys.executable, "-m", "app.server"])' };
    expect(unrunEntryPoints(request, [server, test], [{ command: "python3 -m unittest discover", contents: at([server, test]) }])).toEqual([]);
    const unrelated = { path: "tests/test_config.py", content: "load_config()" };
    expect(unrunEntryPoints(request, [server, unrelated], [{ command: "python3 -m pytest", contents: at([server, unrelated]) }])).toHaveLength(1);
  });

  it("says nothing of a program the request does not name", () => {
    expect(unrunEntryPoints("Fix the rounding in money.js.", [cli, server], [])).toEqual([]);
  });
});

describe("defaults written as stubs", () => {
  const request = "- Options: `retries` (default 3), `baseDelayMs` (default 100), `sleep` (default: a `setTimeout`-based function `ms => Promise`), `random` (default `Math.random`).\nReturn `this`.";

  it("reads the names the request gives a default for", () => {
    expect(namesWithDefaults(request)).toEqual(["retries", "baseDelayMs", "sleep", "random"]);
    expect(namesWithDefaults("Add `--dry-run`, which prints `would delete <path>`.")).toEqual([]);
  });

  it("names a default that ignores what it is given", () => {
    const after = "export function withRetry(transport, options = {}) {\n  const {\n    retries = 3,\n    sleep = (ms) => Promise.resolve(),\n    random = Math.random,\n  } = options;\n}\n";
    const findings = stubDefaultFindings(request, "src/retry.js", "", after);
    expect(findings).toEqual([
      "src/retry.js:4 gives `sleep` the default `(ms) => Promise.resolve()`, which never uses `ms`: it does nothing with what it is given. The request says what `sleep`'s default is; make it do that, and check it once without passing `sleep` (a test that always passes its own `sleep` never runs the default)."
    ]);
  });

  it("leaves real defaults, functions without parameters, old lines and tests alone", () => {
    const real = "  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),\n  random = () => 0.5,\n";
    expect(stubDefaultFindings(request, "src/retry.js", "", real)).toEqual([]);
    expect(stubDefaultFindings(request, "src/retry.js", "", "  sleep = async function (ms) { await wait(ms); },\n")).toEqual([]);
    const stub = "  sleep = (ms) => Promise.resolve(),\n";
    expect(stubDefaultFindings(request, "src/retry.js", stub, stub)).toEqual([]);
    expect(stubDefaultFindings(request, "test/retry.test.js", "", stub)).toEqual([]);
    expect(stubDefaultFindings("Fix the retry loop.", "src/retry.js", "", stub)).toEqual([]);
    expect(stubDefaultFindings(request, "src/retry.js", "", "  sleep = function (ms) {},\n")).toHaveLength(1);
  });
});

describe("changes checked only with one-off commands", () => {
  it("asks for the request's cases as tests, in a file of their own when the tests are fixed", () => {
    expect(testsAreFixed("Fix it. Do not change the tests.")).toBe(true);
    expect(testsAreFixed("Fix it without modifying the existing tests.")).toBe(true);
    expect(testsAreFixed("Fix it and add tests for each case.")).toBe(false);
    expect(untestedChangesNote("csvlite/parser.py", 5, "Add tests.")).toMatch(/^You have changed `csvlite\/parser\.py` 5 times since the last test run, checking it with one-off commands\..* in the project's tests, one test per case/);
    expect(untestedChangesNote("a.py", 5, "Do not change the tests.")).toContain("in a new test file of their own (the request says not to change the existing tests)");
  });
});

describe("functions the request names, changed and never tested", () => {
  it("takes function names from the request's backticks, not paths, flags or code blocks", () => {
    const request = "Fix `next_billing_date` and `withRetry(transport, options)`; call `cache.get`. See `src/retry.js`, `--set`, `retry-after`.\n```\nfrom x import hidden_name\n```";
    expect(requestedNames(request)).toEqual(["next_billing_date", "withRetry", "get"]);
  });

  it("finds a Python function's definition down to its last indented line", () => {
    const text = "def a(x):\n    return x\n\n\ndef next_billing_date(start, today):\n    d = start\n\n    while d < today:\n        d = step(d)\n    return d\n\n\ndef b():\n    pass\n";
    expect(definitionOf("billing/schedule.py", text, "next_billing_date")).toBe("def next_billing_date(start, today):\n    d = start\n\n    while d < today:\n        d = step(d)\n    return d");
  });

  it.each([
    ["function declaration", "export function invoiceTotal(lines) {\n  return lines.reduce((s, l) => s + l.total, 0);\n}\nconst other = 1;\n", "function invoiceTotal(lines) {\n  return lines.reduce((s, l) => s + l.total, 0);\n}"],
    ["arrow with a block", "const invoiceTotal = (lines) => {\n  return 0;\n};\n", "invoiceTotal = (lines) => {\n  return 0;\n}"],
    ["arrow with an expression", "export const invoiceTotal = lines => lines.length;\n", "invoiceTotal = lines => lines.length"],
    ["method with a return type", "class S {\n  async invoiceTotal(lines: Line[]): Promise<number> {\n    return 0;\n  }\n}\n", "  async invoiceTotal(lines: Line[]): Promise<number> {\n    return 0;\n  }"]
  ])("finds a script function's definition: %s", (_shape, text, expected) => {
    expect(definitionOf("src/legacy.ts", text, "invoiceTotal")).toBe(expected);
  });

  it("does not take a call for a method", () => {
    expect(definitionOf("src/a.js", "function main() {\n  invoiceTotal(lines);\n}\n", "invoiceTotal")).toBeUndefined();
  });

  it("names a function the change rewrote or added, and not one it left alone", () => {
    const request = "`next_billing_date` must give the same dates as `billing_dates`. Also add `days_left`.";
    const before = "def billing_dates(s, n):\n    return []\n\ndef next_billing_date(start, today):\n    return start\n";
    const after = "def billing_dates(s, n):\n    return []\n\ndef next_billing_date(start, today):\n    if start == today:\n        return today\n    return start\n\ndef days_left(d):\n    return 0\n";
    expect(changedRequestedFunctions(request, "billing/schedule.py", before, after)).toEqual([
      { name: "next_billing_date", added: false },
      { name: "days_left", added: true }
    ]);
    expect(changedRequestedFunctions(request, "tests/test_schedule.py", before, after)).toEqual([]);
  });

  it("asks for a test of it with the request's examples, in a new file when the tests are fixed", () => {
    const finding = untestedFunctionFinding("billing/schedule.py", "next_billing_date", false, "Fix it.");
    expect(finding).toContain("The request names `next_billing_date`, and your change rewrote it in `billing/schedule.py`, but no test calls it");
    expect(finding).toContain("with the project's tests");
    expect(untestedFunctionFinding("src/legacy.js", "invoiceTotal", true, "Do not change the tests.")).toContain("added it to `src/legacy.js`");
    expect(untestedFunctionFinding("src/legacy.js", "invoiceTotal", true, "Do not change the tests.")).toContain("in a new test file of its own");
  });
});

describe("parseInt where the request wants a whole number", () => {
  const request = "When a 429 response has a `retry-after` header that is a whole number of seconds, wait that many seconds.";
  const after = "export function delay(res) {\n  const retryAfter = parseInt(res.headers[\"retry-after\"], 10);\n  return retryAfter * 1000;\n}\n";

  it("is named with the line, and what parseInt lets through", () => {
    const [finding] = lenientParseFindings(request, "src/retry.js", "", after);
    expect(finding).toContain("src/retry.js:2 reads a number with `parseInt` (`const retryAfter = parseInt(res.headers[\"retry-after\"], 10);`)");
    expect(finding).toContain('`parseInt("1.5")` is 1');
    expect(finding).toContain("/^\\d+$/.test(text.trim())");
  });

  it("is not named for a line that was there before, a test, Python, or a request with no whole number", () => {
    expect(lenientParseFindings(request, "src/retry.js", after, after)).toEqual([]);
    expect(lenientParseFindings(request, "test/retry.test.js", "", after)).toEqual([]);
    expect(lenientParseFindings(request, "retry.py", "", "n = int(text)\n")).toEqual([]);
    expect(lenientParseFindings("Wait the number of seconds in `retry-after`.", "src/retry.js", "", after)).toEqual([]);
  });
});

describe("exact text from the request that no test checks", () => {
  const request = "It should throw the first argument if it is an `Error`, and otherwise throw an `Error` with the message `Unhandled error event`. Routes: `GET /users`, `body: null`; run `node bin/x.js --all`; print `deleted <path>`.";
  const code = [{ path: "src/emitter.js", content: "if (!list) {\n  throw new Error(\"Unhandled error event\");\n}\n" }];

  it("takes words with spaces: not a route, a command, an option or a line format", () => {
    expect(requestedTexts(request)).toEqual(["Unhandled error event", "body: null"]);
  });

  it("is named when the code writes it in a string and no test contains it", () => {
    const [finding] = untestedTextFindings(request, code, ["assert.throws(() => e.emit(\"error\"), Error);"]);
    expect(finding).toContain("The request gives the exact text `Unhandled error event`, and `src/emitter.js` writes it, but no test checks for it.");
    expect(finding).toContain("Add a test for each case the request says produces it");
  });

  it("is not named when a test checks it, or when the code does not write it in a string", () => {
    expect(untestedTextFindings(request, code, ["assert.throws(f, { message: \"Unhandled error event\" });"])).toEqual([]);
    expect(untestedTextFindings(request, [{ path: "src/emitter.js", content: "// Unhandled error event\nthrow err;\n" }], [])).toEqual([]);
    expect(untestedTextFindings(request, [{ path: "src/routes.ts", content: "return { status: 404, body: null };\n" }], [])).toEqual([]);
    expect(untestedTextFindings(request, [{ path: "test/emitter.test.js", content: "throw new Error(\"Unhandled error event\");\n" }], [])).toEqual([]);
  });
});

describe("tests added for a reported problem that pass on the old code", () => {
  it("knows a request that reports something broken", () => {
    expect(reportsBugs("Users have reported problems with `Emitter`.")).toBe(true);
    expect(reportsBugs("Records come out broken, or the parser throws.")).toBe(true);
    expect(reportsBugs("The billing job crashes for customers who signed up on the 31st.")).toBe(true);
    expect(reportsBugs("Add `src/retry.js` exporting `withRetry`.")).toBe(false);
    expect(reportsBugs("Rename `get_user` to `fetch_user` everywhere.")).toBe(false);
  });

  it("takes as added the tests a changed test file has now and did not have before", () => {
    const before = 'test("keeps order", () => {});\n';
    const after = before + 'test("decodes a character split across chunks", () => {});\n';
    expect(addedTests(["keeps order", "decodes a character split across chunks"], [{ before, after }])).toEqual(["decodes a character split across chunks"]);
    const py = { before: "def test_old(self):\n", after: "def test_old(self):\ndef test_month_end(self):\n" };
    expect(addedTests(["test_old (tests.test_schedule.T.test_old)", "test_month_end (tests.test_schedule.T.test_month_end)", "tests/test_schedule.py::T::test_month_end"], [py])).toEqual([
      "test_month_end (tests.test_schedule.T.test_month_end)",
      "tests/test_schedule.py::T::test_month_end"
    ]);
  });

  it("names the command and the tests, and asks for each problem set up as the request describes it", () => {
    const finding = passesOnOldCodeFinding("node --test", ["decodes multi-byte UTF-8 characters correctly"]);
    expect(finding).toContain("COMU ran `node --test` on a copy of the project with your changes to the code taken out and your tests kept.");
    expect(finding).toContain("`decodes multi-byte UTF-8 characters correctly`");
    expect(finding).toContain("check that it fails on the old code and passes on yours");
  });
});

describe("a program's entry point that an edit took away", () => {
  const before = 'import sys\n\ndef main():\n    print("hi")\n    return 0\n\n\nif __name__ == "__main__":\n    sys.exit(main())\n';

  it("names a lost __main__ block, and says nothing while it is there", () => {
    const after = 'import sys\n\ndef main():\n    print("hi")\n    return 0\n\n\ndef helper(s):\n    return s.strip()\n';
    const [finding] = lostEntryPointFindings("logsum/__main__.py", before, after);
    expect(finding).toContain('logsum/__main__.py has lost its `if __name__ == "__main__":` block');
    expect(finding).toContain("does nothing and prints nothing");
    expect(lostEntryPointFindings("logsum/__main__.py", before, `${after}\nif __name__ == '__main__':\n    main()\n`)).toEqual([]);
    expect(lostEntryPointFindings("logsum/__main__.py", before, before)).toEqual([]);
  });

  it("names a lost top-level call in a __main__.py or a #! script, and a lost require.main check", () => {
    expect(lostEntryPointFindings("pkg/__main__.py", "from .cli import main\n\nmain()\n", "from .cli import main\n")[0]).toContain("its top-level `main()`");
    expect(lostEntryPointFindings("bin/tool.js", "#!/usr/bin/env node\nimport { run } from '../src/run.js';\nawait run(process.argv.slice(2));\n", "#!/usr/bin/env node\nimport { run } from '../src/run.js';\n")[0]).toContain(
      "its top-level `await run(process.argv.slice(2));`"
    );
    expect(lostEntryPointFindings("src/cli.js", "function main() {}\nif (require.main === module) {\n  main();\n}\n", "function main() {}\n")[0]).toContain("`if (require.main === module)` block");
  });

  it("leaves new files, test files and ordinary modules alone", () => {
    expect(lostEntryPointFindings("logsum/__main__.py", "", "def main():\n    pass\n")).toEqual([]);
    expect(lostEntryPointFindings("tests/test_cli.py", before, "import unittest\n")).toEqual([]);
    expect(lostEntryPointFindings("src/util.js", "export function a() {}\nsetup();\n", "export function a() {}\n")).toEqual([]);
  });
});

describe("answers that did nothing", () => {
  it("suspects a lost call when an empty answer spent far more tokens than it shows", () => {
    expect(lostCallSuspected({ text: "", thinking: "Let me add the tests.", usage: { completionTokens: 1066 } })).toBe(true);
    expect(lostCallSuspected({ text: "", thinking: "x".repeat(4000), usage: { completionTokens: 1066 } })).toBe(false);
    expect(lostCallSuspected({ text: "", thinking: "short", usage: { completionTokens: 250 } })).toBe(false);
    expect(lostCallSuspected({ text: "Done.", usage: { completionTokens: 5000 } })).toBe(false);
    expect(lostCallSuspected({ text: "", toolCalls: [{}], usage: { completionTokens: 5000 } })).toBe(false);
  });

  it("knows an answer that only announces its next step from a report", () => {
    expect(announcesAction("Now let me add comprehensive tests to `tests/test_split.py`:")).toBe(true);
    expect(announcesAction("The parser works.\n\nLet me run the tests again.")).toBe(true);
    expect(announcesAction("I'll update the README next.")).toBe(true);
    expect(announcesAction("Changed `src/a.js` to skip blank lines; the tests pass.")).toBe(false);
    expect(announcesAction("Fixed it. Let me know if you want the old behaviour back.")).toBe(false);
    expect(announcesAction("## Summary\nFixed the parser.")).toBe(false);
    expect(announcesAction(`Let me explain. ${"x".repeat(700)}`)).toBe(false);
  });
});
