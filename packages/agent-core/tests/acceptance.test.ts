import { describe, it, expect } from "vitest";
import {
  ACCEPTANCE_SYSTEM_PROMPT,
  acceptanceCommand,
  acceptanceFileFrom,
  acceptanceFinding,
  acceptancePath,
  acceptancePrompt,
  commandNamesTest,
  failureExcerpt,
  writeAcceptanceFile,
  testSource
} from "../src/acceptance.js";
import { fullOutputCommand, testOutcome } from "../src/loop_support.js";

describe("where the acceptance file goes and how it runs", () => {
  it("sits beside the test file it imitates, named so the same discovery finds it", () => {
    expect(acceptancePath("test/queue.test.js")).toBe("test/queue.comu-acceptance.test.js");
    expect(acceptancePath("test/routes.test.ts")).toBe("test/routes.comu-acceptance.test.ts");
    expect(acceptancePath("spec/a.spec.mjs")).toBe("spec/a.comu-acceptance.spec.mjs");
    expect(acceptancePath("test/helpers.js")).toBe("test/helpers.comu-acceptance.test.js");
    expect(acceptancePath("tests/test_wrap.py")).toBe("tests/test_comu_acceptance.py");
    expect(acceptancePath("test_wrap.py")).toBe("test_comu_acceptance.py");
  });

  it("takes the imitated file's place in the last test command, by path or by module", () => {
    expect(acceptanceCommand("cd /w && node --test test/queue.test.js 2>&1", "test/queue.test.js", "test/queue.comu-acceptance.test.js")).toBe(
      "cd /w && node --test test/queue.comu-acceptance.test.js 2>&1"
    );
    expect(acceptanceCommand("node --test /w/test/queue.test.js test/other.test.js", "test/queue.test.js", "test/q.x.test.js")).toBe(
      "node --test /w/test/q.x.test.js test/other.test.js"
    );
    expect(acceptanceCommand("python3 -m unittest tests.test_schedule", "tests/test_schedule.py", "tests/test_comu_acceptance.py")).toBe(
      "python3 -m unittest -v tests.test_comu_acceptance"
    );
    expect(acceptanceCommand("python3 -m unittest tests.test_schedule.ScheduleTest.test_x -v", "tests/test_schedule.py", "tests/test_comu_acceptance.py")).toBe(
      "python3 -m unittest tests.test_comu_acceptance -v"
    );
    expect(acceptanceCommand("python3 -m pytest tests/test_config.py::test_a -v", "tests/test_config.py", "tests/test_comu_acceptance.py")).toBe(
      "python3 -m pytest tests/test_comu_acceptance.py -v"
    );
    expect(acceptanceCommand('node --test --test-name-pattern="a b" test/q.test.js', "test/q.test.js", "test/q.n.test.js")).toBe("node --test test/q.n.test.js");
    // The first fresh run's py-logsum: the last test command kept five lines, none naming a test.
    expect(acceptanceCommand("cd /w && python3 -m pytest tests/test_a.py -v 2>&1 | tail -5", "tests/test_a.py", "tests/test_comu_acceptance.py")).toBe(
      "cd /w && python3 -m pytest tests/test_comu_acceptance.py -v 2>&1"
    );
    expect(acceptanceCommand("npm test 2>&1 | head -n 40 | tail -20", "test/q.test.js", "test/q.n.test.js")).toBe("npm test 2>&1");
  });

  it("leaves a command that names no test file as it is: its discovery finds the new file", () => {
    expect(acceptanceCommand("npm test", "test/q.test.js", "test/q.n.test.js")).toBe("npm test");
    expect(acceptanceCommand("node --test test/*.test.ts", "test/q.test.ts", "test/q.n.test.ts")).toBe("node --test test/*.test.ts");
    expect(acceptanceCommand("python3 -m pytest -q", "tests/test_a.py", "tests/test_comu_acceptance.py")).toBe("python3 -m pytest -q");
    expect(acceptanceCommand("python3 -m unittest discover -s tests", "tests/test_a.py", "tests/test_comu_acceptance.py")).toBe("python3 -m unittest discover -v -s tests");
    expect(acceptanceCommand("cd /w && python -m unittest discover -s tests --verbose", "tests/test_a.py", "tests/test_comu_acceptance.py")).toBe(
      "cd /w && python -m unittest discover -s tests --verbose"
    );
    expect(commandNamesTest("node --test test/q.test.js", "test/q.test.js")).toBe(true);
    expect(commandNamesTest("node --test test/q.test.js", "test/other.test.js")).toBe(false);
    expect(commandNamesTest("node --test test/q.test.js.bak", "test/q.test.js")).toBe(false);
  });
});

describe("the request for the acceptance file", () => {
  it("gives the request, the code and the test file to imitate, and where the file will be saved", () => {
    const prompt = acceptancePrompt({
      request: "Make `add` reject when the task throws.",
      code: [{ path: "src/queue.js", content: "export function createQueue() {}\n" }],
      testFile: { path: "test/queue.test.js", content: 'import test from "node:test";\n' },
      newPath: "test/queue.comu-acceptance.test.js"
    });
    expect(prompt).toContain("Make `add` reject when the task throws.");
    expect(prompt).toContain("`src/queue.js`:\n```\nexport function createQueue() {}");
    expect(prompt).toContain("`test/queue.test.js`:\n```\nimport test");
    expect(prompt).toContain("saved as `test/queue.comu-acceptance.test.js`");
    expect(prompt).toContain("An outline of the code they changed");
    expect(ACCEPTANCE_SYSTEM_PROMPT).toContain("Take every expected value from the request");
  });

  it("cuts a long file and names the files past the budget without their text", () => {
    const big = "x".repeat(30_000);
    const prompt = acceptancePrompt({
      request: "r",
      code: [{ path: "a.js", content: big }, { path: "b.js", content: big }, { path: "c.js", content: big }, { path: "d.js", content: big }],
      testFile: { path: "t.test.js", content: "" },
      newPath: "t.n.test.js"
    });
    expect(prompt).toContain("more characters not shown");
    expect(prompt).toContain("`d.js` (not shown)");
    expect(prompt.length).toBeLessThan(45_000);
  });

  it("reads the file from the answer's first fenced block", () => {
    expect(acceptanceFileFrom("Here:\n```js\nimport test from 'node:test';\ntest('a', () => {});\n```\nDone.")).toBe("import test from 'node:test';\ntest('a', () => {});\n");
    expect(acceptanceFileFrom("```python\nimport unittest\n```")).toBe("import unittest\n");
    expect(acceptanceFileFrom("No code here.")).toBeUndefined();
    expect(acceptanceFileFrom("```\n\n```")).toBeUndefined();
  });

  it("asks again after an answer cut off at the limit, whatever text it holds", async () => {
    const answers = [
      { text: 'import unittest\n\nclass T(unittest.TestCase):\n    def test_a(self):\n        self.assertEqual(f(', truncated: true },
      { text: "```python\nimport unittest\n```" }
    ];
    const asked: number[] = [];
    const file = await writeAcceptanceFile(async messages => {
      asked.push(messages.length);
      return answers[asked.length - 1]!;
    }, "prompt");
    expect(file).toBe("import unittest\n");
    expect(asked).toEqual([1, 3]);
  });

  it("reads a file whose first line is glued to the fence, or that comes without one", () => {
    expect(acceptanceFileFrom('Cases:\n1. a\n\n```import { test } from "node:test";\ntest("a", () => {});\n```')).toBe('import { test } from "node:test";\ntest("a", () => {});\n');
    expect(acceptanceFileFrom('import { test } from "node:test";\nimport assert from "node:assert/strict";\n\ntest("a", () => {});\n')).toBe(
      'import { test } from "node:test";\nimport assert from "node:assert/strict";\n\ntest("a", () => {});\n'
    );
    expect(acceptanceFileFrom("Plan:\n- one case\n\nimport unittest\nfrom tool import run\n\nclass T(unittest.TestCase):\n    def test_a(self):\n        pass\n")).toBe(
      "import unittest\nfrom tool import run\n\nclass T(unittest.TestCase):\n    def test_a(self):\n        pass\n"
    );
    expect(acceptanceFileFrom("I would import the module and test it.")).toBeUndefined();
  });
});

const JS_FILE = `import test from "node:test";
import assert from "node:assert/strict";
import { createQueue } from "../src/queue.js";

test("resolves with what the task returns", async () => {
  const q = createQueue(1);
  assert.equal(await q.add(() => 1), 1);
});

test("a task that throws straight away rejects, and the queue goes on", async () => {
  const q = createQueue(1);
  await assert.rejects(q.add(() => { throw new Error("now"); }), /now/);
  assert.equal(await q.add(async () => "next"), "next");
});
`;

const TAP = `TAP version 13
# Subtest: resolves with what the task returns
ok 1 - resolves with what the task returns
  ---
  duration_ms: 1.2
  ...
# Subtest: a task that throws straight away rejects, and the queue goes on
not ok 2 - a task that throws straight away rejects, and the queue goes on
  ---
  duration_ms: 30001.5
  location: '/w/test/queue.comu-acceptance.test.js:10:1'
  failureType: 'testCodeFailure'
  error: 'test timed out after 30000ms'
  code: 'ERR_TEST_FAILURE'
  stack: |-
    at node:internal/test_runner
  ...
1..2
# tests 2
# pass 1
# fail 1
`;

describe("reading the acceptance run", () => {
  it("finds a test's source in a JavaScript or Python file", () => {
    const js = testSource(JS_FILE, "a task that throws straight away rejects, and the queue goes on");
    expect(js?.startsWith('test("a task that throws straight away')).toBe(true);
    expect(js?.trim().endsWith("});")).toBe(true);
    expect(js).not.toContain("resolves with what");
    const py = "import unittest\n\nclass T(unittest.TestCase):\n    def test_skips(self):\n        self.assertEqual(1, 1)\n\n    def test_other(self):\n        pass\n";
    expect(testSource(py, "test_skips (tests.test_comu_acceptance.T.test_skips)")).toBe("    def test_skips(self):\n        self.assertEqual(1, 1)");
    expect(testSource(py, "tests/test_comu_acceptance.py::T::test_other")).toBe("    def test_other(self):\n        pass");
  });

  it("keeps a failure's error lines and drops locations and stacks", () => {
    const excerpt = failureExcerpt(TAP, "a task that throws straight away rejects, and the queue goes on");
    expect(excerpt).toContain("test timed out after 30000ms");
    expect(excerpt).not.toContain("location");
    expect(excerpt).not.toContain("node:internal");
    const unittest = "FAIL: test_skips (tests.test_x.T.test_skips)\n----------------------------------------------------------------------\nTraceback (most recent call last):\n  File \"x.py\", line 5, in test_skips\n    self.assertEqual(parse(''), [])\nAssertionError: Lists differ: [['']] != []\n\n----------------------------------------------------------------------\nRan 3 tests";
    expect(failureExcerpt(unittest, "test_skips (tests.test_x.T.test_skips)")).toContain("AssertionError: Lists differ: [['']] != []");
  });

  it("names the failing tests with their source and what they stopped on", () => {
    const finding = acceptanceFinding({
      path: "test/queue.comu-acceptance.test.js",
      file: JS_FILE,
      command: "node --test test/queue.comu-acceptance.test.js",
      outcome: testOutcome(TAP)!,
      output: TAP
    });
    expect(finding).toContain("1 of 2 passed; these failed:");
    expect(finding).toContain("`a task that throws straight away rejects, and the queue goes on`:");
    expect(finding).toContain('await assert.rejects(q.add(() => { throw new Error("now"); }), /now/);');
    expect(finding).toContain("test timed out after 30000ms");
    expect(finding).toContain("can be wrong themselves");
  });

  it("says nothing when every test passed, when none did, or when the failures are the file's own", () => {
    const allPass = TAP.replace("not ok 2", "ok 2");
    expect(acceptanceFinding({ path: "p", file: JS_FILE, command: "c", outcome: testOutcome(allPass)!, output: allPass })).toBeUndefined();
    const nonePass = TAP.replace("ok 1 - resolves", "not ok 1 - resolves");
    expect(acceptanceFinding({ path: "p", file: JS_FILE, command: "c", outcome: testOutcome(nonePass)!, output: nonePass })).toBeUndefined();
    const ownFault = TAP.replace("test timed out after 30000ms", "q.addTask is not a function");
    expect(acceptanceFinding({ path: "p", file: JS_FILE, command: "c", outcome: testOutcome(ownFault)!, output: ownFault })).toBeUndefined();
  });

  it("says nothing when more than two of its tests fail: the reader more likely misread the code", () => {
    const names = ["adds an item", "removes an item", "keeps the order", "clears everything"];
    const file = `import test from "node:test";\n${names.map(n => `test("${n}", () => {});`).join("\n")}\n`;
    const tap = (failing: number) =>
      `TAP version 13\n${names.map((n, i) => `${i < failing ? "not ok" : "ok"} ${i + 1} - ${n}\n  ---\n  error: 'boom ${n}'\n  ...`).join("\n")}\n1..4\n# tests 4\n`;
    const run = (failing: number) => acceptanceFinding({ path: "p", file, command: "c", outcome: testOutcome(tap(failing))!, output: tap(failing) });
    expect(run(2)).toContain("2 of 4 passed");
    expect(run(3)).toBeUndefined();
  });

  it("counts only the acceptance file's tests, not the project's run beside them", () => {
    const mixed = TAP.replace("1..2", "ok 3 - an old project test\n1..3");
    const finding = acceptanceFinding({ path: "p", file: JS_FILE, command: "npm test", outcome: testOutcome(mixed)!, output: mixed });
    expect(finding).toContain("1 of 2 passed");
  });
});

describe("a test command with its output cut short", () => {
  it("loses the tail and head pipes at its end, and keeps the rest", () => {
    expect(fullOutputCommand("node --test 2>&1 | tail -20")).toBe("node --test 2>&1");
    expect(fullOutputCommand("pytest -q | tail -n 5 | head -3")).toBe("pytest -q");
    expect(fullOutputCommand("pytest -q | grep FAIL")).toBe("pytest -q | grep FAIL");
    expect(fullOutputCommand("npm test")).toBe("npm test");
  });
});

