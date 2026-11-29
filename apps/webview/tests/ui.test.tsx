// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, act, within } from "@testing-library/react";
import { createInitialSessionState, reduceEvent, SessionState, threadEntries } from "@comu/ui-state";
import type { AgentEvent } from "@comu/protocol";
import { Header } from "../src/components/Header.js";
import { Composer } from "../src/components/Composer.js";
import { ActivityStream } from "../src/components/activity/ActivityStream.js";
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

describe("Header", () => {
  const base = stateFrom([ev("task.started"), ev("agent.status", { status: "THINKING" })]);

  it("offers a new conversation and the earlier ones, but not while a task runs", () => {
    const onNew = vi.fn();
    const onResume = vi.fn();
    const idle = createInitialSessionState();
    const { rerender } = render(<Header session={idle} onOpenSettings={() => {}} onNewConversation={onNew} onResumeConversation={onResume} />);
    expect(screen.getByRole("heading").textContent).toBe("New conversation");
    fireEvent.click(screen.getByRole("button", { name: "New conversation" }));
    fireEvent.click(screen.getByRole("button", { name: "Earlier conversations" }));
    expect(onNew).toHaveBeenCalledTimes(1);
    expect(onResume).toHaveBeenCalledTimes(1);

    rerender(<Header session={base} onOpenSettings={() => {}} onNewConversation={onNew} onResumeConversation={onResume} />);
    expect((screen.getByRole("button", { name: "New conversation" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Earlier conversations" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("never shows a completion nothing verified as a plain, green Completed", () => {
    const unverified = reduceEvent(base, ev("task.completed", { finalText: "Done.", verification: "NOT_VERIFIED" }));
    render(<Header session={unverified} onCancel={() => {}} onOpenSettings={() => {}} />);
    expect(screen.getByText("Completed · unverified")).toBeTruthy();
    expect(screen.queryByText("Completed")).toBeNull();
  });

  it("shows the human-readable state and the step position", () => {
    const withPlan = reduceEvent(
      base,
      ev("plan.created", {
        planVersion: 1,
        plan: {
          planId: "p",
          goal: "g",
          steps: [
            { id: "s1", type: "INVESTIGATE", title: "a", status: "COMPLETED" },
            { id: "s2", type: "IMPLEMENT", title: "b", status: "RUNNING" },
            { id: "s3", type: "VALIDATE", title: "c", status: "PENDING" }
          ]
        }
      })
    );
    render(<Header session={withPlan} onCancel={() => {}} onOpenSettings={() => {}} />);
    expect(screen.getByText("Thinking")).toBeTruthy();
    expect(screen.getByLabelText("Task metrics").textContent).toContain("Step 2 of 3");
  });

  it("surfaces token usage and a cost when the model has a price", () => {
    const used = reduceEvent(
      { ...base, taskId: "t1" },
      ev("model_request.succeeded", { requestId: "r1", usage: { promptTokens: 18450, completionTokens: 890, totalTokens: 19340 }, costUsd: 0.0421 })
    );
    render(<Header session={used} onCancel={() => {}} onOpenSettings={() => {}} />);
    const header = screen.getByLabelText("Task metrics");
    expect(header.textContent).toContain("19.3k tokens");
    expect(header.textContent).toContain("$0.0421");
  });

  it("shows no cost at all when the model has no published price", () => {
    // A slot that renders "unknown" is a dead value taking up a third of a 280px line.
    const used = reduceEvent(
      { ...base, taskId: "t1" },
      ev("model_request.succeeded", { requestId: "r1", usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } })
    );
    render(<Header session={used} onCancel={() => {}} onOpenSettings={() => {}} />);
    const metrics = screen.getByLabelText("Task metrics").textContent ?? "";
    expect(metrics).toContain("15 tokens");
    expect(metrics.toLowerCase()).not.toContain("unknown");
    expect(metrics).not.toContain("$");
  });

  it("makes the failure and its reason the headline", () => {
    const failed = reduceEvent(
      reduceEvent(base, ev("agent.limit_reached", { limit: "maxExecutionTimeMs" })),
      ev("task.failed", { error: "Limit reached", payload: { code: "LIMIT_REACHED", message: "maxExecutionTimeMs" } })
    );
    render(<Header session={failed} onCancel={() => {}} onOpenSettings={() => {}} />);
    // A budget running out is a stop, and says which budget.
    expect(screen.getByText("Stopped at its limit")).toBeTruthy();
    expect(screen.getByText("time limit reached")).toBeTruthy();
  });

  it("names the session by its first request and says when it completed", () => {
    const { rerender } = render(<Header session={base} onOpenSettings={() => {}} />);
    const done = reduceEvent(base, ev("task.completed", { finalText: "done" }));
    rerender(<Header session={done} onOpenSettings={() => {}} />);
    // Stopping lives in the prompt box now, never in the header.
    expect(screen.queryByRole("button", { name: /Stop the task/ })).toBeNull();
    expect(screen.getByText("Completed")).toBeTruthy();
  });

  it("toggles the change review from the header, with its count", () => {
    const onSelect = vi.fn();
    render(<Header session={base} onOpenSettings={() => {}} surface="activity" changeCount={2} onSelectSurface={onSelect} />);
    const toggle = screen.getByRole("button", { name: /Changes/ });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.textContent).toContain("2");
    fireEvent.click(toggle);
    expect(onSelect).toHaveBeenCalledWith("changes");
  });
});

describe("Composer", () => {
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

  function renderComposer(over: Partial<React.ComponentProps<typeof Composer>> = {}) {
    return render(
      <Composer
        text=""
        mode="AUTO"
        autonomy="ask"
        modelId="m1"
        providers={providers}
        busy={false}
        onText={() => {}}
        onMode={() => {}}
        onAutonomy={() => {}}
        onModel={() => {}}
        onSubmit={() => {}}
        {...over}
      />
    );
  }

  it("turns the send button into Stop while the task runs", () => {
    const onCancel = vi.fn();
    const { rerender } = renderComposer({ busy: true, onCancel });
    fireEvent.click(screen.getByRole("button", { name: /Stop the task/ }));
    expect(onCancel).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /Send/ })).toBeNull();

    rerender(
      <Composer text="go" mode="AUTO" autonomy="ask" modelId="m1" providers={providers} busy={false} onText={() => {}} onMode={() => {}} onAutonomy={() => {}} onModel={() => {}} onSubmit={() => {}} onCancel={onCancel} />
    );
    expect(screen.queryByRole("button", { name: /Stop the task/ })).toBeNull();
    expect(screen.getByRole("button", { name: /Send/ }).hasAttribute("disabled")).toBe(false);
  });

  it("cycles whether COMU asks before edits with Shift+Tab", () => {
    const onAutonomy = vi.fn();
    renderComposer({ autonomy: "ask", onAutonomy });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Prompt" }), { key: "Tab", shiftKey: true });
    expect(onAutonomy).toHaveBeenCalledWith("auto");
  });

  it("has one input and three labelled controls in a single row", () => {
    renderComposer();
    expect(screen.getByRole("textbox", { name: "Prompt" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Mode" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Autonomy" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Model" })).toBeTruthy();
  });

  it("marks the autonomy level so it is always readable", () => {
    const { container, rerender } = renderComposer({ autonomy: "auto" });
    expect(container.querySelector('[data-level="auto"]')).toBeTruthy();
    rerender(
      <Composer
        text=""
        mode="AUTO"
        autonomy="readonly"
        modelId="m1"
        providers={providers}
        busy={false}
        onText={() => {}}
        onMode={() => {}}
        onAutonomy={() => {}}
        onModel={() => {}}
        onSubmit={() => {}}
      />
    );
    expect(container.querySelector('[data-level="readonly"]')).toBeTruthy();
  });

  it("cannot send an empty prompt or one with no model", () => {
    const { rerender } = renderComposer();
    expect(screen.getByRole("button", { name: /Send/ }).hasAttribute("disabled")).toBe(true);

    rerender(
      <Composer
        text="do something"
        mode="AUTO"
        autonomy="ask"
        modelId={undefined}
        providers={providers}
        busy={false}
        onText={() => {}}
        onMode={() => {}}
        onAutonomy={() => {}}
        onModel={() => {}}
        onSubmit={() => {}}
      />
    );
    expect(screen.getByRole("button", { name: /Send/ }).hasAttribute("disabled")).toBe(true);
  });

  it("shows an unrecognised model as a choice to make, and will not send it by button or Enter", () => {
    // An old settings value the runtime would refuse. The select must not display the first model
    // in the list while this sits underneath as the value that would be sent.
    const onSubmit = vi.fn();
    renderComposer({ text: "do something", modelId: "nvidia-nemotron-3-ultra", onSubmit });

    const select = screen.getByRole("combobox", { name: "Model" }) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(select.selectedOptions[0]?.textContent).toBe("Choose a model");
    expect(screen.getByRole("button", { name: /Send/ }).hasAttribute("disabled")).toBe(true);

    fireEvent.keyDown(screen.getByRole("textbox", { name: "Prompt" }), { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("answers the question a task is waiting on, even with no model chosen", () => {
    const onSubmit = vi.fn();
    renderComposer({ text: "Make changes", modelId: undefined, answering: "What would you like me to do with it?", onSubmit });
    expect(screen.getByRole("textbox", { name: "Prompt" }).getAttribute("placeholder")).toMatch(/answer to COMU's question/);
    expect(screen.queryByRole("button", { name: /Send/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Prompt" }), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /Answer/ }).hasAttribute("disabled")).toBe(false);
  });

  it("suggests commands as one is named, the panel's and the project's, and completes the chosen one", () => {
    const onText = vi.fn();
    const onRequestCommands = vi.fn();
    const commands = [{ name: "review", description: "Review a file for bugs", argumentHint: "<file>" }, { name: "release-notes" }];
    const { rerender } = renderComposer({ text: "/", commands, onText, onRequestCommands });
    expect(onRequestCommands).toHaveBeenCalledTimes(1);
    const names = () => within(screen.getByRole("listbox", { name: "Commands" })).getAllByRole("option").map(o => o.querySelector("span")?.textContent);
    expect(names()).toEqual(["/clear", "/resume", "/undo", "/review", "/release-notes"]);

    rerender(<Composer text="/re" mode="AUTO" autonomy="ask" modelId="m1" providers={providers} busy={false} commands={commands} onText={onText} onMode={() => {}} onAutonomy={() => {}} onModel={() => {}} onSubmit={() => {}} />);
    expect(names()).toEqual(["/resume", "/review", "/release-notes"]);
    const input = screen.getByRole("textbox", { name: "Prompt" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    const selected = within(screen.getByRole("listbox", { name: "Commands" })).getByRole("option", { selected: true });
    expect(selected.textContent).toContain("/review");
    expect(selected.textContent).toContain("<file>");
    fireEvent.keyDown(input, { key: "Tab" });
    expect(onText).toHaveBeenLastCalledWith("/review ");

    // Once arguments follow, or Esc says so, the list goes.
    rerender(<Composer text="/review src/a.ts" mode="AUTO" autonomy="ask" modelId="m1" providers={providers} busy={false} commands={commands} onText={onText} onMode={() => {}} onAutonomy={() => {}} onModel={() => {}} onSubmit={() => {}} />);
    expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull();
  });

  it("sends a whole command name on Enter, and the panel's own commands even with no model", () => {
    const onSubmit = vi.fn();
    renderComposer({ text: "/clear", modelId: undefined, onSubmit });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Prompt" }), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("sends a model a usable provider offers", () => {
    const onSubmit = vi.fn();
    renderComposer({ text: "do something", modelId: "m1", onSubmit });
    expect((screen.getByRole("combobox", { name: "Model" }) as HTMLSelectElement).value).toBe("m1");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Prompt" }), { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

describe("ActivityStream", () => {
  it("shows an empty state rather than a blank panel", () => {
    render(<ActivityStream entries={[]} elidedCount={0} expandedIds={[]} onToggle={() => {}} status="idle" />);
    expect(screen.getByText("Nothing running")).toBeTruthy();
  });

  it("renders a grouped run of reads as one row naming the first file", async () => {
    const state = stateFrom([
      ev("tool.completed", { tool: "read_file", target: "src/a.ts", result: { path: "src/a.ts" } }),
      ev("tool.completed", { tool: "read_file", target: "src/b.ts", result: { path: "src/b.ts" } }),
      ev("tool.completed", { tool: "read_file", target: "src/c.ts", result: { path: "src/c.ts" } })
    ]);
    const { container } = render(
      <ActivityStream entries={state.activity} elidedCount={0} expandedIds={[]} onToggle={() => {}} status="running" />
    );
    await settle();
    const log = screen.getByRole("log", { name: "Activity" });
    expect(log.textContent).toContain("Read 3 files");
    // Routine work is dimmed and compact; nothing about it competes with an edit or a failure.
    expect(container.querySelector('[data-level="routine"]')).toBeTruthy();
  });

  it("opens a folded file in the editor when it is clicked", async () => {
    const onOpenFile = vi.fn();
    const state = stateFrom([
      ev("tool.completed", { tool: "read_file", target: "src/a.ts", result: { path: "src/a.ts" } }),
      ev("tool.completed", { tool: "read_file", target: "src/b.ts", result: { path: "src/b.ts" } })
    ]);
    render(
      <ActivityStream
        entries={state.activity}
        elidedCount={0}
        expandedIds={[state.activity[0].id]}
        onToggle={() => {}}
        status="running"
        onOpenFile={onOpenFile}
      />
    );
    await settle();
    fireEvent.click(screen.getByTitle("src/b.ts"));
    expect(onOpenFile).toHaveBeenCalledWith("src/b.ts");
  });

  it("gives an outcome a shape of its own, so a failure cannot read as a directory listing", async () => {
    const state = stateFrom([
      ev("tool.completed", { tool: "read_file", target: "src/a.ts", result: { path: "src/a.ts" } }),
      ev("task.failed", { error: "boom", payload: { code: "TASK_FAILED", message: "boom" } })
    ]);
    const { container } = render(
      <ActivityStream entries={state.activity} elidedCount={0} expandedIds={[]} onToggle={() => {}} status="failed" />
    );
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("Task failed");
    expect(container.querySelector('[data-level="outcome"]')).toBeTruthy();
  });

  it("pins the live status line below the stream and never in it", async () => {
    const state = stateFrom([ev("change.created", { path: "src/a.ts", operation: "MODIFY", additions: 1, deletions: 0 })]);
    const { container, rerender } = render(
      <ActivityStream
        entries={state.activity}
        elidedCount={0}
        live={{ label: "Running npm test", startedAt: new Date(Date.now() - 4000).toISOString() }}
        expandedIds={[]}
        onToggle={() => {}}
        status="running"
      />
    );
    await settle();
    const live = screen.getByRole("status");
    expect(live.textContent).toContain("Running npm test");
    expect(screen.getByRole("log", { name: "Activity" }).contains(live)).toBe(false);

    // It is the state of the task, so it goes away with the task rather than piling up.
    rerender(
      <ActivityStream entries={state.activity} elidedCount={0} expandedIds={[]} onToggle={() => {}} status="completed" />
    );
    expect(container.textContent).not.toContain("Running npm test");
  });

  it("virtualises: a thousand entries do not become a thousand rows", async () => {
    const events = Array.from({ length: 1000 }, (_, i) =>
      ev("change.created", { path: `src/module_${i}.ts`, operation: "MODIFY", additions: 1, deletions: 0 })
    );
    const state = stateFrom(events);
    const { container } = render(
      <ActivityStream entries={state.activity} elidedCount={0} expandedIds={[]} onToggle={() => {}} status="running" />
    );
    await settle();
    const rendered = container.querySelectorAll("[data-index]").length;
    expect(state.activity.length).toBe(1000);
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(120);
  });

  it("says so when earlier activity was elided instead of losing it silently", () => {
    const state = stateFrom([ev("change.created", { path: "src/a.ts", operation: "MODIFY" })]);
    const { container } = render(
      <ActivityStream entries={state.activity} elidedCount={1200} expandedIds={[]} onToggle={() => {}} status="running" />
    );
    expect(container.textContent).toContain("1,200 earlier activities elided");
  });

  it("renders streaming text live with a polite live region", () => {
    render(
      <ActivityStream
        entries={[]}
        elidedCount={0}
        streamingText="I will add a rate limiter"
        expandedIds={[]}
        onToggle={() => {}}
        status="running"
      />
    );
    const live = screen.getByText(/I will add a rate limiter/);
    expect(live.getAttribute("aria-live")).toBe("polite");
  });

  it("marks the log busy while the task runs", () => {
    const state = stateFrom([ev("change.created", { path: "src/a.ts", operation: "MODIFY" })]);
    render(
      <ActivityStream entries={state.activity} elidedCount={0} expandedIds={[]} onToggle={() => {}} status="running" />
    );
    expect(screen.getByRole("log", { name: "Activity" }).getAttribute("aria-busy")).toBe("true");
  });
});

describe("Rewinding a turn from the thread", () => {
  const rows = (state: SessionState) => threadEntries(state);
  const changed = () =>
    stateFrom([
      ev("turn.started", { turnId: "turn-t1", prompt: "add a rate limiter" }),
      ev("task.started"),
      ev("change.created", { path: "src/auth/login.ts", operation: "MODIFY", additions: 3, deletions: 1 }),
      ev("task.completed", { finalText: "Added it.", verification: "PASSED" })
    ]);

  function renderThread(state: SessionState, onRewind = vi.fn()) {
    render(<ActivityStream entries={rows(state)} elidedCount={0} expandedIds={[]} onToggle={() => {}} status={state.status} onRewind={onRewind} />);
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
    expect(screen.getByText(/Code rewound to before this turn: 1 file restored/)).toBeTruthy();
  });

  it("draws a tool call as its action and its subject, with the result beneath", () => {
    const state = changed();
    const { container } = render(
      <ActivityStream entries={rows(state)} elidedCount={0} expandedIds={[]} onToggle={() => {}} status={state.status} />
    );
    const edit = [...container.querySelectorAll('[data-status="completed"]')].find(el => el.textContent?.includes("login.ts"));
    expect(edit?.querySelector("code")?.textContent).toBe("login.ts");
    expect(edit?.textContent).toContain("Edited");
    expect(edit?.textContent).toContain("+3");
  });
});
