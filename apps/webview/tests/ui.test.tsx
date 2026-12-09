// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act, within } from "@testing-library/react";
import { createInitialSessionState, reduceEvent, SessionState, threadEntries } from "@comu/ui-state";
import type { AgentEvent } from "@comu/protocol";
import { TopBar } from "../src/components/chat/TopBar.js";
import { PromptBox } from "../src/components/chat/PromptBox.js";
import { Conversation } from "../src/components/chat/Conversation.js";
import { HistoryView, LiveLine, TodoCard } from "../src/components/chat/Views.js";
import { turnFacts } from "../src/components/chat/format.js";
import { Button, ErrorBoundary, StatusPill } from "../src/components/primitives/index.js";

/**
 * jsdom has no ResizeObserver and reports every element as zero-sized. @tanstack/virtual-core
 * measures with offsetWidth/offsetHeight and observes through window.ResizeObserver, so supply
 * both and the virtualiser windows exactly as it does in the panel.
 */
class ImmediateResizeObserver {
  constructor(private readonly callback: ResizeObserverCallback) {}
  observe(target: Element) {
    const height = (target as HTMLElement).offsetHeight;
    const entry = {
      target,
      borderBoxSize: [{ inlineSize: 340, blockSize: height }]
    } as unknown as ResizeObserverEntry;
    // Asynchronous, like the real thing, so React commits before the measurement lands.
    setTimeout(() => this.callback([entry], this as unknown as ResizeObserver), 0);
  }
  unobserve() {}
  disconnect() {}
}
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = ImmediateResizeObserver;

const VIEWPORT = 600;
const ROW = 34;

function giveElementsSize() {
  for (const prop of ["offsetHeight", "clientHeight"]) {
    Object.defineProperty(HTMLElement.prototype, prop, {
      configurable: true,
      get(this: HTMLElement) {
        return this.getAttribute("data-index") !== null ? ROW : VIEWPORT;
      }
    });
  }
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 340 });
}

/** Lets effects run and the resize measurement land, as it would in a real frame. */
async function settle() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 5));
  });
}

let counter = 0;
function ev(type: string, extra: Record<string, unknown> = {}): AgentEvent {
  counter += 1;
  return { type, eventId: `e${counter}`, taskId: "t1", timestamp: "2026-09-20T10:00:00.000Z", ...extra } as AgentEvent;
}

function stateFrom(events: AgentEvent[]): SessionState {
  return events.reduce((s, e) => reduceEvent(s, e), createInitialSessionState());
}

beforeEach(() => giveElementsSize());
afterEach(() => cleanup());

describe("Primitives", () => {
  it("an icon-only button is never unlabelled", () => {
    render(<Button icon="stop" label="Stop the task" onClick={() => {}} />);
    expect(screen.getByRole("button", { name: "Stop the task" })).toBeTruthy();
  });

  it("a button with text uses its text as the accessible name", () => {
    render(<Button onClick={() => {}}>Approve</Button>);
    expect(screen.getByRole("button", { name: "Approve" })).toBeTruthy();
  });

  it("status pills render their label as text, not as an emoji", () => {
    const { container } = render(<StatusPill tone="waiting">Waiting for you</StatusPill>);
    expect(container.textContent).toContain("Waiting for you");
    // No emoji anywhere: icons are SVG so they can inherit theme colour.
    expect(/\p{Extended_Pictographic}/u.test(container.textContent || "")).toBe(false);
    expect(container.querySelector("svg")).toBeTruthy();
  });

  it("an error boundary contains a failure and names the region", () => {
    const Boom = () => {
      throw new Error("component exploded");
    };
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <div>
        <ErrorBoundary region="activity stream">
          <Boom />
        </ErrorBoundary>
        <p>still here</p>
      </div>
    );
    expect(screen.getByRole("alert").textContent).toContain("activity stream");
    expect(screen.getByText("still here")).toBeTruthy();
    spy.mockRestore();
  });
});


describe("Top bar", () => {
  function bar(over: Partial<React.ComponentProps<typeof TopBar>> = {}) {
    const props = {
      title: "Add rate limiting",
      changeCount: 0,
      hasDetails: false,
      onHistory: vi.fn(),
      onNewConversation: vi.fn(),
      onChanges: vi.fn(),
      onDetails: vi.fn(),
      onSettings: vi.fn(),
      onHostCommand: vi.fn(),
      ...over
    };
    render(<TopBar {...props} />);
    return props;
  }

  it("names the conversation by what it was first asked, with history and a new conversation beside it", () => {
    const props = bar();
    expect(screen.getByRole("heading").textContent).toBe("Add rate limiting");
    fireEvent.click(screen.getByRole("button", { name: "Conversation history" }));
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(props.onHistory).toHaveBeenCalledTimes(1);
    expect(props.onNewConversation).toHaveBeenCalledTimes(1);
  });

  it("shows COMU's mark before anything has been asked", () => {
    bar({ title: "" });
    expect(screen.getByRole("heading").querySelector("svg")).toBeTruthy();
  });

  it("reports no progress itself: only a light while working or waiting", () => {
    bar({ activity: "running" });
    expect(screen.getByRole("status", { name: "Working" })).toBeTruthy();
    cleanup();
    bar({ activity: "waiting" });
    expect(screen.getByRole("status", { name: "Waiting for you" })).toBeTruthy();
  });

  it("opens settings from the bar", () => {
    const props = bar();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(props.onSettings).toHaveBeenCalled();
  });

  it("keeps everything else one menu away: changed files, details, undo, MCP servers, a new tab", () => {
    const props = bar({ changeCount: 2, hasDetails: true });
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    const menu = screen.getByRole("menu", { name: "More" });
    const items = within(menu).getAllByRole("menuitem").map(i => i.textContent);
    expect(items).toEqual(["Changed files (2)", "Task details", "Undo last turn", "MCP servers", "Open in new tab"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /MCP servers/ }));
    expect(props.onHostCommand).toHaveBeenCalledWith("comu.mcp.showServers");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("offers task details only once there is something in them", () => {
    bar({ hasDetails: false });
    fireEvent.click(screen.getByRole("button", { name: "More" }));
    expect((screen.getByRole("menuitem", { name: /Task details/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows how many files changed, and opens them", () => {
    const props = bar({ changeCount: 3 });
    fireEvent.click(screen.getByRole("button", { name: /3/ }));
    expect(props.onChanges).toHaveBeenCalled();
  });
});

describe("History", () => {
  const now = Date.now();
  const conversations = [
    { sessionId: "a", title: "Add rate limiting", updatedAt: new Date(now - 60_000).toISOString(), turns: 3, current: true },
    { sessionId: "b", title: "Fix pagination", updatedAt: new Date(now - 30 * 3_600_000).toISOString(), turns: 2, current: false },
    { sessionId: "c", title: "Empty one", updatedAt: new Date(now).toISOString(), turns: 0, current: false }
  ];

  it("groups the conversations by when they were last used, and leaves out empty ones", () => {
    render(<HistoryView conversations={conversations} onOpen={() => {}} onBack={() => {}} onRefresh={() => {}} busy={false} />);
    expect(screen.getByRole("group", { name: "Today" }).textContent).toContain("Add rate limiting");
    expect(screen.getByRole("group", { name: /Yesterday|Previous 7 days/ }).textContent).toContain("Fix pagination");
    expect(screen.queryByText("Empty one")).toBeNull();
  });

  it("asks for the list as it opens, searches it, and opens the one clicked", () => {
    const onOpen = vi.fn();
    const onRefresh = vi.fn();
    render(<HistoryView conversations={conversations} onOpen={onOpen} onBack={() => {}} onRefresh={onRefresh} busy={false} />);
    expect(onRefresh).toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox", { name: "Search conversations" }), { target: { value: "pagin" } });
    expect(screen.queryByText("Add rate limiting")).toBeNull();
    fireEvent.click(screen.getByText("Fix pagination"));
    expect(onOpen).toHaveBeenCalledWith("b");
  });

  it("will not switch conversations while a task runs", () => {
    render(<HistoryView conversations={conversations} onOpen={() => {}} onBack={() => {}} onRefresh={() => {}} busy />);
    expect((screen.getByText("Fix pagination").closest("button") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Prompt box", () => {
  const providers = [
    {
      providerId: "nvidia",
      displayName: "NVIDIA",
      enabled: true,
      hasCredential: true,
      isLocal: false,
      status: "CONNECTED" as const,
      models: [{ id: "m1", name: "Nemotron" }]
    }
  ];

  function box(over: Partial<React.ComponentProps<typeof PromptBox>> = {}) {
    const props: React.ComponentProps<typeof PromptBox> = {
      text: "",
      onText: vi.fn(),
      onSubmit: vi.fn(),
      busy: false,
      permission: "ask",
      onPermission: vi.fn(),
      modelId: "m1",
      providers,
      onModel: vi.fn(),
      editor: {},
      attachEditor: true,
      onAttachEditor: vi.fn(),
      ...over
    };
    const view = render(<PromptBox {...props} />);
    return { props, rerender: (next: Partial<React.ComponentProps<typeof PromptBox>>) => view.rerender(<PromptBox {...props} {...next} />) };
  }

  const input = () => screen.getByRole("textbox", { name: "Prompt" });

  it("turns the send button into Stop while the task runs", () => {
    const onCancel = vi.fn();
    const { rerender } = box({ busy: true, onCancel });
    fireEvent.click(screen.getByRole("button", { name: /Stop/ }));
    expect(onCancel).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Send/ })).toBeNull();
    rerender({ busy: false, text: "go" });
    expect(screen.getByRole("button", { name: /Send/ }).hasAttribute("disabled")).toBe(false);
  });

  it("has one control for how much COMU may do, cycled with Shift+Tab", () => {
    const onPermission = vi.fn();
    box({ permission: "ask", onPermission });
    expect(screen.getByRole("button", { name: "Ask before edits" })).toBeTruthy();
    fireEvent.keyDown(input(), { key: "Tab", shiftKey: true });
    expect(onPermission).toHaveBeenCalledWith("auto");
  });

  it("offers the four permission modes in a menu, the current one checked", () => {
    const onPermission = vi.fn();
    box({ permission: "plan", onPermission });
    fireEvent.click(screen.getByRole("button", { name: "Plan mode" }));
    const menu = screen.getByRole("menu", { name: "How much COMU may do" });
    const options = within(menu).getAllByRole("menuitemradio");
    expect(options.map(o => o.querySelector("span span")?.textContent)).toEqual(["Ask before edits", "Act without asking", "Plan mode", "Read only"]);
    expect(within(menu).getByRole("menuitemradio", { checked: true }).textContent).toContain("Plan mode");
    fireEvent.click(options[3]);
    expect(onPermission).toHaveBeenCalledWith("readonly");
  });

  it("marks the permission so it is always readable", () => {
    const { rerender } = box({ permission: "auto" });
    expect(document.querySelector('[data-permission="auto"]')).toBeTruthy();
    rerender({ permission: "readonly" });
    expect(document.querySelector('[data-permission="readonly"]')).toBeTruthy();
  });

  it("names the model on a button and changes it from a menu", () => {
    const onModel = vi.fn();
    box({ onModel });
    fireEvent.click(screen.getByRole("button", { name: /Nemotron/ }));
    fireEvent.click(within(screen.getByRole("menu", { name: "Model" })).getByRole("menuitemradio", { name: /Nemotron/ }));
    expect(onModel).toHaveBeenCalledWith("m1");
  });

  it("cannot send an empty prompt, one with no model, or one with a model no provider offers", () => {
    const onSubmit = vi.fn();
    const { rerender } = box({ onSubmit });
    expect(screen.getByRole("button", { name: /Send/ }).hasAttribute("disabled")).toBe(true);
    rerender({ text: "do something", modelId: undefined });
    expect(screen.getByRole("button", { name: /Send/ }).hasAttribute("disabled")).toBe(true);
    rerender({ text: "do something", modelId: "nvidia-nemotron-3-ultra" });
    expect(screen.getByRole("button", { name: /Choose a model/ })).toBeTruthy();
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("sends on Enter with a model a usable provider offers", () => {
    const onSubmit = vi.fn();
    box({ text: "do something", onSubmit });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("answers the question a task is waiting on, even with no model chosen", () => {
    const onSubmit = vi.fn();
    box({ text: "Make changes", modelId: undefined, answering: "What would you like me to do?", onSubmit });
    expect(input().getAttribute("placeholder")).toMatch(/answer/);
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("shows the open file and the selected lines, which go with the message until dismissed", () => {
    const onAttachEditor = vi.fn();
    const { rerender } = box({ editor: { file: { path: "src/auth/login.ts", name: "login.ts" }, selection: { startLine: 5, endLine: 16 } }, onAttachEditor });
    expect(screen.getByRole("button", { pressed: true }).textContent).toBe("login.ts12 lines");
    fireEvent.click(screen.getByRole("button", { name: "Don't send login.ts" }));
    expect(onAttachEditor).toHaveBeenCalledWith(false);
    rerender({ attachEditor: false });
    expect(screen.queryByRole("button", { name: "Don't send login.ts" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { pressed: false }));
    expect(onAttachEditor).toHaveBeenLastCalledWith(true);
  });

  it("suggests commands in sections as one is named, and completes the chosen one", () => {
    const onRequestCommands = vi.fn();
    const commands = [
      { name: "review", description: "Review a file for bugs", argumentHint: "<file>", source: "project" as const },
      { name: "release-notes", source: "user" as const }
    ];
    const { props, rerender } = box({ text: "/", commands, onRequestCommands });
    expect(onRequestCommands).toHaveBeenCalledTimes(1);
    const list = () => screen.getByRole("listbox", { name: "Commands" });
    expect(within(list()).getAllByRole("option").map(o => o.querySelector("span")?.textContent)).toEqual(["/clear", "/resume", "/undo", "/review", "/release-notes"]);
    expect(list().textContent).toContain("This project");
    expect(list().textContent).toContain("Yours");

    rerender({ text: "/re" });
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    const selected = within(list()).getByRole("option", { selected: true });
    expect(selected.textContent).toContain("/review");
    expect(selected.textContent).toContain("<file>");
    fireEvent.keyDown(input(), { key: "Tab" });
    expect(props.onText).toHaveBeenLastCalledWith("/review ");

    rerender({ text: "/review src/a.ts" });
    expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull();
  });

  it("sends a whole command name on Enter, and the panel's own commands even with no model", () => {
    const onSubmit = vi.fn();
    box({ text: "/clear", modelId: undefined, onSubmit });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("asks for files as @ is typed and puts the chosen path in the message", async () => {
    const onSearchFiles = vi.fn();
    const onText = vi.fn();
    const { rerender } = box({ text: "look at @log", onSearchFiles, onText });
    // Asked once typing pauses, not on every key.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 200));
    });
    expect(onSearchFiles).toHaveBeenLastCalledWith("log");
    rerender({ text: "look at @log", fileMatches: { query: "log", files: ["src/auth/login.ts"] }, onSearchFiles, onText });
    const option = within(screen.getByRole("listbox", { name: "Files" })).getByRole("option");
    expect(option.textContent).toContain("src/auth/login.ts");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(onText).toHaveBeenLastCalledWith("look at @src/auth/login.ts ");
  });

  it("ignores file matches for something no longer being typed", () => {
    box({ text: "look at @lo", fileMatches: { query: "l", files: ["src/auth/login.ts"] } });
    expect(screen.queryByRole("listbox", { name: "Files" })).toBeNull();
  });
});

describe("Conversation", () => {
  const props = { elidedCount: 0, expandedIds: [] as string[], onToggle: () => {}, busy: false };

  it("shows the first-run content when there is nothing yet", () => {
    render(<Conversation entries={[]} {...props} emptyContent={<p>Try asking</p>} />);
    expect(screen.getByText("Try asking")).toBeTruthy();
  });

  it("draws a run of reads as one line naming how many, dimmed as routine", async () => {
    const state = stateFrom([
      ev("tool.completed", { tool: "read_file", target: "src/a.ts", result: { path: "src/a.ts" } }),
      ev("tool.completed", { tool: "read_file", target: "src/b.ts", result: { path: "src/b.ts" } }),
      ev("tool.completed", { tool: "read_file", target: "src/c.ts", result: { path: "src/c.ts" } })
    ]);
    const { container } = render(<Conversation entries={state.activity} {...props} busy />);
    await settle();
    expect(screen.getByRole("log", { name: "Conversation" }).textContent).toContain("Read 3 files");
    expect(container.querySelector('[data-level="routine"]')).toBeTruthy();
  });

  it("opens a file from an opened group in the editor", async () => {
    const onOpenFile = vi.fn();
    const state = stateFrom([
      ev("tool.completed", { tool: "read_file", target: "src/a.ts", result: { path: "src/a.ts" } }),
      ev("tool.completed", { tool: "read_file", target: "src/b.ts", result: { path: "src/b.ts" } })
    ]);
    render(<Conversation entries={state.activity} {...props} expandedIds={[state.activity[0].id]} onOpenFile={onOpenFile} />);
    await settle();
    fireEvent.click(screen.getByTitle("src/b.ts"));
    expect(onOpenFile).toHaveBeenCalledWith("src/b.ts");
  });

  it("draws a tool call as its action and its file, with its measurement, and opens the file from it", async () => {
    const onOpenFile = vi.fn();
    const state = stateFrom([
      ev("turn.started", { turnId: "turn-t1", prompt: "add a rate limiter" }),
      ev("task.started"),
      ev("change.created", { path: "src/auth/login.ts", operation: "MODIFY", additions: 3, deletions: 1 }),
      ev("task.completed", { finalText: "Added it.", verification: "PASSED" })
    ]);
    const { container } = render(<Conversation entries={threadEntries(state)} {...props} onOpenFile={onOpenFile} />);
    await settle();
    const edit = [...container.querySelectorAll('[data-status="completed"]')].find(el => el.textContent?.includes("login.ts"));
    expect(edit?.textContent).toContain("Edited");
    expect(edit?.textContent).toContain("+3");
    fireEvent.click(within(edit as HTMLElement).getByRole("button", { name: "login.ts" }));
    expect(onOpenFile).toHaveBeenCalledWith("src/auth/login.ts");
  });

  it("ends a turn with one quiet line, a failure as an alert with its reason", async () => {
    const state = stateFrom([
      ev("tool.completed", { tool: "read_file", target: "src/a.ts", result: { path: "src/a.ts" } }),
      ev("task.failed", { error: "boom", payload: { code: "TASK_FAILED", message: "boom" } })
    ]);
    const { container } = render(<Conversation entries={state.activity} {...props} />);
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("Failed");
    expect(container.querySelector('[data-level="outcome"]')).toBeTruthy();
  });

  it("says a completion nothing verified is done but not verified", async () => {
    const state = stateFrom([ev("task.started"), ev("task.completed", { finalText: "Done.", verification: "NOT_VERIFIED" })]);
    render(<Conversation entries={state.activity} {...props} />);
    await settle();
    expect(screen.getByText("Done · not verified")).toBeTruthy();
  });

  it("puts what the turn took on its closing line, and only what is known", async () => {
    const state = stateFrom([
      ev("task.started"),
      ev("model_request.succeeded", { requestId: "r1", usage: { promptTokens: 18450, completionTokens: 890, totalTokens: 19340 }, costUsd: 0.0421 }),
      ev("task.completed", { finalText: "Done.", verification: "PASSED" })
    ]);
    const facts = turnFacts(state);
    expect(facts).toContain("19.3k tokens");
    expect(facts).toContain("$0.0421");
    render(<Conversation entries={state.activity} {...props} turnFacts={facts} />);
    await settle();
    expect(document.querySelector('[data-level="outcome"]')?.textContent).toContain("19.3k tokens");

    const unpriced = stateFrom([ev("task.started"), ev("model_request.succeeded", { requestId: "r1", usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } }), ev("task.completed", { finalText: "x" })]);
    expect(turnFacts(unpriced)).not.toContain("$");
    expect(turnFacts({ ...unpriced, status: "running" })).toBeUndefined();
  });

  it("says a budget running out is a stop, with which budget and how to carry on", async () => {
    const state = stateFrom([
      ev("task.started"),
      ev("agent.limit_reached", { limit: "maxExecutionTimeMs" }),
      ev("task.failed", { error: "Limit reached", payload: { code: "LIMIT_REACHED", message: "maxExecutionTimeMs" } })
    ]);
    render(<Conversation entries={state.activity} {...props} />);
    await settle();
    const end = document.querySelector('[data-level="outcome"]')!;
    expect(end.textContent).toContain("Stopped at its limit");
    expect(end.textContent).toMatch(/time limit reached/i);
    expect(end.getAttribute("role")).toBeNull();
  });

  it("virtualises: a thousand entries do not become a thousand rows", async () => {
    const state = stateFrom(Array.from({ length: 1000 }, (_, i) => ev("change.created", { path: `src/module_${i}.ts`, operation: "MODIFY", additions: 1, deletions: 0 })));
    const { container } = render(<Conversation entries={state.activity} {...props} busy />);
    await settle();
    const rendered = container.querySelectorAll("[data-index]").length;
    expect(state.activity.length).toBe(1000);
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(120);
  });

  it("says so when earlier rows were elided instead of losing them silently", () => {
    const state = stateFrom([ev("change.created", { path: "src/a.ts", operation: "MODIFY" })]);
    const { container } = render(<Conversation entries={state.activity} {...props} elidedCount={1200} />);
    expect(container.textContent).toContain("1,200 earlier rows not shown");
  });

  it("renders a reply as it arrives in a polite live region, and marks the log busy", () => {
    render(<Conversation entries={[]} {...props} busy streamingText="I will add a rate limiter" />);
    expect(screen.getByText(/I will add a rate limiter/).getAttribute("aria-live")).toBe("polite");
    expect(screen.getByRole("log", { name: "Conversation" }).getAttribute("aria-busy")).toBe("true");
  });

  it("offers to copy a reply", async () => {
    const onCopy = vi.fn();
    const state = stateFrom([ev("turn.started", { turnId: "turn-t1", prompt: "explain" }), ev("task.started"), ev("task.completed", { finalText: "It is a router." })]);
    render(<Conversation entries={threadEntries(state)} {...props} onCopy={onCopy} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Copy response" }));
    expect(onCopy).toHaveBeenCalledWith("It is a router.");
  });
});

describe("What is happening now, and the plan", () => {
  it("says what COMU is doing on one line, with how to stop it", () => {
    render(<LiveLine live={{ label: "Running npm test", startedAt: new Date(Date.now() - 4000).toISOString() }} />);
    const line = screen.getByRole("status");
    expect(line.textContent).toContain("Running npm test");
    expect(line.textContent).toContain("Esc to stop");
  });

  it("shows the step in progress, and the whole list a click away", () => {
    const plan = {
      planId: "p",
      version: 1,
      goal: "Add rate limiting",
      currentIndex: 1,
      completedCount: 1,
      steps: [
        { id: "s1", type: "INVESTIGATE", title: "Find the login route", status: "COMPLETED" as const },
        { id: "s2", type: "IMPLEMENT", title: "Add a rate limiter", status: "RUNNING" as const },
        { id: "s3", type: "VALIDATE", title: "Run the tests", status: "PENDING" as const }
      ]
    };
    render(<TodoCard plan={plan} />);
    const head = screen.getByRole("button", { expanded: false });
    expect(head.textContent).toContain("Add a rate limiter");
    expect(head.textContent).toContain("1/3");
    fireEvent.click(head);
    expect(screen.getAllByRole("listitem").map(li => li.textContent)).toEqual(["Find the login route", "Add a rate limiter", "Run the tests"]);
  });
});

describe("Rewinding a turn from the conversation", () => {
  const changed = () =>
    stateFrom([
      ev("turn.started", { turnId: "turn-t1", prompt: "add a rate limiter" }),
      ev("task.started"),
      ev("change.created", { path: "src/auth/login.ts", operation: "MODIFY", additions: 3, deletions: 1 }),
      ev("task.completed", { finalText: "Added it.", verification: "PASSED" })
    ]);

  function renderThread(state: SessionState, onRewind = vi.fn()) {
    render(<Conversation entries={threadEntries(state)} elidedCount={0} expandedIds={[]} onToggle={() => {}} busy={false} onRewind={onRewind} />);
    return onRewind;
  }

  it("offers to rewind the code to before a finished turn that changed files", () => {
    const onRewind = renderThread(changed());
    fireEvent.click(screen.getByRole("button", { name: /Rewind code to here/ }));
    expect(onRewind).toHaveBeenCalledWith("t1");
  });

  it("does not offer it while the turn is still running, or for a turn that changed nothing", () => {
    renderThread(stateFrom([ev("turn.started", { turnId: "turn-t1", prompt: "go" }), ev("task.started"), ev("change.created", { path: "a.ts", operation: "MODIFY" })]));
    expect(screen.queryByRole("button", { name: /Rewind code to here/ })).toBeNull();
    cleanup();
    renderThread(stateFrom([ev("turn.started", { turnId: "turn-t1", prompt: "explain" }), ev("task.started"), ev("task.completed", { finalText: "It is a router." })]));
    expect(screen.queryByRole("button", { name: /Rewind code to here/ })).toBeNull();
  });

  it("says the code was rewound, and stops offering it, once undone", () => {
    const undone = reduceEvent(changed(), ev("turn.undone", { turnId: "turn-t1", files: [{ path: "src/auth/login.ts", action: "restored" }] }));
    renderThread(undone);
    expect(screen.queryByRole("button", { name: /Rewind code to here/ })).toBeNull();
    expect(screen.getByText(/Code rewound to before this message: 1 file restored/)).toBeTruthy();
  });
});
