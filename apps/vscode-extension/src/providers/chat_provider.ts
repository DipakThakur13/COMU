import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { WebviewMessage, ExtensionMessage } from '../protocol/messages';
import { AgentEvent, TaskAutonomy, TASK_AUTONOMY_LEVELS, interactiveTaskLimits } from '@comu/protocol';
import { RuntimeClient } from '../runtime/runtime_client';
import { SSEClient } from '../runtime/sse_client';
import { TaskSessionStore } from '../sessions/task_session_store';
import { getWorkspaceContext, unambiguousWorkspaceRoot } from '../workspace/workspace_context';
import { listConversations, loadSession, readConversation } from '@comu/session-store';
import { restoredTurn } from '@comu/ui-state';
import { getEditorContext } from '../workspace/editor_context';
import { openDiff } from '../diff/diff_viewer';
import { ProviderManager } from './provider_manager';
import { ReplicaPublisher } from '../sessions/replica_publisher';
import type { DiagnosticsPublisher } from '../workspace/diagnostics_publisher';
import { buildReactWebviewHtml } from '../webview/react_host';

export class ChatViewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'comu.chatView';
    private _view?: vscode.WebviewView;
    /** Authoritative session state for the React interface. Idle while the flag is off. */
    private readonly replica = new ReplicaPublisher();
    private threadRestored = false;
    /** The conversation the panel shows: each prompt continues it. */
    private conversation?: string;
    private diagnostics?: DiagnosticsPublisher;
    /** The workspace folder the current task runs in, for resolving the paths its events name. */
    private taskRoot?: string;

    constructor(
        private readonly _extensionUri: vscode.Uri,
        private readonly runtimeClient: RuntimeClient,
        private readonly sessionStore: TaskSessionStore,
        private readonly sseClient: SSEClient,
        private readonly providerManager: ProviderManager
    ) {}

    public resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken
    ) {
        const t0 = Date.now();
        console.log('[COMU STARTUP] T0: WebView constructor/provider created');
        this._view = webviewView;

        webviewView.onDidDispose(() => {
            console.log('[COMU WEBVIEW] Webview disposed, cleaning up references');
            this._view = undefined;
            this.replica.attach(undefined);
        });

        try {
            webviewView.webview.options = {
                enableScripts: true,
                // Only the built bundle. The panel loads nothing from source and nothing remote.
                localResourceRoots: [vscode.Uri.joinPath(this._extensionUri, 'dist', 'webview')]
            };

            webviewView.webview.html = buildReactWebviewHtml(webviewView.webview, this._extensionUri);
            this.replica.attach(webviewView.webview);
            const t1 = Date.now();
            console.log(`[COMU WEBVIEW] T1: HTML returned in ${t1 - t0}ms`);
        } catch (err: any) {
            console.error('[COMU ChatViewProvider] Error initializing webview HTML:', err);
            webviewView.webview.html = `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"></head>
<body style="padding:16px; font-family:sans-serif; color:var(--vscode-editor-foreground, #ccc); background:var(--vscode-editor-background, #1e1e1e);">
    <h3 style="color:var(--vscode-errorForeground, #f48771);">COMU AI Initialization Error</h3>
    <p>Failed to load the webview interface.</p>
    <pre style="background:rgba(0,0,0,0.3); padding:8px; border-radius:4px; overflow:auto;">${err?.stack || err?.message || err}</pre>
</body>
</html>`;
        }

        // Settings and providers go out immediately; session state reaches the panel through the
        // replica, which the panel asks for as soon as it is ready.
        this.sendSettingsToWebview();
        this.sendProvidersToWebview().catch(() => {});

        webviewView.webview.onDidReceiveMessage(async (data: WebviewMessage) => {
            switch (data.type) {
                case 'ready':
                case 'webview_ready':
                    console.log('[COMU STARTUP] T7: Extension Host ready signal received from webview');
                    this.restoreThreadFromSession();
                    this.sendSettingsToWebview();
                    this.sendProvidersToWebview().catch(() => {});
                    break;
                case 'telemetry_metric':
                    console.log(`[COMU WEBVIEW] Telemetry metric: ${data.name} = ${data.value}ms ${data.details ? '(' + data.details + ')' : ''}`);
                    break;
                case 'submit_prompt':
                    await this.handleSubmitPrompt(data.prompt, data.modelId, data.mode, data.autonomy);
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
                    await this.resumeConversation();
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
                    await vscode.workspace
                        .getConfiguration('comu')
                        .update('defaultAutonomy', data.autonomy, vscode.ConfigurationTarget.Global);
                    break;
                case 'save_provider_key':
                    if (data.key && data.key.trim()) {
                        await this.providerManager.setProviderKey(data.providerId, data.key);
                    }
                    if (data.endpoint !== undefined) {
                        await this.providerManager.setProviderEndpoint(data.providerId, data.endpoint);
                    }
                    await this.sendProvidersToWebview();
                    await this.pushConfigToRuntime();
                    void vscode.window.showInformationMessage(`Configuration for ${data.providerId} saved.`);
                    break;
                case 'remove_provider_key':
                    await this.providerManager.setProviderKey(data.providerId, '');
                    await this.sendProvidersToWebview();
                    await this.pushConfigToRuntime();
                    void vscode.window.showInformationMessage(`API key for ${data.providerId} removed.`);
                    break;
                case 'test_provider': {
                    const result = await this.providerManager.testConnection(data.providerId, data.key, data.endpoint);
                    if (this._view) {
                        const msg: ExtensionMessage = {
                            type: 'provider_test_result',
                            providerId: data.providerId,
                            result
                        };
                        void this._view.webview.postMessage(msg);
                    }
                    // Every outcome changes the badge, not only success: a failed probe left the
                    // card showing the status from before the test beside the failure it just reported.
                    await this.sendProvidersToWebview();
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
                        await this.runtimeClient.respondInteraction(data.taskId, data.interactionId, data.response);
                    } catch (e: any) {
                        void vscode.window.showErrorMessage(`Failed to respond to interaction: ${e.message}`);
                    }
                    break;
            }
        });
    }

    public openSettings(targetProviderId?: string) {
        if (this._view) {
            const msg: ExtensionMessage = { type: 'open_settings', targetProviderId };
            void this._view.webview.postMessage(msg);
        }
    }

    public async sendProvidersToWebview(forceRefresh: boolean = false) {
        if (this._view) {
            // Fast-path: immediately send cached provider catalog for zero-delay UI rendering
            const cached = this.providerManager.getCachedProvidersState();
            if (cached && cached.length > 0) {
                void this._view.webview.postMessage({ type: 'providers_update', providers: cached });
            }
            // Asynchronously resolve credentials without blocking first paint
            const providers = await this.providerManager.getProvidersState(forceRefresh);
            if (this._view) {
                const msg: ExtensionMessage = { type: 'providers_update', providers };
                void this._view.webview.postMessage(msg);
            }
        }
    }

    private async pushConfigToRuntime() {
        const config = await this.providerManager.getRawConfig();
        await this.runtimeClient.pushConfig(config);
    }

    /**
     * Single entry point for a runtime event. The session store still projects state for the diff
     * viewer and the tests; the replica is what the panel actually renders from.
     */
    public handleAgentEvent(event: any): boolean {
        const added = this.sessionStore.addEvent(event);
        if (added) {
            this.replica.publish(event);
            // A task changed a file: have the editor's language service analyse it, so the task hears
            // what it broke while it can still act on it.
            if (event?.type === 'change.created' && typeof event.path === 'string') {
                void this.diagnostics?.analyse(event.path, this.taskRoot);
            }
            // The provider retired the model: stop offering it, so the next message is not sent to it.
            const payload = event?.type === 'task.failed' ? event.payload : undefined;
            if (payload?.code === 'MODEL_UNAVAILABLE' && typeof payload.providerId === 'string' && typeof payload.modelId === 'string') {
                this.providerManager.markModelUnavailable(payload.providerId, payload.modelId);
                void this.sendProvidersToWebview(true).catch(() => {});
            }
        }
        return added;
    }

    /** Publishes the editor's diagnostics to the runtime. Set by the extension on activation. */
    public setDiagnosticsPublisher(publisher: DiagnosticsPublisher) {
        this.diagnostics = publisher;
    }

    public setConnectionState(connected: boolean) {
        this.replica.setConnection(connected ? 'online' : 'offline');
    }

    public dispose() {
        this.replica.dispose();
    }

    /** The user's default autonomy from settings, validated. */
    public getDefaultAutonomy(): TaskAutonomy {
        const configured = String(vscode.workspace.getConfiguration('comu').get<string>('defaultAutonomy') || 'ask').toLowerCase();
        return (TASK_AUTONOMY_LEVELS as readonly string[]).includes(configured) ? (configured as TaskAutonomy) : 'ask';
    }

    private sendSettingsToWebview() {
        if (this._view) {
            const msg: ExtensionMessage = {
                type: 'settings_update',
                defaultAutonomy: this.getDefaultAutonomy(),
                defaultModelId: vscode.workspace.getConfiguration('comu').get<string>('defaultModel')
            };
            void this._view.webview.postMessage(msg);
        }
    }

    /**
     * Puts the workspace's session back in the panel, once, when the panel first opens. This is what
     * makes the thread survive closing VS Code. The runtime writes the session file; this only reads
     * it. With several folders open and no editor to say which, nothing is restored rather than the
     * wrong folder's thread.
     */
    private restoreThreadFromSession() {
        if (this.threadRestored) return;
        this.threadRestored = true;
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

    private async handleSubmitPrompt(prompt: string, modelId: string, mode?: "AUTO" | "CHAT" | "ASK" | "PLAN" | "AGENT", autonomy?: TaskAutonomy) {
        if (!prompt) return;
        // The runtime refuses a task without a model rather than choosing one; say so before asking it.
        if (!modelId) {
            this.sendErrorToWebview('Choose a model in the composer before starting a task.');
            return;
        }
        const effectiveAutonomy: TaskAutonomy = autonomy && (TASK_AUTONOMY_LEVELS as readonly string[]).includes(autonomy)
            ? autonomy
            : this.getDefaultAutonomy();

        // Task-Start Guard: Verify provider configuration before proceeding
        const check = await this.providerManager.isProviderConfigured(modelId);
        if (!check.configured) {
            const errMsg = check.message || `Provider for model "${modelId}" is not configured. Please add your API key in Settings.`;
            this.sendErrorToWebview(errMsg);
            this.openSettings(check.providerId);
            void vscode.window.showWarningMessage(`${errMsg} Please configure it in Provider Settings.`, 'Open Settings').then(selection => {
                if (selection === 'Open Settings') {
                    this.openSettings(check.providerId);
                }
            });
            return;
        }

        const workspaceCtx = await getWorkspaceContext();
        if (!workspaceCtx) {
            void vscode.window.showErrorMessage("Open a workspace or select a valid workspace folder to use COMU.");
            return;
        }

        const editorCtx = getEditorContext();

        try {
            const taskInfo = await this.runtimeClient.createTask({
                taskId: `task-${Date.now()}`,
                prompt,
                modelId,
                mode: mode || 'AUTO',
                autonomy: effectiveAutonomy,
                workspace: workspaceCtx,
                editor: editorCtx,
                repoMap: { maxTokens: repoMapTokens() },
                sandbox: sandboxSettings(),
                limits: taskLimits(),
                ...(this.conversation ? { sessionId: this.conversation } : {})
            });
            this.conversation = taskInfo.sessionId ?? this.conversation;

            this.taskRoot = workspaceCtx.rootPath;
            this.sessionStore.startNewTask(taskInfo.taskId, prompt, modelId, mode);
            this.replica.beginTask({
                taskId: taskInfo.taskId,
                prompt,
                modelId,
                autonomy: effectiveAutonomy,
                mode
            });

            const url = this.runtimeClient.getEventStreamUrl(taskInfo.taskId);
            const headers = await this.runtimeClient.getHeaders();
            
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
                const editor = await vscode.window.showTextDocument(doc, { preview: true });
                if (line !== undefined && line > 0) {
                    const pos = new vscode.Position(line - 1, 0);
                    editor.selection = new vscode.Selection(pos, pos);
                    editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
                }
            }
        } catch (e: any) {
            console.error('[COMU ChatViewProvider] Failed to open file:', e);
        }
    }

    private async handleSaveCode(content: string, suggestedPath?: string) {
        const workspaceCtx = await getWorkspaceContext();
        if (!workspaceCtx?.rootPath) {
            void vscode.window.showErrorMessage('Open a workspace folder before saving code.');
            return;
        }

        const filePath = await vscode.window.showInputBox({
            title: 'Save COMU code to workspace',
            prompt: 'Relative file path',
            value: suggestedPath || 'snippet.txt',
            validateInput: (value) => {
                const trimmed = value.trim();
                if (!trimmed) return 'Enter a file path.';
                if (path.isAbsolute(trimmed)) return 'Use a path relative to the open workspace.';
                const root = path.resolve(workspaceCtx.rootPath);
                const target = path.resolve(root, trimmed);
                const relative = path.relative(root, target);
                return relative.startsWith('..') || path.isAbsolute(relative)
                    ? 'The file must stay inside the open workspace.'
                    : undefined;
            }
        });

        if (!filePath) return;

        const root = path.resolve(workspaceCtx.rootPath);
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
            await vscode.window.showTextDocument(doc, { preview: false });
            void vscode.window.showInformationMessage(`Saved COMU code to ${relative}.`);
        } catch (e: any) {
            void vscode.window.showErrorMessage(`Unable to save COMU code: ${e.message}`);
        }
    }


    private async handleCancelTask() {
        const state = this.sessionStore.getState();
        if (state.taskId && (state.status === 'running' || state.status === 'waiting_for_user')) {
            try {
                state.status = 'cancelling';
                // The panel already shows "cancelling" the moment the button is pressed, and the
                // runtime's own task.cancelled event confirms it.
                await this.runtimeClient.cancelTask(state.taskId);
            } catch (e: any) {
                void vscode.window.showErrorMessage(`Cancel failed: ${e.message}`);
            }
        }
    }

    private async handleRequestDiff(targetPath: string) {
        const state = this.sessionStore.getState();
        if (state.taskId) {
            await openDiff(this.runtimeClient, state.taskId, targetPath);
        }
    }

    /**
     * Undo a turn: every file it changed goes back as it was before it.
     *
     * Asked of the runtime twice: once to say what would happen, which is shown to the person before
     * anything changes, and once to do it. A file open with unsaved edits stops the undo here, since
     * writing underneath a dirty editor leaves the buffer and the disk disagreeing.
     */
    public async undoTurn(taskId?: string) {
        const workspaceCtx = await getWorkspaceContext();
        if (!workspaceCtx) {
            void vscode.window.showErrorMessage('Open a workspace to undo a turn.');
            return;
        }
        const workspace = { rootPath: workspaceCtx.rootPath };
        // Undo works on the folder's current conversation: make it the one the panel shows.
        if (this.conversation) {
            try {
                await this.runtimeClient.resumeConversation(workspace, this.conversation);
            } catch (e: any) {
                void vscode.window.showWarningMessage(`Nothing was undone: ${e?.message || e}`);
                return;
            }
        }

        let preview;
        try {
            preview = await this.runtimeClient.undoTurn(workspace, { taskId, dryRun: true });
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

        const result = await this.runtimeClient.undoTurn(workspace, { taskId: preview.taskId });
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
        if (!workspaceCtx || !this._view) return;
        try {
            const commands = await this.runtimeClient.listCommands({ rootPath: workspaceCtx.rootPath });
            void this._view.webview.postMessage({ type: 'commands_update', commands });
        } catch {
            // the runtime is not up yet: the next "/" asks again
        }
    }

    private taskRunning(): boolean {
        const state = this.replica.getState();
        return !!state.taskId && (state.status === 'running' || state.status === 'waiting_for_user' || state.status === 'cancelling');
    }

    /**
     * A new conversation in the folder: the panel empties and the next prompt starts with no
     * history. The conversation before it is kept, and COMU: Resume Conversation goes back to it.
     */
    public async newConversation() {
        const workspaceCtx = await getWorkspaceContext();
        if (!workspaceCtx) {
            void vscode.window.showErrorMessage('Open a workspace to start a conversation.');
            return;
        }
        if (this.taskRunning()) {
            void vscode.window.showWarningMessage('A task is running. Stop it or let it finish, then start a new conversation.');
            return;
        }
        try {
            this.conversation = await this.runtimeClient.newConversation({ rootPath: workspaceCtx.rootPath });
        } catch (e: any) {
            void vscode.window.showErrorMessage(`A new conversation could not be started: ${e?.message || e}`);
            return;
        }
        this.replica.showConversation([]);
    }

    /** An earlier conversation, chosen from the folder's list, shown and continued. */
    public async resumeConversation() {
        const workspaceCtx = await getWorkspaceContext();
        if (!workspaceCtx) {
            void vscode.window.showErrorMessage('Open a workspace to resume a conversation.');
            return;
        }
        const workspace = { rootPath: workspaceCtx.rootPath };
        let conversations;
        try {
            conversations = await this.runtimeClient.listConversations(workspace);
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
        if (!picked) return;
        if (this.taskRunning()) {
            void vscode.window.showWarningMessage('A task is running. Stop it or let it finish, then resume a conversation.');
            return;
        }
        try {
            await this.runtimeClient.resumeConversation(workspace, picked.sessionId);
            const session = readConversation(workspaceCtx.rootPath, picked.sessionId, { readOnly: true });
            this.conversation = picked.sessionId;
            this.replica.showConversation(session.turns.filter(turn => !turn.textDropped).map(restoredTurn));
        } catch (e: any) {
            void vscode.window.showErrorMessage(`That conversation could not be resumed: ${e?.message || e}`);
        }
    }

    public sendErrorToWebview(message: string) {
        if (this._view) {
            const msg: ExtensionMessage = { type: 'error', message };
            void this._view.webview.postMessage(msg);
        }
    }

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
