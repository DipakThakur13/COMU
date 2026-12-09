import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { WebviewMessage, ExtensionMessage } from '../protocol/messages';
import { AgentEvent, TaskAutonomy, TASK_AUTONOMY_LEVELS, interactiveTaskLimits } from '@comu/protocol';
import { PANEL_HOST_COMMANDS, restoredTurn } from '@comu/ui-state';
import type { HostToWebviewMessage, WebviewToHostMessage } from '@comu/ui-state';
import { applyUnifiedDiff } from '@comu/diff-engine';
import { RuntimeClient } from '../runtime/runtime_client';
import { SSEClient } from '../runtime/sse_client';
import { TaskSessionStore } from '../sessions/task_session_store';
import { getWorkspaceContext, unambiguousWorkspaceRoot } from '../workspace/workspace_context';
import { listConversations, loadSession, readConversation } from '@comu/session-store';
import { getEditorContext, EditorContextInfo } from '../workspace/editor_context';
import { globalDiffProvider, openDiff } from '../diff/diff_viewer';
import { ProviderManager } from './provider_manager';
import { ReplicaPublisher } from '../sessions/replica_publisher';
import type { DiagnosticsPublisher } from '../workspace/diagnostics_publisher';
import { searchWorkspaceFiles } from '../workspace/file_search';
import { checkSettingUpdate, readSettings } from './settings_bridge';

export interface ChatControllerDeps {
    runtimeClient: RuntimeClient;
    providerManager: ProviderManager;
    diagnostics?: DiagnosticsPublisher;
    /** Called when this surface is used, so the editor's commands act on the one last used. */
    onActive?: (controller: ChatController) => void;
    /** Called as a task starts and ends here, for the status bar. */
    onBusyChange?: () => void;
    /** Called when a provider's models change, so every open surface hears of it. */
    onProvidersChanged?: () => void;
}

type IncomingMessage = WebviewMessage | WebviewToHostMessage;

/** The selected text sent with a message: enough for a function, not a whole file. */
const MAX_SELECTION_CHARS = 20_000;

/**
 * One conversation surface: the sidebar, or a COMU tab in the editor. Each has its own webview,
 * its own conversation, its own event stream and its own session state, so two tabs are two
 * conversations, as two chats are. The runtime, the providers and the settings are shared.
 */
export class ChatController {
    private readonly replica = new ReplicaPublisher();
    private readonly sessionStore = new TaskSessionStore();
    private readonly sseClient: SSEClient;
    private threadRestored = false;
    /** The conversation this surface shows: each prompt continues it. */
    private conversation?: string;
    /** The workspace folder the current task runs in, for resolving the paths its events name. */
    private taskRoot?: string;
    /** The last text editor the person was in. A tab in the editor area takes the focus from it. */
    private lastEditor?: vscode.TextEditor;
    private editorTimer?: NodeJS.Timeout;
    private readonly disposables: vscode.Disposable[] = [];

    /** A new tab starts a conversation of its own, rather than showing the folder's current one. */
    private readonly fresh: boolean;
    /** In the editor area, files open beside this surface rather than over it. */
    private readonly inEditor: boolean;

    constructor(
        private readonly webview: vscode.Webview,
        private readonly deps: ChatControllerDeps,
        options: { fresh?: boolean; inEditor?: boolean } = {}
    ) {
        this.fresh = options.fresh === true;
        this.inEditor = options.inEditor === true;
        this.replica.attach(webview);
        this.sseClient = new SSEClient(
            event => this.handleAgentEvent(event),
            error => {
                console.error('SSE Error:', error);
                this.sendErrorToWebview(`Connection dropped: ${error.message}`);
            }
        );
        this.lastEditor = fileEditor(vscode.window.activeTextEditor);
        this.disposables.push(
            webview.onDidReceiveMessage((data: IncomingMessage) => this.handleMessage(data)),
            vscode.window.onDidChangeActiveTextEditor(editor => {
                const usable = fileEditor(editor);
                if (usable) this.lastEditor = usable;
                else if (this.lastEditor && !vscode.window.visibleTextEditors.includes(this.lastEditor)) this.lastEditor = undefined;
                this.scheduleEditorContext();
            }),
            vscode.window.onDidChangeTextEditorSelection(event => {
                if (fileEditor(event.textEditor)) {
                    this.lastEditor = event.textEditor;
                    this.scheduleEditorContext();
                }
            }),
            vscode.window.onDidChangeVisibleTextEditors(() => {
                if (this.lastEditor && !vscode.window.visibleTextEditors.includes(this.lastEditor)) {
                    this.lastEditor = undefined;
                    this.scheduleEditorContext();
                }
            })
        );
    }

    public dispose() {
        this.sseClient.disconnect();
        this.replica.dispose();
        if (this.editorTimer) clearTimeout(this.editorTimer);
        for (const d of this.disposables) d.dispose();
        this.disposables.length = 0;
    }

    private post(message: HostToWebviewMessage | ExtensionMessage) {
        void this.webview.postMessage(message);
    }

    public isBusy(): boolean {
        const state = this.replica.getState();
        return !!state.taskId && (state.status === 'running' || state.status === 'waiting_for_user' || state.status === 'cancelling');
    }

    public isWaiting(): boolean {
        const state = this.replica.getState();
        return !!state.pendingApproval || !!state.pendingInteraction;
    }

    private async handleMessage(data: IncomingMessage) {
        this.deps.onActive?.(this);
        switch (data.type) {
            case 'ready':
            case 'webview_ready':
                this.restoreThreadFromSession();
                this.sendSettingsToWebview();
                this.sendEditorContext();
                this.sendProvidersToWebview().catch(() => {});
                break;
            case 'telemetry_metric':
                console.log(`[COMU WEBVIEW] Telemetry metric: ${data.name} = ${data.value}ms ${data.details ? '(' + data.details + ')' : ''}`);
                break;
            case 'submit_prompt':
                await this.handleSubmitPrompt(data.prompt, data.modelId, data.mode, data.autonomy, 'attachEditor' in data && data.attachEditor === true);
                break;
            case 'undo_turn':
                await this.undoTurn(data.taskId);
                break;
            case 'request_commands':
                await this.sendCommandsToWebview();
                break;
            case 'new_conversation':
                await this.newConversation();
                break;
            case 'resume_conversation':
                if ('sessionId' in data && typeof data.sessionId === 'string') await this.openConversation(data.sessionId);
                else await this.resumeConversation();
                break;
            case 'list_conversations':
                await this.sendConversationsToWebview();
                break;
            case 'search_files': {
                const files = await searchWorkspaceFiles(String(data.query ?? ''));
                this.post({ type: 'file_matches', query: data.query, files });
                break;
            }
            case 'run_command':
                // Only the panel's own menu items: a webview never runs an arbitrary command.
                if ((PANEL_HOST_COMMANDS as readonly string[]).includes(data.command)) {
                    await vscode.commands.executeCommand(data.command);
                }
                break;
            case 'open_approval_diff':
                await this.openApprovalDiff(data.interactionId);
                break;
            case 'request_config':
                this.sendConfigToWebview();
                break;
            case 'update_setting':
                await this.updateSetting(data);
                break;
            case 'open_settings_file':
                await vscode.commands.executeCommand(data.scope === 'workspace' ? 'workbench.action.openWorkspaceSettingsFile' : 'workbench.action.openSettingsJson');
                break;
            case 'cancel_task':
                await this.handleCancelTask();
                break;
            case 'request_diff':
                await this.handleRequestDiff(data.path);
                break;
            case 'open_file':
                await this.handleOpenFile(data.path, data.line);
                break;
            case 'save_code':
                await this.handleSaveCode(data.content, data.suggestedPath);
                break;
            case 'request_providers':
                await this.sendProvidersToWebview();
                break;
            case 'request_snapshot':
                // The replica detected a gap (or is starting) and needs the authoritative state.
                this.replica.sendSnapshot();
                break;
            case 'set_autonomy':
                await vscode.workspace.getConfiguration('comu').update('defaultAutonomy', data.autonomy, vscode.ConfigurationTarget.Global);
                break;
            case 'save_provider_key':
                if (data.key && data.key.trim()) {
                    await this.deps.providerManager.setProviderKey(data.providerId, data.key);
                }
                if (data.endpoint !== undefined) {
                    await this.deps.providerManager.setProviderEndpoint(data.providerId, data.endpoint);
                }
                this.deps.onProvidersChanged?.();
                await this.pushConfigToRuntime();
                void vscode.window.showInformationMessage(`Configuration for ${data.providerId} saved.`);
                break;
            case 'remove_provider_key':
                await this.deps.providerManager.setProviderKey(data.providerId, '');
                this.deps.onProvidersChanged?.();
                await this.pushConfigToRuntime();
                void vscode.window.showInformationMessage(`API key for ${data.providerId} removed.`);
                break;
            case 'test_provider': {
                const result = await this.deps.providerManager.testConnection(data.providerId, data.key, data.endpoint);
                this.post({ type: 'provider_test_result', providerId: data.providerId, result });
                // Every outcome changes the badge, not only success.
                this.deps.onProvidersChanged?.();
                if (result.status === 'CONNECTED') {
                    void vscode.window.showInformationMessage(`Connection to ${data.providerId} successful!${result.latencyMs ? ` (${result.latencyMs}ms)` : ''}`);
                    await this.pushConfigToRuntime();
                } else if (result.status === 'UNCHECKED') {
                    void vscode.window.showInformationMessage(result.message || `No connection test exists for ${data.providerId}.`);
                } else {
                    void vscode.window.showErrorMessage(`Connection test failed for ${data.providerId}: ${result.message || 'Unknown error'}`);
                }
                break;
            }
            case 'open_settings':
                this.openSettings(data.targetProviderId);
                break;
            case 'respond_interaction':
                try {
                    await this.deps.runtimeClient.respondInteraction(data.taskId, data.interactionId, data.response);
                } catch (e: any) {
                    void vscode.window.showErrorMessage(`Failed to respond to interaction: ${e.message}`);
                }
                break;
        }
    }

    public openSettings(targetProviderId?: string) {
        this.post({ type: 'open_settings', targetProviderId });
    }

    public async sendProvidersToWebview(forceRefresh: boolean = false) {
        // The cached catalogue first, for a first paint with no wait; then the resolved one.
        const cached = this.deps.providerManager.getCachedProvidersState();
        if (cached && cached.length > 0) {
            this.post({ type: 'providers_update', providers: cached });
        }
        const providers = await this.deps.providerManager.getProvidersState(forceRefresh);
        this.post({ type: 'providers_update', providers });
    }

    private async pushConfigToRuntime() {
        const config = await this.deps.providerManager.getRawConfig();
        await this.deps.runtimeClient.pushConfig(config);
    }

    /** A runtime event for this surface's task. */
    private handleAgentEvent(event: any): boolean {
        const added = this.sessionStore.addEvent(event);
        if (added) {
            this.replica.publish(event);
            if (event?.type === 'change.created' && typeof event.path === 'string') {
                void this.deps.diagnostics?.analyse(event.path, this.taskRoot);
            }
            const payload = event?.type === 'task.failed' ? event.payload : undefined;
            if (payload?.code === 'MODEL_UNAVAILABLE' && typeof payload.providerId === 'string' && typeof payload.modelId === 'string') {
                this.deps.providerManager.markModelUnavailable(payload.providerId, payload.modelId);
                this.deps.onProvidersChanged?.();
            }
            if (/^task\.(completed|failed|cancelled)$/.test(String(event?.type)) || event?.type === 'interaction.requested' || event?.type === 'interaction.responded') {
                this.deps.onBusyChange?.();
            }
        }
        return added;
    }

    public setConnectionState(connected: boolean) {
        this.sessionStore.setOffline(!connected);
        this.replica.setConnection(connected ? 'online' : 'offline');
    }

    private getDefaultAutonomy(): TaskAutonomy {
        const configured = String(vscode.workspace.getConfiguration('comu').get<string>('defaultAutonomy') || 'ask').toLowerCase();
        return (TASK_AUTONOMY_LEVELS as readonly string[]).includes(configured) ? (configured as TaskAutonomy) : 'ask';
    }

    /** Every COMU setting, with what the user and the workspace each set, for the settings view. */
    public sendConfigToWebview() {
        this.post({
            type: 'config_update',
            settings: readSettings(vscode.workspace.getConfiguration('comu')),
            hasWorkspace: !!vscode.workspace.workspaceFolders?.length || !!vscode.workspace.workspaceFile
        });
    }

    /**
     * Writes one setting the panel changed, after checking it. The configuration change that follows
     * sends the new state to every surface, so nothing here answers the panel directly unless the
     * change is refused.
     */
    private async updateSetting(message: { key?: unknown; scope?: unknown; value?: unknown }) {
        const hasWorkspace = !!vscode.workspace.workspaceFolders?.length || !!vscode.workspace.workspaceFile;
        const update = checkSettingUpdate(message, hasWorkspace);
        if ('error' in update) {
            this.post({ type: 'error', message: update.error });
            this.sendConfigToWebview();
            return;
        }
        const target = update.scope === 'workspace' ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
        try {
            await vscode.workspace.getConfiguration('comu').update(update.key, update.value, target);
        } catch (e: any) {
            this.post({ type: 'error', message: `Could not save comu.${update.key}: ${e?.message ?? e}` });
            this.sendConfigToWebview();
        }
    }

    public sendSettingsToWebview() {
        this.post({
            type: 'settings_update',
            defaultAutonomy: this.getDefaultAutonomy(),
            defaultModelId: vscode.workspace.getConfiguration('comu').get<string>('defaultModel')
        });
    }

    private scheduleEditorContext() {
        if (this.editorTimer) clearTimeout(this.editorTimer);
        this.editorTimer = setTimeout(() => this.sendEditorContext(), 150);
    }

    /** The open file and the selected lines, for the prompt box's chip. Never the file's text. */
    private sendEditorContext() {
        const editor = this.lastEditor;
        if (!editor) {
            this.post({ type: 'editor_context' });
            return;
        }
        const uri = editor.document.uri;
        const selection = editor.selection;
        this.post({
            type: 'editor_context',
            file: { path: vscode.workspace.asRelativePath(uri, false), name: path.basename(uri.fsPath) },
            ...(selection.isEmpty ? {} : { selection: { startLine: selection.start.line + 1, endLine: selection.end.line + (selection.end.character === 0 && selection.end.line > selection.start.line ? 0 : 1) } })
        });
    }

    /** What goes with a prompt about the editor: the files open, and the one in use if asked for. */
    private editorForTask(attach: boolean): EditorContextInfo & { attached?: boolean } {
        const base = getEditorContext();
        const editor = this.lastEditor;
        if (!editor) return base;
        const activeFile = editor.document.uri.fsPath;
        if (!attach) return { ...base, activeFile };
        const sel = editor.selection;
        const text = sel.isEmpty ? '' : editor.document.getText(sel);
        return {
            ...base,
            activeFile,
            attached: true,
            ...(sel.isEmpty
                ? { selection: undefined }
                : {
                      selection: {
                          filePath: activeFile,
                          startLine: sel.start.line + 1,
                          startCharacter: sel.start.character,
                          endLine: sel.end.line + 1,
                          endCharacter: sel.end.character,
                          text: text.length > MAX_SELECTION_CHARS ? `${text.slice(0, MAX_SELECTION_CHARS)}\n… (selection truncated)` : text
                      }
                  })
        };
    }

    /**
     * Puts the workspace's session back, once, when the surface first opens: this is what makes
     * the thread survive closing VS Code. A new tab starts empty instead.
     */
    private restoreThreadFromSession() {
        if (this.threadRestored) return;
        this.threadRestored = true;
        if (this.fresh) return;
        const root = unambiguousWorkspaceRoot();
        if (!root) return;
        try {
            const session = loadSession(root, { readOnly: true });
            this.replica.restoreThread(session.turns.filter(turn => !turn.textDropped).map(restoredTurn));
            this.conversation = listConversations(root, { readOnly: true }).find(c => c.current)?.sessionId;
        } catch (e: any) {
            console.error(`[COMU] The session for ${root} could not be read: ${e?.message || e}`);
        }
    }

    private async handleSubmitPrompt(prompt: string, modelId: string, mode?: 'AUTO' | 'CHAT' | 'ASK' | 'PLAN' | 'AGENT', autonomy?: TaskAutonomy, attachEditor = false) {
        if (!prompt) return;
        if (!modelId) {
            this.sendErrorToWebview('Choose a model in the prompt box before starting a task.');
            return;
        }
        const effectiveAutonomy: TaskAutonomy = autonomy && (TASK_AUTONOMY_LEVELS as readonly string[]).includes(autonomy) ? autonomy : this.getDefaultAutonomy();

        const check = await this.deps.providerManager.isProviderConfigured(modelId);
        if (!check.configured) {
            const errMsg = check.message || `Provider for model "${modelId}" is not configured. Please add your API key in Settings.`;
            this.sendErrorToWebview(errMsg);
            this.openSettings(check.providerId);
            return;
        }

        const workspaceCtx = await getWorkspaceContext();
        if (!workspaceCtx) {
            void vscode.window.showErrorMessage('Open a workspace or select a valid workspace folder to use COMU.');
            return;
        }

        try {
            // A new tab's first message starts its own conversation, leaving the folder's last one as it was.
            if (!this.conversation && this.fresh) {
                this.conversation = await this.deps.runtimeClient.newConversation({ rootPath: workspaceCtx.rootPath });
            }
            const taskInfo = await this.deps.runtimeClient.createTask({
                taskId: `task-${Date.now()}`,
                prompt,
                modelId,
                mode: mode || 'AUTO',
                autonomy: effectiveAutonomy,
                workspace: workspaceCtx,
                editor: this.editorForTask(attachEditor),
                repoMap: { maxTokens: repoMapTokens() },
                sandbox: sandboxSettings(),
                limits: taskLimits(),
                ...(this.conversation ? { sessionId: this.conversation } : {})
            });
            this.conversation = taskInfo.sessionId ?? this.conversation;

            this.taskRoot = workspaceCtx.rootPath;
            this.sessionStore.startNewTask(taskInfo.taskId, prompt, modelId, mode);
            this.replica.beginTask({ taskId: taskInfo.taskId, prompt, modelId, autonomy: effectiveAutonomy, mode });
            this.deps.onBusyChange?.();

            const url = this.deps.runtimeClient.getEventStreamUrl(taskInfo.taskId);
            const headers = await this.deps.runtimeClient.getHeaders();
            await this.sseClient.connect(url, headers);
        } catch (e: any) {
            this.sendErrorToWebview(`Failed to start task: ${e.message}`);
        }
    }

    private async handleOpenFile(filePath: string, line?: number) {
        try {
            const workspaceCtx = await getWorkspaceContext();
            let fullPath = filePath;
            if (!path.isAbsolute(filePath) && workspaceCtx?.rootPath) {
                fullPath = path.join(workspaceCtx.rootPath, filePath);
            }
            if (fs.existsSync(fullPath)) {
                const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(fullPath));
                const editor = await vscode.window.showTextDocument(doc, { preview: true, viewColumn: this.besideColumn() });
                if (line !== undefined && line > 0) {
                    const pos = new vscode.Position(line - 1, 0);
                    editor.selection = new vscode.Selection(pos, pos);
                    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
                }
            }
        } catch (e: any) {
            console.error('[COMU] Failed to open file:', e);
        }
    }

    /**
     * Where a file opens. From the sidebar, wherever the editor would open it; from a COMU tab, in
     * the column of the file last worked in, or beside the tab, so the conversation stays in view.
     */
    private besideColumn(): vscode.ViewColumn | undefined {
        if (!this.inEditor) return undefined;
        return this.lastEditor?.viewColumn ?? vscode.ViewColumn.Beside;
    }

    private async handleSaveCode(content: string, suggestedPath?: string) {
        const workspaceCtx = await getWorkspaceContext();
        if (!workspaceCtx?.rootPath) {
            void vscode.window.showErrorMessage('Open a workspace folder before saving code.');
            return;
        }
        const root = path.resolve(workspaceCtx.rootPath);
        const filePath = await vscode.window.showInputBox({
            title: 'Save COMU code to workspace',
            prompt: 'Relative file path',
            value: suggestedPath || 'snippet.txt',
            validateInput: value => {
                const trimmed = value.trim();
                if (!trimmed) return 'Enter a file path.';
                if (path.isAbsolute(trimmed)) return 'Use a path relative to the open workspace.';
                const relative = path.relative(root, path.resolve(root, trimmed));
                return relative.startsWith('..') || path.isAbsolute(relative) ? 'The file must stay inside the open workspace.' : undefined;
            }
        });
        if (!filePath) return;
        const target = path.resolve(root, filePath.trim());
        const relative = path.relative(root, target);
        if (relative.startsWith('..') || path.isAbsolute(relative)) {
            void vscode.window.showErrorMessage('COMU can only save code inside the open workspace.');
            return;
        }
        try {
            await fs.promises.mkdir(path.dirname(target), { recursive: true });
            await fs.promises.writeFile(target, content, 'utf8');
            const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(target));
            await vscode.window.showTextDocument(doc, { preview: false, viewColumn: this.besideColumn() });
            void vscode.window.showInformationMessage(`Saved COMU code to ${relative}.`);
        } catch (e: any) {
            void vscode.window.showErrorMessage(`Unable to save COMU code: ${e.message}`);
        }
    }

    public async handleCancelTask() {
        const state = this.sessionStore.getState();
        if (state.taskId && (state.status === 'running' || state.status === 'waiting_for_user')) {
            try {
                state.status = 'cancelling';
                await this.deps.runtimeClient.cancelTask(state.taskId);
            } catch (e: any) {
                void vscode.window.showErrorMessage(`Cancel failed: ${e.message}`);
            }
        }
    }

    private async handleRequestDiff(targetPath: string) {
        const state = this.sessionStore.getState();
        if (state.taskId) {
            await openDiff(this.deps.runtimeClient, state.taskId, targetPath);
        }
    }

    /**
     * The change an approval proposes, in the editor's own side-by-side diff: the file as it is on
     * the left, as it would be on the right. Nothing is written; the approval still decides.
     */
    private async openApprovalDiff(interactionId: string) {
        const pending = this.replica.getState().pendingApproval;
        const file = pending && pending.interactionId === interactionId ? pending.payload?.file : undefined;
        if (!file) return;
        const workspaceCtx = await getWorkspaceContext();
        const root = this.taskRoot ?? workspaceCtx?.rootPath;
        const full = path.isAbsolute(file.path) || !root ? file.path : path.join(root, file.path);
        let before = '';
        if (file.operation !== 'CREATE') {
            try {
                before = await fs.promises.readFile(full, 'utf8');
            } catch {
                before = '';
            }
        }
        const after = file.operation === 'CREATE' && typeof file.content === 'string' ? file.content : applyUnifiedDiff(file.diff, before);
        if (after === undefined) {
            void vscode.window.showWarningMessage(
                file.truncated ? 'This change is too large to show side by side. The panel shows what it can.' : 'The file has changed since COMU proposed this edit, so it cannot be shown side by side.'
            );
            return;
        }
        const key = `${interactionId}/${file.path.replace(/\\/g, '/')}`;
        const left = vscode.Uri.parse(`comu-diff:proposed/${encodeURI(key)}?before`);
        const right = vscode.Uri.parse(`comu-diff:proposed/${encodeURI(key)}?after`);
        globalDiffProvider.setContent(left, before);
        globalDiffProvider.setContent(right, after);
        await vscode.commands.executeCommand('vscode.diff', left, right, `${path.basename(file.path)} (proposed by COMU)`, {
            preview: true,
            viewColumn: this.besideColumn()
        });
    }

    /**
     * Undo a turn: every file it changed goes back as it was before it. Asked of the runtime twice:
     * once to say what would happen, which is shown before anything changes, and once to do it.
     */
    public async undoTurn(taskId?: string) {
        const workspaceCtx = await getWorkspaceContext();
        if (!workspaceCtx) {
            void vscode.window.showErrorMessage('Open a workspace to undo a turn.');
            return;
        }
        const workspace = { rootPath: workspaceCtx.rootPath };
        if (this.conversation) {
            try {
                await this.deps.runtimeClient.resumeConversation(workspace, this.conversation);
            } catch (e: any) {
                void vscode.window.showWarningMessage(`Nothing was undone: ${e?.message || e}`);
                return;
            }
        }

        let preview;
        try {
            preview = await this.deps.runtimeClient.undoTurn(workspace, { taskId, dryRun: true });
        } catch (e: any) {
            void vscode.window.showErrorMessage(`COMU could not reach its runtime to undo: ${e?.message || e}`);
            return;
        }
        if (!preview.ok) {
            void vscode.window.showWarningMessage(preview.message || 'This turn cannot be undone.');
            return;
        }

        const dirty = preview.files
            .map(f => f.path)
            .filter(rel => vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.fsPath === vscode.Uri.joinPath(vscode.Uri.file(workspaceCtx.rootPath), rel).fsPath));
        if (dirty.length > 0) {
            void vscode.window.showWarningMessage(`Save or revert ${dirty.join(', ')} before undoing: it has unsaved edits that undo would overwrite.`);
            return;
        }

        const verbs: Record<string, string> = { restore: 'Restore', delete: 'Delete', none: 'Already gone:' };
        const detail = preview.files.map(f => `${verbs[f.action] ?? f.action} ${f.path}`).join('\n');
        const choice = await vscode.window.showWarningMessage(
            `Undo "${(preview.userMessage || 'the last turn').slice(0, 80)}"?`,
            { modal: true, detail: `${detail}\n\nEvery file goes back exactly as it was before that turn.` },
            'Undo'
        );
        if (choice !== 'Undo') return;

        const result = await this.deps.runtimeClient.undoTurn(workspace, { taskId: preview.taskId });
        if (!result.ok || !result.taskId) {
            void vscode.window.showErrorMessage(result.message || 'The undo did not complete.');
            return;
        }
        this.replica.publish({
            type: 'turn.undone',
            eventId: `evt-undo-${result.taskId}`,
            taskId: result.taskId,
            turnId: `turn-${result.taskId}`,
            timestamp: new Date().toISOString(),
            files: result.files as Array<{ path: string; action: 'restored' | 'deleted' | 'absent' }>
        } as AgentEvent);
        const count = result.files.filter(f => f.action !== 'absent').length;
        void vscode.window.showInformationMessage(
            `Undid "${(result.userMessage || '').slice(0, 60)}": ${count} file${count === 1 ? '' : 's'} back as before.${result.recorded === false ? ' The session could not record it.' : ''}`
        );
    }

    /** The workspace's custom slash commands, for the prompt box's suggestions. Quiet on failure. */
    private async sendCommandsToWebview() {
        const workspaceCtx = await getWorkspaceContext();
        if (!workspaceCtx) return;
        try {
            const commands = await this.deps.runtimeClient.listCommands({ rootPath: workspaceCtx.rootPath });
            this.post({ type: 'commands_update', commands });
        } catch {
            // the runtime is not up yet: the next "/" asks again
        }
    }

    /** The folder's conversations, for the panel's history view; this surface's own marked current. */
    private async sendConversationsToWebview() {
        const workspaceCtx = await getWorkspaceContext();
        if (!workspaceCtx) {
            this.post({ type: 'conversations_update', conversations: [] });
            return;
        }
        try {
            const conversations = await this.deps.runtimeClient.listConversations({ rootPath: workspaceCtx.rootPath });
            this.post({
                type: 'conversations_update',
                conversations: conversations.map(c => ({
                    sessionId: c.sessionId,
                    title: c.title,
                    updatedAt: c.updatedAt,
                    turns: c.turns,
                    current: this.conversation ? c.sessionId === this.conversation : !this.fresh && c.current
                }))
            });
        } catch (e: any) {
            this.post({ type: 'conversations_update', conversations: [] });
            this.sendErrorToWebview(`The conversations could not be listed: ${e?.message || e}`);
        }
    }

    /** A new conversation in the folder: the surface empties; the one before is kept. */
    public async newConversation() {
        const workspaceCtx = await getWorkspaceContext();
        if (!workspaceCtx) {
            void vscode.window.showErrorMessage('Open a workspace to start a conversation.');
            return;
        }
        if (this.isBusy()) {
            void vscode.window.showWarningMessage('A task is running. Stop it or let it finish, then start a new conversation.');
            return;
        }
        try {
            this.conversation = await this.deps.runtimeClient.newConversation({ rootPath: workspaceCtx.rootPath });
        } catch (e: any) {
            void vscode.window.showErrorMessage(`A new conversation could not be started: ${e?.message || e}`);
            return;
        }
        this.replica.showConversation([]);
    }

    /** An earlier conversation, chosen from a list, shown and continued. */
    public async resumeConversation() {
        const workspaceCtx = await getWorkspaceContext();
        if (!workspaceCtx) {
            void vscode.window.showErrorMessage('Open a workspace to resume a conversation.');
            return;
        }
        let conversations;
        try {
            conversations = await this.deps.runtimeClient.listConversations({ rootPath: workspaceCtx.rootPath });
        } catch (e: any) {
            void vscode.window.showErrorMessage(`The conversations could not be listed: ${e?.message || e}`);
            return;
        }
        const earlier = conversations.filter(c => c.sessionId !== this.conversation && c.turns > 0);
        if (earlier.length === 0) {
            void vscode.window.showInformationMessage('There is no earlier conversation in this folder.');
            return;
        }
        const picked = await vscode.window.showQuickPick(
            earlier.map(c => ({
                label: c.title,
                description: `${c.turns} message${c.turns === 1 ? '' : 's'} · ${new Date(c.updatedAt).toLocaleString()}`,
                sessionId: c.sessionId
            })),
            { placeHolder: 'Resume which conversation? The next message continues it.' }
        );
        if (picked) await this.openConversation(picked.sessionId);
    }

    /** Shows one conversation here and continues it with the next message. */
    public async openConversation(sessionId: string) {
        const workspaceCtx = await getWorkspaceContext();
        if (!workspaceCtx) return;
        if (sessionId === this.conversation) return;
        if (this.isBusy()) {
            void vscode.window.showWarningMessage('A task is running. Stop it or let it finish, then resume a conversation.');
            return;
        }
        try {
            await this.deps.runtimeClient.resumeConversation({ rootPath: workspaceCtx.rootPath }, sessionId);
            const session = readConversation(workspaceCtx.rootPath, sessionId, { readOnly: true });
            this.conversation = sessionId;
            this.replica.showConversation(session.turns.filter(turn => !turn.textDropped).map(restoredTurn));
        } catch (e: any) {
            void vscode.window.showErrorMessage(`That conversation could not be resumed: ${e?.message || e}`);
        }
    }

    public sendErrorToWebview(message: string) {
        this.post({ type: 'error', message });
    }
}

function fileEditor(editor: vscode.TextEditor | undefined): vscode.TextEditor | undefined {
    return editor && editor.document.uri.scheme === 'file' ? editor : undefined;
}

/** The task's budget from settings: comu.agent.maxSteps and comu.agent.maxMinutes. */
function taskLimits() {
    const config = vscode.workspace.getConfiguration('comu');
    return interactiveTaskLimits(config.get<number>('agent.maxSteps', 100), config.get<number>('agent.maxMinutes', 30));
}

/** The repository map's budget from settings: a whole number from 0 (off) to 16384. */
function repoMapTokens(): number {
    const value = vscode.workspace.getConfiguration('comu').get<number>('repoMap.maxTokens', 2048);
    return Number.isInteger(value) && value >= 0 ? Math.min(value, 16384) : 2048;
}

/** How commands are confined, from settings. An unknown mode is the default, auto. */
function sandboxSettings(): { mode: 'auto' | 'required' | 'off'; network: boolean } {
    const config = vscode.workspace.getConfiguration('comu');
    const mode = config.get<string>('sandbox.mode', 'auto');
    return {
        mode: mode === 'required' || mode === 'off' ? mode : 'auto',
        network: config.get<boolean>('sandbox.network', false) === true
    };
}
