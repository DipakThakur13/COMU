import { create } from "zustand";
import type { InteractionResponse, ProviderConfig, ProviderTestResult, TaskAutonomy, TaskMode } from "@comu/protocol";
import {
  ConversationListItem,
  HostToWebviewMessage,
  PanelHostCommand,
  SettingKey,
  SettingScope,
  SettingState,
  SettingValue,
  SessionState,
  UiState,
  WebviewToHostMessage,
  applySequenced,
  applySnapshot,
  createInitialSessionState,
  needsResync
} from "@comu/ui-state";

/** The `acquireVsCodeApi` surface, satisfied by VS Code at runtime and by the dev harness shim. */
export interface VsCodeApi {
  postMessage: (message: WebviewToHostMessage) => void;
  getState: () => unknown;
  setState: (state: unknown) => void;
}

/**
 * The one control for how much COMU may do, as the prompt box shows it: ask before each edit and
 * command, act without asking, plan first, or read only. It sets the task's autonomy, and Plan its
 * mode; every other mode is AUTO, which lets the runtime decide whether a message needs tools.
 */
export type PermissionMode = "ask" | "auto" | "plan" | "readonly";
export const PERMISSION_MODES: readonly PermissionMode[] = ["ask", "auto", "plan", "readonly"];

export function permissionModeOf(composer: Pick<UiState["composer"], "mode" | "autonomy">): PermissionMode {
  if (composer.mode === "PLAN" && composer.autonomy !== "readonly") return "plan";
  return composer.autonomy;
}

/** What the open editor offers as context, as the host last reported it. */
export interface EditorContext {
  file?: { path: string; name: string };
  selection?: { startLine: number; endLine: number };
}

export interface StoreState {
  session: SessionState;
  ui: UiState;
  providers: ProviderConfig[];
  providerTests: Record<string, ProviderTestResult>;
  testingProvider?: string;
  banner?: { message: string; hint?: string };
  /**
   * The provider the settings view should scroll to and highlight, set when the host deep-links
   * into settings. Cleared once the card has been reached.
   */
  settingsTarget?: string;
  /**
   * Where the settings view is: "home", a category ("models", "permissions", "agent", "sandbox",
   * "local", "mcp", "advanced"), or one provider ("provider:<id>").
   */
  settingsRoute: string;
  /** Every COMU setting as the host last reported it; undefined until it has. */
  config?: { settings: SettingState[]; hasWorkspace: boolean };
  /** Which scope the settings view writes to. */
  settingsScope: SettingScope;
  setSettingsRoute: (route: string) => void;
  setSettingsScope: (scope: SettingScope) => void;
  /** Sets a setting at a scope; no value removes that scope's value. Shown at once, confirmed by the host. */
  updateSetting: (key: SettingKey, scope: SettingScope, value?: SettingValue) => void;
  openSettingsFile: (scope: SettingScope) => void;
  /**
   * True once the user has chosen an autonomy level in this session. The host's configured default
   * must not overwrite a deliberate choice, which is the one thing that would quietly widen what
   * COMU may do without asking.
   */
  autonomyTouched: boolean;

  applyHostMessage: (message: HostToWebviewMessage) => void;
  post: (message: WebviewToHostMessage) => void;

  setSurface: (surface: UiState["surface"]) => void;
  setDrawer: (drawer: UiState["drawer"]) => void;
  setSettingsOpen: (open: boolean) => void;
  setComposerText: (text: string) => void;
  setMode: (mode: TaskMode) => void;
  setAutonomy: (autonomy: TaskAutonomy) => void;
  setModel: (modelId: string) => void;
  toggleExpanded: (id: string) => void;
  setShowElided: (show: boolean) => void;
  submit: () => void;
  /** Sends the prompt box's text as the answer to the question the task is waiting on. */
  answerFromComposer: () => void;
  cancel: () => void;
  /** Asks the host to rewind the code to before a turn. The host confirms with the person first. */
  undoTurn: (taskId: string) => void;
  /** The project's and the person's slash commands, as the host last reported them. */
  commands: Array<{ name: string; description?: string; argumentHint?: string; source: "project" | "user" }>;
  /** Asks the host for the commands again, as "/" is typed. */
  requestCommands: () => void;
  /** A new conversation in the folder; the host empties the panel when it has started. */
  newConversation: () => void;
  /** Asks the host for the list of earlier conversations, to resume one. */
  resumeConversation: () => void;
  /** The folder's conversations, for the history view; undefined until the host has sent them. */
  conversations?: ConversationListItem[];
  /** Asks the host for the folder's conversations. */
  listConversations: () => void;
  /** Goes back to one conversation from the history view. */
  openConversation: (sessionId: string) => void;
  /** The open file and selection the host last reported; the prompt box shows it as a chip. */
  editor: EditorContext;
  /** Whether the next prompt carries the open file. Each new file or selection offers it again. */
  attachEditor: boolean;
  setAttachEditor: (attach: boolean) => void;
  /** Files matching what follows "@", as the host last answered. */
  fileMatches?: { query: string; files: string[] };
  searchFiles: (query: string) => void;
  setPermissionMode: (mode: PermissionMode) => void;
  /** Runs one of the extension's commands from the panel's menu. */
  runHostCommand: (command: PanelHostCommand) => void;
  /** Opens the pending approval's change in the editor's own diff view. */
  openApprovalDiff: () => void;
  respondInteraction: (response: InteractionResponse) => void;
  saveProviderKey: (providerId: string, key: string, endpoint?: string) => void;
  removeProviderKey: (providerId: string) => void;
  testProvider: (providerId: string, key?: string, endpoint?: string) => void;
  openFile: (path: string) => void;
  requestDiff: (path: string) => void;
  openAllChangedFiles: () => void;
  saveCode: (content: string, suggestedPath: string) => void;
  reportTelemetry: (name: string, value: number, details?: string) => void;
  clearSettingsTarget: () => void;
  dismissBanner: () => void;
}

const initialUi: UiState = {
  surface: "activity",
  settingsOpen: false,
  composer: { text: "", mode: "AUTO", autonomy: "ask" },
  expandedActivityIds: [],
  showElided: false
};

let vscodeApi: VsCodeApi | undefined;

export function setVsCodeApi(api: VsCodeApi) {
  vscodeApi = api;
}

export const useStore = create<StoreState>((set, get) => ({
  session: createInitialSessionState(),
  ui: initialUi,
  providers: [],
  providerTests: {},
  autonomyTouched: false,
  settingsRoute: "home",
  settingsScope: "user",

  post: message => {
    vscodeApi?.postMessage(message);
  },

  applyHostMessage: message => {
    switch (message.type) {
      case "session_snapshot":
        set({ session: applySnapshot(message.state, message.seq) });
        break;

      case "session_events": {
        let session = get().session;
        for (const sequenced of message.events) {
          session = applySequenced(session, sequenced);
          // A gap means the replica is stale: stop applying and ask for the truth.
          if (needsResync(session)) {
            get().post({ type: "request_snapshot", reason: "gap", lastSeq: session.replication.lastSeq });
            break;
          }
        }
        set({ session });
        break;
      }

      case "providers_update":
        set({ providers: message.providers });
        break;

      case "commands_update":
        set({ commands: message.commands });
        break;

      case "conversations_update":
        set({ conversations: message.conversations });
        break;

      case "config_update":
        set(state => ({
          config: { settings: message.settings, hasWorkspace: message.hasWorkspace },
          // A workspace scope that no longer exists cannot stay selected.
          settingsScope: message.hasWorkspace ? state.settingsScope : "user"
        }));
        break;

      case "editor_context": {
        const previous = get().editor;
        const editor: EditorContext = {
          ...(message.file ? { file: message.file } : {}),
          ...(message.file && message.selection ? { selection: message.selection } : {})
        };
        // Dismissing the chip is for what it showed: another file or another selection is offered again.
        const changed =
          previous.file?.path !== editor.file?.path ||
          previous.selection?.startLine !== editor.selection?.startLine ||
          previous.selection?.endLine !== editor.selection?.endLine;
        set(state => ({ editor, attachEditor: changed ? true : state.attachEditor }));
        break;
      }

      case "file_matches":
        set({ fileMatches: { query: message.query, files: message.files } });
        break;

      case "provider_test_result":
        set(state => ({
          providerTests: { ...state.providerTests, [message.providerId]: message.result },
          testingProvider: state.testingProvider === message.providerId ? undefined : state.testingProvider
        }));
        break;

      case "settings_update":
        set(state => ({
          ui: {
            ...state.ui,
            composer: {
              ...state.ui.composer,
              // A default is a starting point, not an override. Once the user has picked a level
              // this session, the host's configured default stops applying.
              autonomy: state.autonomyTouched ? state.ui.composer.autonomy : message.defaultAutonomy,
              modelId: state.ui.composer.modelId ?? message.defaultModelId
            }
          }
        }));
        break;

      case "memory_update":
        set(state => ({ session: { ...state.session, memory: message.entries } }));
        break;

      case "open_settings":
        set(state => ({
          ui: { ...state.ui, settingsOpen: true },
          settingsTarget: message.targetProviderId,
          settingsRoute: message.targetProviderId ? `provider:${message.targetProviderId}` : "home"
        }));
        // The catalogue may have changed since it was last pushed, and this is the one view where
        // a stale credential status is actively misleading.
        get().post({ type: "request_providers" });
        get().post({ type: "request_config" });
        break;

      case "error":
        set({ banner: { message: message.message, hint: message.hint } });
        break;

      default:
        break;
    }
  },

  setSurface: surface => set(state => ({ ui: { ...state.ui, surface } })),
  setDrawer: drawer => set(state => ({ ui: { ...state.ui, drawer: state.ui.drawer === drawer ? undefined : drawer } })),
  setSettingsOpen: settingsOpen => {
    set(state => ({ ui: { ...state.ui, settingsOpen }, ...(settingsOpen ? { settingsRoute: "home" } : {}) }));
    if (settingsOpen) {
      get().post({ type: "request_providers" });
      get().post({ type: "request_config" });
    }
  },
  setSettingsRoute: settingsRoute => set({ settingsRoute }),
  setSettingsScope: settingsScope => set({ settingsScope }),
  updateSetting: (key, scope, value) => {
    set(state => {
      if (!state.config) return {};
      const settings = state.config.settings.map(setting => {
        if (setting.key !== key) return setting;
        const next: SettingState = { ...setting };
        if (scope === "user") {
          if (value === undefined) delete next.user;
          else next.user = value;
        } else if (value === undefined) delete next.workspace;
        else next.workspace = value;
        next.value = next.workspace ?? next.user ?? next.defaultValue;
        return next;
      });
      return { config: { ...state.config, settings } };
    });
    get().post({ type: "update_setting", key, scope, ...(value === undefined ? {} : { value }) });
  },
  openSettingsFile: scope => get().post({ type: "open_settings_file", scope }),
  setComposerText: text => set(state => ({ ui: { ...state.ui, composer: { ...state.ui.composer, text } } })),
  setMode: mode => set(state => ({ ui: { ...state.ui, composer: { ...state.ui.composer, mode } } })),
  setModel: modelId => {
    set(state => ({ ui: { ...state.ui, composer: { ...state.ui.composer, modelId } } }));
    get().post({ type: "select_model", modelId });
  },
  setAutonomy: autonomy => {
    set(state => ({ ui: { ...state.ui, composer: { ...state.ui.composer, autonomy } }, autonomyTouched: true }));
    get().post({ type: "set_autonomy", autonomy });
  },
  toggleExpanded: id =>
    set(state => ({
      ui: {
        ...state.ui,
        expandedActivityIds: state.ui.expandedActivityIds.includes(id)
          ? state.ui.expandedActivityIds.filter(x => x !== id)
          : [...state.ui.expandedActivityIds, id]
      }
    })),
  setShowElided: showElided => set(state => ({ ui: { ...state.ui, showElided } })),

  submit: () => {
    const { ui, post } = get();
    const prompt = ui.composer.text.trim();
    // The panel's own commands are actions, never a message to the model.
    const own = /^\/(clear|new|resume|undo)$/i.exec(prompt)?.[1]?.toLowerCase();
    if (own) {
      if (own === "undo") post({ type: "undo_turn" });
      else post({ type: own === "resume" ? "resume_conversation" : "new_conversation" });
      set(state => ({ ui: { ...state.ui, composer: { ...state.ui.composer, text: "" } } }));
      return;
    }
    if (!prompt || !ui.composer.modelId) return;
    const { editor, attachEditor } = get();
    post({
      type: "submit_prompt",
      prompt,
      modelId: ui.composer.modelId,
      mode: ui.composer.mode,
      autonomy: ui.composer.autonomy,
      ...(attachEditor && editor.file ? { attachEditor: true } : {})
    });
    set(state => ({ ui: { ...state.ui, composer: { ...state.ui.composer, text: "" } } }));
  },

  answerFromComposer: () => {
    const { ui, session } = get();
    const value = ui.composer.text.trim();
    if (!value || !session.pendingInteraction || session.pendingInteraction.type === "APPROVAL") return;
    get().respondInteraction({ type: "INPUT", value });
    set(state => ({ ui: { ...state.ui, composer: { ...state.ui.composer, text: "" } } }));
  },

  cancel: () => {
    get().post({ type: "cancel_task" });
    set(state => ({ session: { ...state.session, status: "cancelling" } }));
  },

  undoTurn: taskId => {
    get().post({ type: "undo_turn", taskId });
  },

  commands: [],

  requestCommands: () => {
    get().post({ type: "request_commands" });
  },

  newConversation: () => {
    get().post({ type: "new_conversation" });
  },

  resumeConversation: () => {
    get().post({ type: "resume_conversation" });
  },

  listConversations: () => {
    get().post({ type: "list_conversations" });
  },

  openConversation: sessionId => {
    get().post({ type: "resume_conversation", sessionId });
    set(state => ({ ui: { ...state.ui, surface: "activity" } }));
  },

  editor: {},
  attachEditor: true,
  setAttachEditor: attachEditor => set({ attachEditor }),

  searchFiles: query => {
    get().post({ type: "search_files", query });
  },

  setPermissionMode: mode => {
    const autonomy = mode === "plan" ? "ask" : mode;
    const taskMode = mode === "plan" ? "PLAN" : "AUTO";
    const changedAutonomy = get().ui.composer.autonomy !== autonomy;
    set(state => ({
      ui: { ...state.ui, composer: { ...state.ui.composer, mode: taskMode, autonomy } },
      autonomyTouched: true
    }));
    if (changedAutonomy) get().post({ type: "set_autonomy", autonomy });
  },

  runHostCommand: command => {
    get().post({ type: "run_command", command });
  },

  openApprovalDiff: () => {
    const pending = get().session.pendingApproval;
    if (pending?.interactionId) get().post({ type: "open_approval_diff", interactionId: pending.interactionId });
  },

  respondInteraction: response => {
    const { session, post } = get();
    const pending = session.pendingApproval ?? session.pendingInteraction;
    if (!pending || !session.taskId) return;
    const interactionId = "interactionId" in pending ? pending.interactionId : undefined;
    if (!interactionId) return;
    post({ type: "respond_interaction", taskId: session.taskId, interactionId, response });
    // Clear optimistically: the authoritative interaction.responded event confirms it.
    set(state => ({ session: { ...state.session, pendingApproval: undefined, pendingInteraction: undefined } }));
  },

  saveProviderKey: (providerId, key, endpoint) => {
    get().post({ type: "save_provider_key", providerId, key, endpoint });
  },

  removeProviderKey: providerId => {
    get().post({ type: "remove_provider_key", providerId });
    set(state => {
      const next = { ...state.providerTests };
      delete next[providerId];
      return { providerTests: next };
    });
  },

  testProvider: (providerId, key, endpoint) => {
    set({ testingProvider: providerId });
    get().post({ type: "test_provider", providerId, key, endpoint });
  },

  openFile: path => get().post({ type: "open_file", path }),
  requestDiff: path => get().post({ type: "request_diff", path }),

  openAllChangedFiles: () => {
    const { session, post } = get();
    for (const change of session.changes) post({ type: "open_file", path: change.path });
  },

  saveCode: (content, suggestedPath) => get().post({ type: "save_code", content, suggestedPath }),

  reportTelemetry: (name, value, details) =>
    get().post({ type: "telemetry_metric", name, value: Math.round(value), details }),

  clearSettingsTarget: () => set({ settingsTarget: undefined }),

  dismissBanner: () => set({ banner: undefined })
}));

/** Wires host messages into the store and announces readiness. Returns a disposer. */
export function connectToHost(api: VsCodeApi): () => void {
  setVsCodeApi(api);
  const onMessage = (event: MessageEvent) => {
    const message = event.data as HostToWebviewMessage;
    if (message && typeof message.type === "string") {
      useStore.getState().applyHostMessage(message);
    }
  };
  window.addEventListener("message", onMessage);
  api.postMessage({ type: "webview_ready" });
  api.postMessage({ type: "request_snapshot", reason: "initial", lastSeq: -1 });
  return () => window.removeEventListener("message", onMessage);
}
