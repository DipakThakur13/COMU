import { InteractionResponse, ProviderConfig, ProviderTestResult, TaskAutonomy, TaskMode, WorkspaceMemoryEntry } from "@comu/protocol";
import { SequencedEvent, SessionState } from "./types.js";
import type { SettingKey, SettingScope, SettingState, SettingValue } from "./settings.js";

/**
 * The typed message protocol between the extension host and the webview.
 *
 * Single source of truth for both sides: the host imports these, and so does the webview, so a
 * change to a message shape is a compile error on whichever side has not caught up.
 */

export interface HostSnapshotMessage {
  type: "session_snapshot";
  /** Sequence of the last event folded into this snapshot. */
  seq: number;
  state: SessionState;
}

/** A contiguous batch of sequenced events. Batching never reorders or skips. */
export interface HostEventsMessage {
  type: "session_events";
  events: SequencedEvent[];
}

export interface HostProvidersMessage {
  type: "providers_update";
  providers: ProviderConfig[];
}

export interface HostProviderTestMessage {
  type: "provider_test_result";
  providerId: string;
  result: ProviderTestResult;
}

export interface HostSettingsMessage {
  type: "settings_update";
  defaultAutonomy: TaskAutonomy;
  defaultModelId?: string;
  /** True when the experimental React interface is the active one. */
  experimentalUi?: boolean;
}

export interface HostMemoryMessage {
  type: "memory_update";
  entries: WorkspaceMemoryEntry[];
}

export interface HostErrorMessage {
  type: "error";
  message: string;
  hint?: string;
}

export interface HostOpenSettingsMessage {
  type: "open_settings";
  targetProviderId?: string;
}

/** The custom slash commands for the workspace, for the prompt box to suggest. */
export interface HostCommandsMessage {
  type: "commands_update";
  commands: Array<{ name: string; description?: string; argumentHint?: string; source: "project" | "user" }>;
}

/** One earlier (or the current) conversation in the folder, for the panel's history list. */
export interface ConversationListItem {
  sessionId: string;
  title: string;
  updatedAt: string;
  turns: number;
  current: boolean;
}

/** The folder's conversations, newest first, as asked for by `list_conversations`. */
export interface HostConversationsMessage {
  type: "conversations_update";
  conversations: ConversationListItem[];
}

/**
 * What is open in the editor, for the prompt box to offer as context: the file, and the lines
 * selected in it. Absent `file` means no text editor has focus.
 */
export interface HostEditorContextMessage {
  type: "editor_context";
  file?: { path: string; name: string };
  selection?: { startLine: number; endLine: number };
}

/** Workspace files matching what was typed after "@", for the prompt box to offer. */
export interface HostFileMatchesMessage {
  type: "file_matches";
  query: string;
  files: string[];
}

/**
 * Every COMU setting the settings view shows, with what applies and what each scope sets. Sent
 * when asked for and whenever the configuration changes, from the panel or anywhere else.
 */
export interface HostConfigMessage {
  type: "config_update";
  settings: SettingState[];
  /** Whether a folder or workspace is open, so there is a workspace scope to write to. */
  hasWorkspace: boolean;
}

export type HostToWebviewMessage =
  | HostConfigMessage
  | HostCommandsMessage
  | HostConversationsMessage
  | HostEditorContextMessage
  | HostFileMatchesMessage
  | HostSnapshotMessage
  | HostEventsMessage
  | HostProvidersMessage
  | HostProviderTestMessage
  | HostSettingsMessage
  | HostMemoryMessage
  | HostErrorMessage
  | HostOpenSettingsMessage;

export interface WebviewReadyMessage {
  type: "webview_ready";
}

/** Sent when the replica detects a gap and can no longer be trusted. */
export interface WebviewResyncMessage {
  type: "request_snapshot";
  reason: "gap" | "initial" | "manual";
  lastSeq: number;
}

export interface WebviewSubmitMessage {
  type: "submit_prompt";
  prompt: string;
  modelId: string;
  mode: TaskMode;
  autonomy: TaskAutonomy;
  /**
   * Send the open file (and the selected lines) with the prompt, as the prompt box's chip shows.
   * The host reads them when the prompt is sent; the webview never sees file contents.
   */
  attachEditor?: boolean;
}

export interface WebviewCancelMessage {
  type: "cancel_task";
}

export interface WebviewRespondInteractionMessage {
  type: "respond_interaction";
  taskId: string;
  interactionId: string;
  response: InteractionResponse;
}

export interface WebviewOpenFileMessage {
  type: "open_file";
  path: string;
  line?: number;
}

export interface WebviewRequestDiffMessage {
  type: "request_diff";
  path: string;
}

export interface WebviewSelectModelMessage {
  type: "select_model";
  modelId: string;
}

export interface WebviewSetAutonomyMessage {
  type: "set_autonomy";
  autonomy: TaskAutonomy;
}

export interface WebviewRequestProvidersMessage {
  type: "request_providers";
}

export interface WebviewSaveProviderKeyMessage {
  type: "save_provider_key";
  providerId: string;
  key: string;
  endpoint?: string;
}

export interface WebviewRemoveProviderKeyMessage {
  type: "remove_provider_key";
  providerId: string;
}

export interface WebviewTestProviderMessage {
  type: "test_provider";
  providerId: string;
  key?: string;
  endpoint?: string;
}

/** Offers a code block from an agent response to the host, which asks where to save it. */
export interface WebviewSaveCodeMessage {
  type: "save_code";
  content: string;
  suggestedPath: string;
}

/** Undo a turn: put every file it changed back. Without a taskId, the most recent turn with changes. */
export interface WebviewUndoTurnMessage {
  type: "undo_turn";
  taskId?: string;
}

/** Asks for the workspace's custom slash commands, as "/" is typed, so a new command file shows. */
export interface WebviewRequestCommandsMessage {
  type: "request_commands";
}

/** Start a new conversation in the folder: the panel empties, the last conversation is kept. */
export interface WebviewNewConversationMessage {
  type: "new_conversation";
}

/**
 * Go back to an earlier conversation: the one named, or, with no id, the host shows the list.
 */
export interface WebviewResumeConversationMessage {
  type: "resume_conversation";
  sessionId?: string;
}

/** Asks for the folder's conversations, for the panel's history list. */
export interface WebviewListConversationsMessage {
  type: "list_conversations";
}

/** Asks for workspace files whose path matches `query`, as "@" is typed. */
export interface WebviewSearchFilesMessage {
  type: "search_files";
  query: string;
}

/** Asks for every setting's state, as the settings view opens. */
export interface WebviewRequestConfigMessage {
  type: "request_config";
}

/**
 * Sets one setting at one scope, or, with no value, removes that scope's value so the next one
 * down applies. The host checks the key and the value against SETTING_SPECS before writing.
 */
export interface WebviewUpdateSettingMessage {
  type: "update_setting";
  key: SettingKey;
  scope: SettingScope;
  value?: SettingValue;
}

/** Opens VS Code's own settings file for a scope, for what the panel does not edit itself. */
export interface WebviewOpenSettingsFileMessage {
  type: "open_settings_file";
  scope: SettingScope;
}

/** The panel's own menu, running one of the extension's commands. Only these are accepted. */
export const PANEL_HOST_COMMANDS = ["comu.mcp.showServers", "comu.mcp.forgetApprovals", "comu.openInNewTab", "comu.undoLastTurn"] as const;
export type PanelHostCommand = (typeof PANEL_HOST_COMMANDS)[number];

/** Opens the pending approval's proposed change in the editor's side-by-side diff. */
export interface WebviewOpenApprovalDiffMessage {
  type: "open_approval_diff";
  interactionId: string;
}

export interface WebviewRunCommandMessage {
  type: "run_command";
  command: PanelHostCommand;
}

export interface WebviewTelemetryMessage {
  type: "telemetry_metric";
  name: string;
  value: number;
  details?: string;
}

export type WebviewToHostMessage =
  | WebviewReadyMessage
  | WebviewResyncMessage
  | WebviewSubmitMessage
  | WebviewCancelMessage
  | WebviewRespondInteractionMessage
  | WebviewOpenFileMessage
  | WebviewRequestDiffMessage
  | WebviewSelectModelMessage
  | WebviewSetAutonomyMessage
  | WebviewRequestProvidersMessage
  | WebviewSaveProviderKeyMessage
  | WebviewRemoveProviderKeyMessage
  | WebviewTestProviderMessage
  | WebviewSaveCodeMessage
  | WebviewUndoTurnMessage
  | WebviewRequestCommandsMessage
  | WebviewNewConversationMessage
  | WebviewResumeConversationMessage
  | WebviewListConversationsMessage
  | WebviewSearchFilesMessage
  | WebviewRunCommandMessage
  | WebviewOpenApprovalDiffMessage
  | WebviewRequestConfigMessage
  | WebviewUpdateSettingMessage
  | WebviewOpenSettingsFileMessage
  | WebviewTelemetryMessage;
