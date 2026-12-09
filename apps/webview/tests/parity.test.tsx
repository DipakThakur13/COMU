// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import type { AgentEvent, ProviderConfig } from "@comu/protocol";
import { createInitialSessionState, reduceEvent, type WebviewToHostMessage } from "@comu/ui-state";
import { useStore, setVsCodeApi, permissionModeOf } from "../src/store/store.js";
import { ChangesPanel } from "../src/components/changes/ChangesPanel.js";
import { ContextPanel } from "../src/components/drawer/ContextPanel.js";
import { Onboarding } from "../src/components/Onboarding.js";
import { SettingsView } from "../src/components/settings/SettingsView.js";
import { MessageText, parseMessage, suggestedFilename } from "../src/components/chat/MessageText.js";

/**
 * Parity with the interface being deleted.
 *
 * Each test here stands for a capability the old panel had. They exist so that removing
 * index.html, main.js and style.css is a replacement rather than a quiet loss of function, and so
 * that a later refactor cannot drop one of them without saying so.
 */

afterEach(() => cleanup());

let sent: WebviewToHostMessage[] = [];

beforeEach(() => {
  sent = [];
  setVsCodeApi({ postMessage: m => sent.push(m), getState: () => undefined, setState: () => undefined });
  useStore.setState({
    session: createInitialSessionState(),
    providers: [],
    providerTests: {},
    testingProvider: undefined,
    settingsTarget: undefined,
    autonomyTouched: false,
    banner: undefined,
    editor: {},
    attachEditor: true,
    conversations: undefined,
    fileMatches: undefined,
    ui: {
      surface: "activity",
      settingsOpen: false,
      composer: { text: "", mode: "AUTO", autonomy: "ask" },
      expandedActivityIds: [],
      showElided: false
    }
  });
});

const cloud: ProviderConfig = {
  providerId: "experiential",
  displayName: "GPT-6 Astra (Experiential Labs)",
  endpoint: "https://api.experientiallabs.ai/v1",
  enabled: true,
  hasCredential: false,
  isLocal: false,
  status: "NOT_CONFIGURED",
  models: [{ id: "gpt-6-astra", name: "GPT-6 Astra" }]
};

const ollama: ProviderConfig = {
  providerId: "ollama",
  displayName: "Ollama (Local)",
  endpoint: "http://127.0.0.1:11434",
  enabled: true,
  hasCredential: true,
  isLocal: true,
  status: "CONNECTED",
  models: [{ id: "ollama:qwen2.5-coder", name: "Qwen 2.5 Coder" }]
};

describe("Autonomy: a deliberate choice outlives the configured default", () => {
  it("adopts the host default before the user has chosen", () => {
    useStore.getState().applyHostMessage({ type: "settings_update", defaultAutonomy: "auto" });
    expect(useStore.getState().ui.composer.autonomy).toBe("auto");
  });

  it("does not let a later settings push overwrite what the user picked", () => {
    // The old panel got this right and it is the one regression that would quietly widen what
    // COMU may do without asking.
    useStore.getState().setAutonomy("readonly");
    useStore.getState().applyHostMessage({ type: "settings_update", defaultAutonomy: "auto" });
    expect(useStore.getState().ui.composer.autonomy).toBe("readonly");
  });

  it("tells the host when the user changes it, so the choice is not panel-local", () => {
    useStore.getState().setAutonomy("auto");
    expect(sent).toContainEqual({ type: "set_autonomy", autonomy: "auto" });
  });
});

describe("Messages the host expects to receive", () => {
  it("asks for a fresh provider catalogue whenever settings opens", () => {
    useStore.getState().setSettingsOpen(true);
    expect(sent).toContainEqual({ type: "request_providers" });
  });

  it("asks again when the host itself deep-links into settings", () => {
    useStore.getState().applyHostMessage({ type: "open_settings", targetProviderId: "ollama" });
    expect(sent).toContainEqual({ type: "request_providers" });
    expect(useStore.getState().settingsTarget).toBe("ollama");
    expect(useStore.getState().ui.settingsOpen).toBe(true);
  });

  it("reports startup timings, rounded, as the old panel did", () => {
    useStore.getState().reportTelemetry("firstPaintMs", 12.7);
    expect(sent).toContainEqual({ type: "telemetry_metric", name: "firstPaintMs", value: 13, details: undefined });
  });

  it("offers a code block to the host to save", () => {
    useStore.getState().saveCode("const a = 1;", "comu-snippet-1.ts");
    expect(sent).toContainEqual({ type: "save_code", content: "const a = 1;", suggestedPath: "comu-snippet-1.ts" });
  });

  it("opens every changed file on request, one message per file", () => {
    useStore.setState({
      session: {
        ...createInitialSessionState(),
        changes: [
          { path: "src/a.ts", operation: "MODIFY" },
          { path: "src/b.ts", operation: "CREATE" }
        ]
      }
    });
    useStore.getState().openAllChangedFiles();
    expect(sent).toEqual([
      { type: "open_file", path: "src/a.ts" },
      { type: "open_file", path: "src/b.ts" }
    ]);
  });
});

describe("Working set", () => {
  function reduceAll(events: AgentEvent[]) {
    let state = createInitialSessionState();
    for (const event of events) state = reduceEvent(state, event);
    return state;
  }

  const e = (type: string, extra: Record<string, unknown>, id: string): AgentEvent =>
    ({ type, eventId: id, taskId: "t", timestamp: "2026-09-20T10:00:00.000Z", ...extra }) as AgentEvent;

  it("records what was read, newest first and without repeats", () => {
    const state = reduceAll([
      e("tool.completed", { tool: "read_file", path: "src/a.ts" }, "1"),
      e("tool.completed", { tool: "read_file", path: "src/b.ts" }, "2"),
      e("tool.completed", { tool: "read_file", path: "src/a.ts" }, "3")
    ]);
    expect(state.workingSet.inspectedFiles).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("finds the path wherever the tool put it", () => {
    const state = reduceAll([
      e("tool.started", { tool: "read_file", filePath: "src/x.ts" }, "1"),
      e("tool.completed", { tool: "read_file", result: { path: "src/y.ts" } }, "2")
    ]);
    expect(state.workingSet.inspectedFiles).toEqual(["src/y.ts", "src/x.ts"]);
  });

  it("bounds the read list, because it answers what COMU is on now", () => {
    const state = reduceAll(
      Array.from({ length: 40 }, (_, i) => e("tool.completed", { tool: "read_file", path: `src/f${i}.ts` }, `e${i}`))
    );
    expect(state.workingSet.inspectedFiles).toHaveLength(20);
    expect(state.workingSet.inspectedFiles[0]).toBe("src/f39.ts");
  });

  it("records every written file, unbounded, because each is a change to review", () => {
    const state = reduceAll(
      Array.from({ length: 30 }, (_, i) => e("change.created", { path: `src/w${i}.ts`, operation: "MODIFY" }, `c${i}`))
    );
    expect(state.workingSet.modifiedFiles).toHaveLength(30);
  });

  it("opens the real file when a path is clicked", () => {
    const onOpenFile = vi.fn();
    render(
      <ContextPanel
        workingSet={{ inspectedFiles: ["src/deep/nested/read.ts"], modifiedFiles: ["src/written.ts"] }}
        onOpenFile={onOpenFile}
      />
    );
    fireEvent.click(screen.getByTitle("src/deep/nested/read.ts"));
    expect(onOpenFile).toHaveBeenCalledWith("src/deep/nested/read.ts");
  });

  it("shortens a long path but keeps the whole one reachable", () => {
    render(<ContextPanel workingSet={{ inspectedFiles: ["a/b/c/d/e.ts"], modifiedFiles: [] }} onOpenFile={() => {}} />);
    const chip = screen.getByTitle("a/b/c/d/e.ts");
    expect(chip.textContent).toBe("…/d/e.ts");
  });
});

describe("Changes panel", () => {
  it("offers to open every changed file at once, and names the file when there is only one", () => {
    const onOpenAll = vi.fn();
    const { rerender } = render(
      <ChangesPanel
        changes={[{ path: "src/a.ts", operation: "MODIFY" }]}
        onOpenFile={() => {}}
        onRequestDiff={() => {}}
        onOpenAll={onOpenAll}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /Open a\.ts/ }));
    expect(onOpenAll).toHaveBeenCalled();

    rerender(
      <ChangesPanel
        changes={[
          { path: "src/a.ts", operation: "MODIFY" },
          { path: "src/b.ts", operation: "CREATE" }
        ]}
        onOpenFile={() => {}}
        onRequestDiff={() => {}}
        onOpenAll={onOpenAll}
      />
    );
    expect(screen.getByRole("button", { name: /Open all 2 files/ })).toBeTruthy();
  });
});

describe("Onboarding", () => {
  it("fills the composer rather than submitting, so a first click never starts a task", () => {
    const onSuggest = vi.fn();
    render(<Onboarding providers={[ollama]} onSuggest={onSuggest} onOpenSettings={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /^Fix the failing tests/ }));
    expect(onSuggest).toHaveBeenCalledWith("Fix the failing tests in this repository.");
  });

  it("stays out of the way once a provider is usable", () => {
    render(<Onboarding providers={[cloud, ollama]} onSuggest={() => {}} onOpenSettings={() => {}} />);
    expect(screen.queryByText("Connect a model first")).toBeNull();
  });

  it("asks for a provider when none is usable, and names the local one as a way in", () => {
    // A local daemon that is not running is not a usable provider, however little it needs a key.
    render(
      <Onboarding
        providers={[cloud, { ...ollama, status: "CONNECTION_ERROR" }]}
        onSuggest={() => {}}
        onOpenSettings={() => {}}
      />
    );
    expect(screen.getByText("Connect a model first")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Use Ollama \(Local\)/ })).toBeTruthy();
  });

  it("says nothing about setup before the catalogue has arrived", () => {
    // An empty provider list means "not loaded yet", not "you have nothing configured".
    render(<Onboarding providers={[]} onSuggest={() => {}} onOpenSettings={() => {}} />);
    expect(screen.queryByText("Connect a model first")).toBeNull();
  });
});

describe("Settings", () => {
  it("points out the provider the host deep-linked to", () => {
    const { container } = render(
      <SettingsView
        providers={[cloud, ollama]}
        testResults={{}}
        testing={undefined}
        target="experiential"
        onClose={() => {}}
        onSave={() => {}}
        onRemove={() => {}}
        onTest={() => {}}
      />
    );
    // The view opens on that provider's page, and points it out.
    const card = container.querySelector("#provider-card-experiential");
    expect(card).toBeTruthy();
    expect(card?.className).toMatch(/highlighted/);
    expect(container.querySelector("#provider-card-ollama")).toBeNull();
  });

  it("can reveal only the key being typed, never a stored one", () => {
    const { container } = render(
      <SettingsView
        providers={[cloud]}
        testResults={{}}
        testing={undefined}
        route="provider:experiential"
        onClose={() => {}}
        onSave={() => {}}
        onRemove={() => {}}
        onTest={() => {}}
      />
    );
    const section = container.querySelector("section")!;
    const input = within(section).getByLabelText("API key") as HTMLInputElement;
    const reveal = within(section).getByRole("button", { name: /Show the key you typed/ });

    // Nothing typed: there is nothing to reveal, and a stored key never reaches the panel.
    expect(reveal.hasAttribute("disabled")).toBe(true);
    expect(input.type).toBe("password");

    fireEvent.change(input, { target: { value: "sk-typed" } });
    fireEvent.click(within(section).getByRole("button", { name: /Show the key you typed/ }));
    expect((within(section).getByLabelText("API key") as HTMLInputElement).type).toBe("text");
  });
});

describe("Assistant messages with code", () => {
  it("separates prose from fenced code and keeps the code exact", () => {
    const segments = parseMessage(['Here you go:', '```ts', 'const a = 1;', '```', 'Done.'].join("\n"));
    expect(segments.map(s => s.kind)).toEqual(["text", "code", "text"]);
    expect(segments[1]).toMatchObject({ content: "const a = 1;", language: "ts" });
  });

  it("treats an unterminated fence as code, because a reply is often still arriving", () => {
    const segments = parseMessage("Working:\n```python\nprint(1)");
    expect(segments[1]).toMatchObject({ kind: "code", language: "python", content: "print(1)" });
  });

  it("leaves a message with no fences as a single block of prose", () => {
    expect(parseMessage("Just words.")).toEqual([{ kind: "text", content: "Just words." }]);
  });

  it("suggests a filename from the language, and a plain one when it does not know", () => {
    expect(suggestedFilename("typescript", 0)).toBe("comu-snippet-1.ts");
    expect(suggestedFilename("klingon", 2)).toBe("comu-snippet-3.txt");
    expect(suggestedFilename(undefined, 0)).toBe("comu-snippet-1.txt");
  });

  it("offers Copy and Save on a code block and hands the host the exact content", () => {
    const onSaveCode = vi.fn();
    render(<MessageText text={"Try:\n```js\nconst x = 2;\n```"} onSaveCode={onSaveCode} />);
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save as…" }));
    expect(onSaveCode).toHaveBeenCalledWith("const x = 2;", "comu-snippet-1.js");
  });

  it("offers no Save when the host cannot accept one", () => {
    render(<MessageText text={"```\nplain\n```"} />);
    expect(screen.queryByRole("button", { name: "Save as…" })).toBeNull();
  });
});

describe("slash commands in the prompt box", () => {
  it("runs the panel's own commands as actions, never as a message to the model", () => {
    const run = (text: string) => {
      useStore.getState().setComposerText(text);
      useStore.getState().submit();
    };
    run("/clear");
    run("/new");
    run("/resume");
    run("/undo");
    expect(sent.map(m => m.type)).toEqual(["new_conversation", "new_conversation", "resume_conversation", "undo_turn"]);
    expect(useStore.getState().ui.composer.text).toBe("");
  });

  it("sends a project's command as the message, for the runtime to expand", () => {
    useStore.setState(state => ({ ui: { ...state.ui, composer: { ...state.ui.composer, modelId: "gpt-6-astra" } } }));
    useStore.getState().setComposerText("/review src/order.ts");
    useStore.getState().submit();
    expect(sent.at(-1)).toMatchObject({ type: "submit_prompt", prompt: "/review src/order.ts" });
  });

  it("keeps the commands the host reports", () => {
    useStore.getState().applyHostMessage({ type: "commands_update", commands: [{ name: "review", description: "Review a file", source: "project" }] });
    expect(useStore.getState().commands.map(c => c.name)).toEqual(["review"]);
  });
});

describe("The prompt box's permission control", () => {
  it("sets autonomy, and Plan sets the mode too, telling the host only when autonomy changes", () => {
    const store = useStore.getState();
    store.setPermissionMode("plan");
    expect(useStore.getState().ui.composer).toMatchObject({ mode: "PLAN", autonomy: "ask" });
    expect(permissionModeOf(useStore.getState().ui.composer)).toBe("plan");
    expect(sent).toEqual([]);

    store.setPermissionMode("auto");
    expect(useStore.getState().ui.composer).toMatchObject({ mode: "AUTO", autonomy: "auto" });
    expect(sent).toEqual([{ type: "set_autonomy", autonomy: "auto" }]);

    store.setPermissionMode("readonly");
    expect(permissionModeOf(useStore.getState().ui.composer)).toBe("readonly");
    // A deliberate choice outlives the configured default.
    expect(useStore.getState().autonomyTouched).toBe(true);
  });
});

describe("The open file in the prompt box", () => {
  const ready = () => useStore.setState(state => ({ ui: { ...state.ui, composer: { ...state.ui.composer, modelId: "gpt-6-astra" } } }));

  it("sends the open file with the message unless it was dismissed", () => {
    ready();
    useStore.getState().applyHostMessage({ type: "editor_context", file: { path: "src/a.ts", name: "a.ts" } });
    useStore.getState().setComposerText("explain this");
    useStore.getState().submit();
    expect(sent.at(-1)).toMatchObject({ type: "submit_prompt", attachEditor: true });

    useStore.getState().setAttachEditor(false);
    useStore.getState().setComposerText("and this");
    useStore.getState().submit();
    expect((sent.at(-1) as { attachEditor?: boolean }).attachEditor).toBeUndefined();
  });

  it("offers a file again once another is opened or other lines are selected", () => {
    const host = useStore.getState().applyHostMessage;
    host({ type: "editor_context", file: { path: "src/a.ts", name: "a.ts" } });
    useStore.getState().setAttachEditor(false);
    host({ type: "editor_context", file: { path: "src/a.ts", name: "a.ts" } });
    expect(useStore.getState().attachEditor).toBe(false);
    host({ type: "editor_context", file: { path: "src/a.ts", name: "a.ts" }, selection: { startLine: 2, endLine: 4 } });
    expect(useStore.getState().attachEditor).toBe(true);
  });

  it("sends nothing about the editor when no file is open", () => {
    ready();
    useStore.getState().applyHostMessage({ type: "editor_context" });
    useStore.getState().setComposerText("hello");
    useStore.getState().submit();
    expect((sent.at(-1) as { attachEditor?: boolean }).attachEditor).toBeUndefined();
  });
});

describe("History, files and the menu, through the host", () => {
  it("asks for the conversations, keeps them, and goes back to one", () => {
    const store = useStore.getState();
    store.listConversations();
    store.applyHostMessage({ type: "conversations_update", conversations: [{ sessionId: "s1", title: "Fix it", updatedAt: "", turns: 2, current: false }] });
    expect(useStore.getState().conversations?.map(c => c.sessionId)).toEqual(["s1"]);
    useStore.getState().setSurface("history");
    useStore.getState().openConversation("s1");
    expect(sent).toEqual([{ type: "list_conversations" }, { type: "resume_conversation", sessionId: "s1" }]);
    expect(useStore.getState().ui.surface).toBe("activity");
  });

  it("asks for files as @ is typed and keeps what came back", () => {
    useStore.getState().searchFiles("log");
    useStore.getState().applyHostMessage({ type: "file_matches", query: "log", files: ["src/login.ts"] });
    expect(sent).toEqual([{ type: "search_files", query: "log" }]);
    expect(useStore.getState().fileMatches).toEqual({ query: "log", files: ["src/login.ts"] });
  });

  it("runs the menu's commands through the host, and opens an approval's diff by its id", () => {
    useStore.getState().runHostCommand("comu.mcp.showServers");
    useStore.setState(state => ({
      session: { ...state.session, pendingApproval: { interactionId: "i1", title: "Edit", expiresAt: "" } as never }
    }));
    useStore.getState().openApprovalDiff();
    expect(sent).toEqual([
      { type: "run_command", command: "comu.mcp.showServers" },
      { type: "open_approval_diff", interactionId: "i1" }
    ]);
  });
});
