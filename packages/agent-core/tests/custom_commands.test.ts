import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expandCommand, findCommand, loadCustomCommands, parseInvocation, splitArguments } from "../src/custom_commands";

let root: string;
let home: string;
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "comu-cmd-ws-"));
  home = fs.mkdtempSync(path.join(os.tmpdir(), "comu-cmd-home-"));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(home, { recursive: true, force: true });
});

const load = () => loadCustomCommands({ workspaceRoot: root, home, env: {} });

describe("custom slash commands", () => {
  it("are read from the project's and the person's folders, in both layouts, the project's first", () => {
    write(path.join(root, ".comu/commands/review.md"), "---\ndescription: Review a file for bugs\nargument-hint: <file>\nmode: ask\n---\nReview $ARGUMENTS for bugs.\n");
    write(path.join(root, ".claude/commands/frontend/component.md"), "Make a React component named $1 in $2.");
    write(path.join(home, ".config/comu/commands/standup.md"), "Summarise yesterday's commits.");
    write(path.join(home, ".claude/commands/review.md"), "The person's own review, shadowed by the project's.");
    const { commands, problems } = load();
    expect(commands.map(c => [c.name, c.source])).toEqual([
      ["review", "project"],
      ["frontend:component", "project"],
      ["standup", "user"]
    ]);
    expect(commands[0]).toMatchObject({ description: "Review a file for bugs", argumentHint: "<file>", mode: "ASK", body: "Review $ARGUMENTS for bugs." });
    expect(problems).toEqual([]);
  });

  it("leaves out what cannot be a command, and says why", () => {
    write(path.join(root, ".comu/commands/undo.md"), "Shadow the built-in.");
    write(path.join(root, ".comu/commands/bad name.md"), "x");
    write(path.join(root, ".comu/commands/empty.md"), "---\ndescription: nothing\n---\n");
    write(path.join(root, ".comu/commands/huge.md"), "x".repeat(70 * 1024));
    const { commands, problems } = load();
    expect(commands).toEqual([]);
    expect(problems.join("\n")).toMatch(/\/undo is one of COMU's own commands/);
    expect(problems.join("\n")).toMatch(/"bad name" is not a command name/);
    expect(problems.join("\n")).toMatch(/has no prompt/);
    expect(problems.join("\n")).toMatch(/larger than 64 KB/);
  });

  it("expands what was typed into the prompt, starting with the invocation", () => {
    write(path.join(root, ".comu/commands/review.md"), "Review $ARGUMENTS for bugs.");
    write(path.join(root, ".comu/commands/component.md"), "Make a component named $1 in $2 ($3).");
    write(path.join(root, ".comu/commands/standup.md"), "Summarise yesterday's commits.");
    const set = load();
    const review = findCommand(set, "/Review src/order.ts")!;
    expect(expandCommand(review.command, review.args)).toBe("/review src/order.ts\n\nReview src/order.ts for bugs.");
    const component = findCommand(set, '/component Cart "src/shop parts"')!;
    expect(expandCommand(component.command, component.args)).toBe('/component Cart "src/shop parts"\n\nMake a component named Cart in src/shop parts ().');
    // With no placeholder, what was typed follows the prompt.
    const standup = findCommand(set, "/standup only the API")!;
    expect(expandCommand(standup.command, standup.args)).toBe("/standup only the API\n\nSummarise yesterday's commits.\n\nonly the API");
    expect(findCommand(set, "/missing x")).toBeUndefined();
    expect(findCommand(set, "please /review x")).toBeUndefined();
  });

  it("reads invocations and their words", () => {
    expect(parseInvocation("/frontend:component Cart")).toEqual({ name: "frontend:component", args: "Cart" });
    expect(parseInvocation("/review\nline two")).toEqual({ name: "review", args: "line two" });
    expect(parseInvocation("not a command")).toBeUndefined();
    expect(splitArguments(`a "b c" 'd e' f`)).toEqual(["a", "b c", "d e", "f"]);
  });
});
