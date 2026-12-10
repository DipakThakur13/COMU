import { addedTests, fullOutputCommand, testKey, type TestOutcome } from "./loop_support.js";

/**
 * Acceptance tests written from the request alone (decision 0028).
 *
 * The model that wrote the code also wrote its tests, and both come from the same reading of the
 * request: a case it did not think of is missing from the code and from the tests, and the tests
 * pass. Every failure on the held-out and fresh tasks had that shape: a sentence of the request no
 * test checked ("rejects, and the queue goes on" checked only for the rejection). So at the review a
 * second request, with no tools and none of the conversation, gets the request, the changed code and
 * one of the model's test files, and writes a test file of its own from the request. COMU runs it on
 * a copy of the project with the last test command, and the tests of that file that fail go into
 * the review, as another reading of the request that may itself be wrong.
 *
 * These are the pure parts: the request, the file's name and command, the finding.
 */

const MAX_CODE_FILE_CHARS = 15_000;
const MAX_CODE_CHARS = 40_000;
const MAX_TEST_FILE_CHARS = 12_000;
const MAX_FAILURES_NAMED = 4;
/**
 * More failures than this and the separate reader most likely misread the code's interface, not
 * found that many sentences missed: in the replay, the one run where eight of its tests failed was
 * on code that passed every hidden test.
 */
const MAX_FAILURES = 2;
const MAX_SOURCE_LINES = 40;

export const ACCEPTANCE_SYSTEM_PROMPT = [
  "You check other people's work by writing tests for it.",
  "You get the request a developer was given, an outline of the code they changed (what it defines, not how), and one of the project's test files. Write one new test file that checks what the request asks for.",
  "Keep your thinking short: list the cases the request names, then write the file. Running your tests shows whether the code is right; you do not need to work that out.",
  "- Take every expected value from the request. Where the request reports a problem (\"X happens\", \"it crashes when Y\"), it describes what goes wrong now: test that it no longer happens, and that what the request says should happen does.",
  "- Write a test for each thing the request says must happen, and for each case it spells out: an input, an error, an edge, an example it gives. When a sentence asks for two things at once, check both.",
  "- Test only what the request says. Where it leaves something open, leave it out.",
  "- Use the test file's language, test framework and helpers, so that the same command runs your file. Start with its import lines, and call the code the way that file does.",
  "- Give each test a name that says what it checks. Keep each test short and independent of the others.",
  "Answer with the whole test file in one fenced code block and nothing else."
].join("\n");

export interface AcceptanceInputs {
  request: string;
  /** The changed code files, as they are now. */
  code: ReadonlyArray<{ path: string; content: string }>;
  /** One of the model's test files, for the framework, imports and style. */
  testFile: { path: string; content: string };
  /** Where the new file will be saved. */
  newPath: string;
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n… (${text.length - max} more characters not shown)`;
}

/**
 * What a code file defines, without its bodies: function, class and method heads, exports and
 * module-level names. Given the whole code, the tester spent its tokens working out whether the code
 * was right (and once tested the bug a report described); the outline gives it names and signatures
 * only, and the model's test file shows how they are called.
 */
export function codeOutline(path: string, content: string): string {
  const python = path.endsWith(".py");
  const keep = python
    ? /^\s*(async\s+)?def\s|^\s*class\s|^[A-Z_][A-Z0-9_]*\s*=|^if __name__|^\s*\w+\.add_argument\(/
    : /^\s*(export\s+)?(default\s+)?(async\s+)?(function\*?|class)\s|^\s*export\s|^\s*(module\.)?exports\b|^\s*(static\s+)?(async\s+)?(get\s+|set\s+)?[A-Za-z_$][\w$]*\s*\([^)]*\)\s*(:\s*[^={;]+)?\{\s*$|^\s*(const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(async\s*)?(\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>|^\s*return\s*\{|^\s*(get\s+)?[A-Za-z_$][\w$]*(\([^)]*\))?\s*[,:]?\s*$/;
  const lines = content.split("\n").filter(line => keep.test(line) && !/^\s*(if|for|while|switch|catch|return\s+[^{])\b/.test(line));
  return lines.map(line => line.replace(/\s*\{\s*$/, "").replace(/\s+$/, "")).join("\n");
}

/** The request for the acceptance test file. */
export function acceptancePrompt(inputs: AcceptanceInputs): string {
  const parts: string[] = ["The request the developer was given:", "", inputs.request.trim(), "", "An outline of the code they changed (definitions only):"];
  let budget = MAX_CODE_CHARS;
  for (const file of inputs.code) {
    if (budget <= 0) {
      parts.push("", `\`${file.path}\` (not shown)`);
      continue;
    }
    const shown = clip(codeOutline(file.path, file.content), Math.min(MAX_CODE_FILE_CHARS, budget));
    budget -= shown.length;
    parts.push("", `\`${file.path}\`:`, "```", shown, "```");
  }
  parts.push(
    "",
    `One of the project's test files, \`${inputs.testFile.path}\`:`,
    "```",
    clip(inputs.testFile.content, MAX_TEST_FILE_CHARS),
    "```",
    "",
    `Write the new test file. It will be saved as \`${inputs.newPath}\`, next to that test file, and run with the same command.`
  );
  return parts.join("\n");
}

/** The most an answer may hold: a runaway of reasoning costs this much time and no more. */
export const ACCEPTANCE_MAX_TOKENS = 10_000;

/** Said when the first answer has no file in it (in the replay, two of three: reasoning ran to the limit). */
export const ACCEPTANCE_RETRY_NOTE =
  "Your answer had no test file in it: it was cut off while you were still thinking, and that reasoning is gone. Write the test file now. Plan it first in a few short lines, one for each case the request names, then write the file in one fenced code block.";

export interface AcceptanceAnswer {
  text?: string;
  truncated?: boolean;
}

/**
 * Asks for the acceptance file, and asks once more when the answer has none: a small model often
 * reasons up to the output limit on the first try.
 */
export async function writeAcceptanceFile(
  ask: (messages: Array<{ role: "user" | "assistant"; content: string }>) => Promise<AcceptanceAnswer>,
  prompt: string
): Promise<string | undefined> {
  const messages: Array<{ role: "user" | "assistant"; content: string }> = [{ role: "user", content: prompt }];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const answer = await ask(messages);
    // An answer cut off at the limit holds at most part of a file, which would only fail to run.
    const file = answer.truncated ? undefined : acceptanceFileFrom(answer.text ?? "");
    if (file) return file;
    messages.push({ role: "assistant", content: answer.text ?? "" }, { role: "user", content: ACCEPTANCE_RETRY_NOTE });
  }
  return undefined;
}

/** What may follow a fence's opening backticks: a language name such as `js`, `python3` or `c++`. */
const LANGUAGE_TAG = /^[\w+#.-]*$/;

/**
 * The test file in the answer: its first fenced code block, or undefined when it has none. A small
 * model sometimes glues the file's first line to the fence (`` ```import { test } … ``), and
 * sometimes answers with the file alone, unfenced: both are read as the file. A misreading costs
 * nothing: a file that does not run is the file's own failure, and yields no finding.
 */
export function acceptanceFileFrom(answer: string): string | undefined {
  let file: string | undefined;
  const fenced = answer.match(/```([^\n`]*)\n([\s\S]*?)\n```/);
  if (fenced) {
    const info = fenced[1]!.trim();
    file = LANGUAGE_TAG.test(info) ? fenced[2] : `${info}\n${fenced[2]}`;
  } else if (/^\s*(?:(?:test|it|describe)\s*\(|def test_|class \w+\(.*TestCase\))/m.test(answer)) {
    const start = answer.search(/^(?:import\s|from\s+\S+\s+import\s|(?:const|let|var)\s.*=\s*require\(|["']use strict["'])/m);
    if (start >= 0) file = answer.slice(start);
  }
  return file && file.trim().length > 0 ? `${file.replace(/\s+$/, "")}\n` : undefined;
}

/**
 * Where the acceptance test file goes: beside the test file it imitates, named so the same
 * discovery finds it (`*.test.js`, `test_*.py`).
 */
export function acceptancePath(testPath: string): string {
  const slash = testPath.lastIndexOf("/");
  const dir = slash >= 0 ? testPath.slice(0, slash + 1) : "";
  const base = testPath.slice(slash + 1);
  if (base.endsWith(".py")) return `${dir}test_comu_acceptance.py`;
  const m = base.match(/^(.*?)((?:\.(?:test|spec))?)(\.[cm]?[jt]sx?)$/);
  if (m) return `${dir}${m[1]}.comu-acceptance${m[2] || ".test"}${m[3]}`;
  return `${dir}comu_acceptance_${base}`;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The command that runs the acceptance file: the last test command with the imitated test file, by
 * path or as a Python module, replaced by the new one. A command that names no test file (`npm test`,
 * `pytest`, `node --test`) finds the new file the way it finds the others, and runs as it is.
 */
export function acceptanceCommand(command: string, testPath: string, newPath: string): string {
  return verboseUnittest(placeAcceptanceFile(command, testPath, newPath));
}

/**
 * unittest names its tests only with `-v`; without it a run reports dots, and a failure could never
 * become a finding. `-v` goes after `discover`, which must come straight after `unittest`.
 */
function verboseUnittest(command: string): string {
  if (/(?:^|\s)(?:-v|--verbose)(?=$|\s)/.test(command)) return command;
  return command.replace(/(\bpython[\d.]*\s+-m\s+unittest)(\s+discover\b)?/, (_all, run: string, discover?: string) => `${run}${discover ?? ""} -v`);
}

function placeAcceptanceFile(command: string, testPath: string, newPath: string): string {
  // A filter on test names would leave the new file's tests out, and a cut-off output their results.
  const unfiltered = fullOutputCommand(command).replace(/\s--test-name-pattern(?:=|\s+)(?:"[^"]*"|'[^']*'|\S+)/g, "").replace(/\s-k\s+(?:"[^"]*"|'[^']*'|\S+)/g, "");
  // The file by path, with any `::test` after it dropped.
  const pathAt = new RegExp(`(^|[\\s'"=/])${escapeRegExp(testPath)}(?:::\\S*)?(?=$|[\\s'";|&)])`);
  if (pathAt.test(unfiltered)) return unfiltered.replace(pathAt, (_all, before: string) => `${before}${newPath}`);
  // A Python module, with any `.Class.test` after it dropped.
  if (testPath.endsWith(".py")) {
    const module = testPath.slice(0, -3).split("/").join(".");
    const moduleAt = new RegExp(`(^|\\s)${escapeRegExp(module)}(?:\\.[\\w.]+)?(?=$|[\\s;|&])`);
    if (moduleAt.test(unfiltered)) return unfiltered.replace(moduleAt, (_all, before: string) => `${before}${newPath.slice(0, -3).split("/").join(".")}`);
  }
  return unfiltered;
}

/** Whether the command names a test file (by path or Python module), so the acceptance file can take its place. */
export function commandNamesTest(command: string, testPath: string): boolean {
  return acceptanceCommand(command, testPath, "\u0000").includes("\u0000");
}

/** The source of one test in a test file, found by its name, at most MAX_SOURCE_LINES lines. */
export function testSource(file: string, name: string): string | undefined {
  const key = testKey(name);
  if (key.length < 3) return undefined;
  const lines = file.split("\n");
  const py = lines.findIndex(line => new RegExp(`^\\s*(async\\s+)?def\\s+${escapeRegExp(key)}\\s*\\(`).test(line));
  if (py >= 0) {
    const indent = (lines[py].match(/^\s*/) ?? [""])[0].length;
    let end = py + 1;
    while (end < lines.length && (lines[end].trim() === "" || (lines[end].match(/^\s*/) ?? [""])[0].length > indent)) end++;
    while (end > py + 1 && lines[end - 1].trim() === "") end--;
    return lines.slice(py, Math.min(end, py + MAX_SOURCE_LINES)).join("\n");
  }
  const quoted = [`"${key}"`, `'${key}'`, `\`${key}\``];
  const at = lines.findIndex(line => quoted.some(q => line.includes(q)));
  if (at < 0) return undefined;
  // From the call's opening parenthesis to the one that closes it, skipping strings.
  const text = lines.slice(at).join("\n");
  const open = text.search(/\b(test|it)(\.\w+)?\s*\(/);
  if (open < 0) return undefined;
  let depth = 0;
  let quote: string | undefined;
  for (let i = text.indexOf("(", open); i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = undefined;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") {
      depth--;
      if (depth === 0) {
        const end = text.indexOf("\n", i);
        return text.slice(0, end < 0 ? undefined : end).split("\n").slice(0, MAX_SOURCE_LINES).join("\n");
      }
    }
  }
  return lines.slice(at, at + MAX_SOURCE_LINES).join("\n");
}

/** What a failing test stopped on, read from the runner's output: its error and assertion lines. */
export function failureExcerpt(output: string, name: string): string | undefined {
  const key = testKey(name);
  const lines = output.split(/\r?\n/);
  const marker = /^\s*not ok \d+ - |^(FAIL|ERROR): |^_{3,} .* _{3,}$|^(FAILED|ERROR) \S+::/;
  const start = lines.findIndex(line => marker.test(line) && line.includes(key));
  if (start < 0) return undefined;
  const kept: string[] = [];
  for (let i = start + 1; i < lines.length && i < start + 60; i++) {
    const line = lines[i];
    if (marker.test(line) || /^\s*ok \d+ - |^={5,}|^-{5,}$|^Ran \d+ test/.test(line)) {
      if (kept.length > 0 || !/^-{5,}$/.test(line)) break;
      continue;
    }
    if (/duration_ms|location:|^\s*at |node:internal|failureType|^\s*type: |^\s*code: |^\s*stack: |^\s*\.\.\.$|^\s*---$/.test(line)) continue;
    if (/error|Error|expected|actual|assert|^\s*[+-] |^E\s|!=|==|raise|Exception|\bnot\b/i.test(line)) kept.push(line.replace(/\s+$/, ""));
    if (kept.length >= 10) break;
  }
  const text = kept.join("\n").trim();
  return text ? (text.length > 700 ? `${text.slice(0, 700)} …` : text) : undefined;
}

/**
 * A failure that says the test itself could not run as written (a name the code does not have, a
 * module it cannot import, a syntax error) is the file's problem, not the code's.
 */
function brokenTest(excerpt: string | undefined): boolean {
  return !!excerpt && /\b(is not a function|is not defined|is not a constructor|Cannot find module|ERR_MODULE_NOT_FOUND|does not provide an export named|SyntaxError|ImportError|ModuleNotFoundError|cannot import name|NameError|has no attribute|unexpected keyword argument|positional argument)\b/.test(excerpt);
}

export interface AcceptanceRun {
  /** The acceptance file's path and text. */
  path: string;
  file: string;
  /** The command, as the person would run it in the workspace. */
  command: string;
  outcome: TestOutcome;
  output: string;
}

/**
 * The review finding for an acceptance run, or undefined when it has nothing to say: every test of
 * the file passed, none of them ran, none passed (the file more likely misread the code than the
 * code missed everything), or the only failures are the file's own.
 */
export function acceptanceFinding(run: AcceptanceRun): string | undefined {
  const mine = addedTests([...run.outcome.passed, ...run.outcome.failed], [{ before: "", after: run.file }]);
  const passed = mine.filter(name => run.outcome.passed.includes(name));
  const failed = mine
    .filter(name => run.outcome.failed.includes(name))
    .map(name => ({ name, excerpt: run.outcome.errors?.[name] ?? failureExcerpt(run.output, name) }))
    .filter(f => !brokenTest(f.excerpt));
  if (failed.length === 0 || passed.length === 0 || failed.length > MAX_FAILURES) return undefined;
  const named = failed.slice(0, MAX_FAILURES_NAMED).map(f => {
    const source = testSource(run.file, f.name);
    return [
      `\`${testKey(f.name)}\`:`,
      ...(source ? ["```", source, "```"] : []),
      ...(f.excerpt ? ["It stopped on:", "```", f.excerpt, "```"] : [])
    ].join("\n");
  });
  const more = failed.length > MAX_FAILURES_NAMED ? `\n(${failed.length - MAX_FAILURES_NAMED} more failed.)` : "";
  return [
    `COMU had a separate request, which saw the request and your code but not this conversation, write tests from the request alone (\`${run.path}\`), and ran them on your code in a copy of the project with \`${run.command}\`. ${passed.length} of ${passed.length + failed.length} passed; these failed:`,
    "",
    named.join("\n\n") + more,
    "",
    "These tests are another reading of the request, and can be wrong themselves. For each one, find the sentence of the request it checks. If the request does ask for that, your code misses it: fix the code, and add a test like it to the project's tests. If the request does not ask for it, or the test calls the code wrongly, leave the code as it is and say so in your report."
  ].join("\n");
}
