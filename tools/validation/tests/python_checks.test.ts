import { describe, it, expect, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { ProjectDetector } from "../src/project_detector";
import { CommandResolver } from "../src/command_resolver";

/**
 * Python projects are checked with what the machine has. Before, a Python project was only one with
 * a pyproject.toml or requirements.txt, and its tests were always `pytest`: a plain package with a
 * tests folder, or any machine without pytest, was left unchecked and the task reported as failed.
 */
const made: string[] = [];
function project(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-py-"));
  made.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

afterEach(() => {
  for (const d of made.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("recognising a Python project", () => {
  it("from its packaging files, as before", () => {
    expect(ProjectDetector.detect(project({ "pyproject.toml": "" }))).toBe("Python");
    expect(ProjectDetector.detect(project({ "setup.py": "" }))).toBe("Python");
  });

  it("from plain sources or a tests folder of test files", () => {
    expect(ProjectDetector.detect(project({ "dedupe.py": "" }))).toBe("Python");
    expect(ProjectDetector.detect(project({ "pkg/__init__.py": "", "tests/test_pkg.py": "" }))).toBe("Python");
    expect(ProjectDetector.detect(project({ "notes/readme.txt": "" }))).toBe("Unknown");
  });

  it("a package.json still makes it a Node project", () => {
    expect(ProjectDetector.detect(project({ "package.json": "{}", "tool.py": "" }))).toBe("Node");
  });
});

describe("the test command for a Python project", () => {
  const withPath = <T>(value: string, fn: () => T): T => {
    const saved = process.env.PATH;
    process.env.PATH = value;
    try {
      return fn();
    } finally {
      process.env.PATH = saved;
    }
  };

  it("is the standard library's unittest, from the tests folder, when pytest is not installed", () => {
    const dir = project({ "shop/__init__.py": "", "tests/__init__.py": "", "tests/test_shop.py": "" });
    const plan = withPath(path.join(dir, "no-bin"), () => CommandResolver.resolve({ cwd: dir, target: "test" } as any));
    expect(plan?.executable).toBe(process.platform === "win32" ? "python" : "python3");
    expect(plan?.args).toEqual(["-m", "unittest", "discover", "-s", "tests", "-t", "."]);
  });

  it("is pytest when it is installed", () => {
    const dir = project({ "app.py": "" });
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, process.platform === "win32" ? "pytest.exe" : "pytest"), "");
    const plan = withPath(bin, () => CommandResolver.resolve({ cwd: dir, target: "test" } as any));
    expect(plan?.executable).toBe("pytest");
  });
});
