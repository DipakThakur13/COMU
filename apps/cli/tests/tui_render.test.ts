import { describe, it, expect } from "vitest";
import { createInitialSessionState, reduceEvent, startTask, type SessionState } from "@comu/ui-state";
import { Paint } from "../src/render";
import { decodeKeys } from "../src/tui/keys";
import { edit, emptyEditor, insert, submitted } from "../src/tui/editor";
import { renderScreen, type TuiView } from "../src/tui/screen";
import { fit, stripAnsi, truncate, visibleWidth, wrap } from "../src/tui/text";

const plain = new Paint(false);
const colour = new Paint(true);

describe("text in columns", () => {
  it("measures what a terminal draws: colour takes nothing, wide characters take two", () => {
    expect(visibleWidth("\u001b[1mbold\u001b[0m")).toBe(4);
    expect(visibleWidth("日本")).toBe(4);
    expect(visibleWidth("é")).toBe(1);
    expect(visibleWidth("✅")).toBe(1);
    expect(visibleWidth("🎉")).toBe(2);
  });

  it("cuts to a width without splitting a colour code or a wide character", () => {
    const cut = truncate("\u001b[31mabcdefgh\u001b[0m", 5);
    expect(stripAnsi(cut)).toBe("abcd…");
    expect(cut.endsWith("\u001b[0m")).toBe(true);
    expect(visibleWidth(truncate("日本語テキスト", 5))).toBeLessThanOrEqual(5);
    expect(fit("ab", 4)).toBe("ab  ");
  });

  it("wraps at spaces, breaks words longer than a line, and keeps blank lines", () => {
    expect(wrap("the quick brown fox", 9)).toEqual(["the quick", "brown fox"]);
    expect(wrap("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
    expect(wrap("one\n\ntwo", 10)).toEqual(["one", "", "two"]);
  });
});

describe("keys", () => {
  it("decodes what terminals send", () => {
    expect(decodeKeys("hi\r").map(k => k.name)).toEqual(["char", "enter"]);
    expect(decodeKeys("\u001b[A\u001b[B\u001b[Z\u001b[5~\u001b\r\u007f\u001b").map(k => k.name)).toEqual(["up", "down", "backtab", "pageup", "newline", "backspace", "escape"]);
    expect(decodeKeys("\u0003\u0004")).toEqual([{ name: "ctrl-c" }, { name: "ctrl-d" }]);
  });

  it("keeps pasted text whole, newlines included, so a paste never sends", () => {
    expect(decodeKeys("\u001b[200~line one\r\nline two\u001b[201~")).toEqual([{ name: "paste", text: "line one\nline two" }]);
  });

  it("skips escape sequences it does not know rather than typing them", () => {
    expect(decodeKeys("\u001b[99;9xa")).toEqual([{ name: "char", text: "a" }]);
  });
});

describe("the prompt being written", () => {
  it("edits at the cursor, by character and by word", () => {
    let e = insert(emptyEditor(), "fix the test");
    e = edit(e, { name: "wordleft" })!;
    e = insert(e, "failing ");
    expect(e.text).toBe("fix the failing test");
    e = edit(e, { name: "deleteword" })!;
    expect(e.text).toBe("fix the test");
    e = edit(e, { name: "killback" })!;
    expect(e).toMatchObject({ text: "test", cursor: 0 });
  });

  it("steps back through earlier prompts, and returns to the draft", () => {
    let e = submitted(insert(emptyEditor(), "first"));
    e = submitted(insert(e, "second"));
    e = insert(e, "draft");
    e = edit(e, { name: "up" })!;
    expect(e.text).toBe("second");
    e = edit(e, { name: "up" })!;
    expect(e.text).toBe("first");
    e = edit(e, { name: "down" })!;
    e = edit(e, { name: "down" })!;
    expect(e.text).toBe("draft");
  });
});

/** A session with a finished turn: a read, an edit, an answer, the outcome. */
function sessionWithTurn(): SessionState {
  let s = startTask(createInitialSessionState("ask"), { taskId: "t1", prompt: "fix the failing test in parser.ts", autonomy: "ask", mode: "AGENT" });
  const ev = (type: string, extra: Record<string, unknown> = {}) => ({ type, eventId: `${type}-${Math.random()}`, taskId: "t1", timestamp: "2026-11-29T10:00:00.000Z", ...extra }) as any;
  for (const e of [
    ev("tool.completed", { tool: "read_file", target: "src/parser.ts", toolCallId: "r1", result: { lineCount: 120 } }),
    ev("change.created", { path: "src/parser.ts", operation: "MODIFY", additions: 3, deletions: 1 }),
    ev("tool.completed", { tool: "edit_file", target: "src/parser.ts", toolCallId: "e1", result: { success: true } }),
    ev("task.completed", { finalText: "Fixed the off-by-one in parse().", verification: "PASSED" })
  ]) {
    s = reduceEvent(s, e);
  }
  return s;
}

const view = (over: Partial<TuiView> = {}): TuiView => ({
  state: sessionWithTurn(),
  header: ["gpt-4o", "agent", "ask before edits", "sandboxed", "~/repo"],
  editor: emptyEditor(),
  notices: [],
  scroll: 0,
  now: Date.parse("2026-11-29T10:00:05.000Z"),
  ...over
});

describe("the screen", () => {
  it("is always exactly the terminal's size, at any size, with no line wider than it", () => {
    for (const [width, height] of [[80, 24], [40, 12], [120, 50], [20, 8]]) {
      for (const paint of [plain, colour]) {
        const { lines } = renderScreen(view({ editor: insert(emptyEditor(), "a long prompt ".repeat(20)) }), width, height, paint);
        expect(lines).toHaveLength(height);
        for (const line of lines) expect(visibleWidth(line)).toBe(width);
      }
    }
  });

  it("shows the thread as the panel does: the prompt, the work as a timeline, the answer, the outcome", () => {
    const lines = renderScreen(view(), 80, 24, plain).lines;
    const text = lines.join("\n");
    expect(text).toContain("comu gpt-4o · agent · ask before edits · sandboxed · ~/repo");
    expect(text).toContain("▌ fix the failing test in parser.ts");
    // Consecutive steps share a rail, and each one's measure sits at the right edge.
    const read = lines.find(line => line.includes("Read parser.ts"))!;
    const edited = lines.find(line => line.includes("Edited parser.ts"))!;
    expect(read).toMatch(/^┌ Read parser\.ts\s+120 lines\s*$/);
    expect(edited).toMatch(/^└ Edited parser\.ts\s+\+3 −1\s*$/);
    expect(read.trimEnd()).toHaveLength(80);
    expect(lines.indexOf(edited)).toBe(lines.indexOf(read) + 1);
    // COMU's words are plain prose; the turn ends with a glyph that says how.
    expect(text).toContain("  Fixed the off-by-one in parse().");
    expect(text).toMatch(/✓ Task complete/);
  });

  it("puts the cursor where the text is, and shows the live line while the task runs", () => {
    const running = startTask(createInitialSessionState("ask"), { taskId: "t2", prompt: "go", autonomy: "ask" });
    const state = { ...running, timing: { ...running.timing, startedAt: Date.parse("2026-11-29T10:00:00.000Z") }, live: { label: "Reading parser.ts", startedAt: "2026-11-29T10:00:03.000Z" } };
    const rendered = renderScreen(view({ state, editor: insert(emptyEditor(), "abc") }), 60, 20, plain);
    expect(rendered.lines.join("\n")).toContain("● Reading parser.ts… (5s · esc to stop)");
    const row = rendered.lines[rendered.cursor!.row];
    expect(row.slice(rendered.cursor!.column - 3, rendered.cursor!.column)).toBe("abc");
  });

  it("follows the end of the thread, and says how much is below when scrolled up", () => {
    const notices = Array.from({ length: 40 }, (_, i) => `notice ${i + 1}`);
    const atEnd = renderScreen(view({ notices }), 60, 16, plain);
    expect(atEnd.lines.join("\n")).toContain("notice 40");
    const up = renderScreen(view({ notices, scroll: 10 }), 60, 16, plain);
    expect(up.lines.join("\n")).not.toContain("notice 40");
    expect(up.lines.join("\n")).toContain("10 more lines below");
    // Scrolling past the top stops at the top.
    expect(renderScreen(view({ notices, scroll: 10_000 }), 60, 16, plain).maxScroll).toBeGreaterThan(0);
  });

  it("asks with a choice in place of the prompt box, the selected answer marked", () => {
    const rendered = renderScreen(
      view({ choice: { question: ["Run npm install outside the sandbox?"], options: [{ label: "Yes" }, { label: "No" }], selected: 1 } }),
      60,
      16,
      plain
    );
    const text = rendered.lines.join("\n");
    expect(text).toContain("Run npm install outside the sandbox?");
    expect(text).toContain("  1. Yes");
    expect(text).toContain("❯ 2. No");
    expect(text).not.toContain("╭");
    expect(rendered.cursor).toBeUndefined();
  });
});

describe("a long question", () => {
  it("is a window that scrolls, saying what is above and below, with the answers always in view", () => {
    const question = ["Make this edit to big.ts?", ...Array.from({ length: 60 }, (_, i) => `+line ${i + 1}`)];
    const choice = { question, options: [{ label: "Yes" }, { label: "No" }], selected: 0 };
    const top = renderScreen(view({ choice }), 80, 24, plain).lines.join("\n");
    expect(top).toContain("Make this edit to big.ts?");
    expect(top).toMatch(/↓ \d+ more below · pgup\/pgdn to read it all/);
    expect(top).toContain("❯ 1. Yes");
    const end = renderScreen(view({ choice: { ...choice, offset: 1000 } }), 80, 24, plain).lines.join("\n");
    expect(end).toContain("+line 60");
    expect(end).toMatch(/↑ \d+ above · pgup\/pgdn/);
    expect(end).toContain("2. No");
  });
});
