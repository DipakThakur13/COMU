import { addedTests, testKey, type TestOutcome } from "./loop_support.js";

/**
 * Acceptance tests written from the request alone (decision 0026).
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
const MAX_SOURCE_LINES = 40;

export const ACCEPTANCE_SYSTEM_PROMPT = [
  "You check other people's work by writing tests for it.",
  "You get the request a developer was given, the code they wrote for it, and one of the project's test files. Write one new test file that checks what the request asks for.",
  "- Take every expected value from the request, never from the code: the code may be wrong, and these tests are there to find out.",
  "- Write a test for each thing the request says must happen, and for each case it spells out: an input, an error, an edge, an example it gives. When a sentence asks for two things at once, check both.",
  "- Test only what the request says. Where it leaves something open, leave it out.",
  "- Use the test file's language, test framework, imports and helpers, so that the same command runs your file. Read the code only for names, signatures and how to call it.",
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

/** The request for the acceptance test file. */
export function acceptancePrompt(inputs: AcceptanceInputs): string {
  const parts: string[] = ["The request the developer was given:", "", inputs.request.trim(), "", "The code they changed, as it is now:"];
  let budget = MAX_CODE_CHARS;
  for (const file of inputs.code) {
    if (budget <= 0) {
      parts.push("", `\`${file.path}\` (not shown)`);
      continue;
    }
    const shown = clip(file.content, Math.min(MAX_CODE_FILE_CHARS, budget));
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

/** The test file in the answer: its first fenced code block, or undefined when it has none. */
export function acceptanceFileFrom(answer: string): string | undefined {
  const m = answer.match(/```[^\n`]*\n([\s\S]*?)\n```/);
  const file = m?.[1];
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
  // A filter on test names would leave the new file's tests out.
  const unfiltered = command.replace(/\s--test-name-pattern(?:=|\s+)(?:"[^"]*"|'[^']*'|\S+)/g, "").replace(/\s-k\s+(?:"[^"]*"|'[^']*'|\S+)/g, "");
  // The file by path, with any `::test` after it dropped.
  const pathAt = new RegExp(`(^|[\\s'"=/])${escapeRegExp(testPath)}(?:::\\S*)?(?=$|[\\s'";|&)])`);
  if (pathAt.test(unfiltered)) return unfiltered.replace(pathAt, (_all, before: string) => `${before}${newPath}`);
  // A Python module, with any `.Class.test` after it dropped.
  if (testPath.endsWith(".py")) {
    const module = testPath.slice(0, -3).split("/").join(".");
    const moduleAt = new RegExp(`(^|\\s)${escapeRegExp(module)}(?:\\.[\\w.]+)?(?=$|[\\s;|&])`);
    if (moduleAt.test(unfiltered)) return unfiltered.replace(moduleAt, (_all, before: string) => `${before}${newPath.slice(0, -3).split("/").join(".")}`);
  }
  return command;
}

/** Whether the command names a test file (by path or Python module), so the acceptance file can take its place. */
export function commandNamesTest(command: string, testPath: string): boolean {
  return acceptanceCommand(command, testPath, "\u0000") !== command;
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
  if (failed.length === 0 || passed.length === 0) return undefined;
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
