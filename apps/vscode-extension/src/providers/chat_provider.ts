import * as vscode from 'vscode';
import { RuntimeClient } from '../runtime/runtime_client';
import { ProviderManager } from './provider_manager';
import type { DiagnosticsPublisher } from '../workspace/diagnostics_publisher';
import { buildReactWebviewHtml } from '../webview/react_host';
import { ChatController } from './chat_controller';

interface Surface {
    controller: ChatController;
    /** Brings this surface into view. */
    reveal: () => void;
    kind: 'sidebar' | 'tab';
}

/**
 * Every place COMU's conversation is open: the sidebar, and any number of editor tabs. Each has
 * its own controller and conversation; the editor's commands (new conversation, resume, undo) act
 * on the one used last, and the status bar says whether any of them is working or waiting.
 */
export class ChatHub implements vscode.Disposable {
    private readonly surfaces = new Set<Surface>();
    private active?: Surface;
    private diagnostics?: DiagnosticsPublisher;
    private connected = false;
    private readonly statusBar: vscode.StatusBarItem;
    private tabCount = 0;

    constructor(
        private readonly extensionUri: vscode.Uri,
        private readonly runtimeClient: RuntimeClient,
        private readonly providerManager: ProviderManager
    ) {
        this.statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
        this.statusBar.command = 'comu.focus';
        this.updateStatusBar();
        this.statusBar.show();
    }

    public setDiagnosticsPublisher(publisher: DiagnosticsPublisher) {
        this.diagnostics = publisher;
    }

    /** A controller for a webview that is about to show the panel. */
    public attach(webview: vscode.Webview, kind: Surface['kind'], reveal: () => void, options: { fresh?: boolean } = {}): Surface {
        const surface: Surface = {
            kind,
            reveal,
            controller: new ChatController(
                webview,
                {
                    runtimeClient: this.runtimeClient,
                    providerManager: this.providerManager,
                    diagnostics: this.diagnostics,
                    onActive: () => (this.active = surface),
                    onBusyChange: () => this.updateStatusBar(),
                    onProvidersChanged: () => void this.sendProviders(true)
                },
                { fresh: options.fresh, inEditor: kind === 'tab' }
            )
        };
        surface.controller.setConnectionState(this.connected);
        this.surfaces.add(surface);
        this.active = surface;
        return surface;
    }

    public detach(surface: Surface) {
        surface.controller.dispose();
        this.surfaces.delete(surface);
        if (this.active === surface) this.active = [...this.surfaces].pop();
        this.updateStatusBar();
    }

    public markActive(surface: Surface) {
        this.active = surface;
    }

    private current(): ChatController | undefined {
        return this.active?.controller;
    }

    public setConnectionState(connected: boolean) {
        this.connected = connected;
        for (const s of this.surfaces) s.controller.setConnectionState(connected);
        this.updateStatusBar();
    }

    public async sendProviders(forceRefresh = false) {
        await Promise.all([...this.surfaces].map(s => s.controller.sendProvidersToWebview(forceRefresh).catch(() => undefined)));
    }

    public sendSettings() {
        for (const s of this.surfaces) s.controller.sendSettingsToWebview();
    }

    /** Every setting's state, to every open settings view, after any change to COMU's configuration. */
    public sendConfig() {
        for (const s of this.surfaces) s.controller.sendConfigToWebview();
    }

    public async newConversation() {
        await this.current()?.newConversation();
    }

    public async resumeConversation() {
        await this.current()?.resumeConversation();
    }

    public async undoTurn() {
        await this.current()?.undoTurn();
    }

    public openSettings(targetProviderId?: string) {
        this.current()?.openSettings(targetProviderId);
    }

    /** Stops whatever the surface used last is running. */
    public async stop() {
        await this.current()?.handleCancelTask();
    }

    public focus() {
        const waiting = [...this.surfaces].find(s => s.controller.isWaiting());
        (waiting ?? this.active)?.reveal();
        if (!waiting && !this.active) void vscode.commands.executeCommand('workbench.view.extension.comu-sidebar');
    }

    /** A COMU conversation of its own, in an editor tab beside the code. */
    public openInNewTab() {
        this.tabCount += 1;
        const panel = vscode.window.createWebviewPanel(
            'comu.chatTab',
            this.tabCount === 1 ? 'COMU' : `COMU ${this.tabCount}`,
            { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
            {
                enableScripts: true,
                retainContextWhenHidden: true,
                localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview')]
            }
        );
        panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'resources', 'comu-activity.svg');
        panel.webview.html = buildReactWebviewHtml(panel.webview, this.extensionUri);
        const surface = this.attach(panel.webview, 'tab', () => panel.reveal(), { fresh: true });
        panel.onDidChangeViewState(event => {
            if (event.webviewPanel.active) this.markActive(surface);
        });
        panel.onDidDispose(() => this.detach(surface));
        void surface.controller.sendProvidersToWebview().catch(() => undefined);
    }

    private updateStatusBar() {
        const all = [...this.surfaces].map(s => s.controller);
        const waiting = all.some(c => c.isWaiting());
        const busy = all.some(c => c.isBusy());
        if (!this.connected && this.surfaces.size > 0) {
            this.statusBar.text = '$(debug-disconnect) COMU';
            this.statusBar.tooltip = 'COMU: starting its runtime, or it is not reachable';
        } else if (waiting) {
            this.statusBar.text = '$(bell-dot) COMU';
            this.statusBar.tooltip = 'COMU is waiting for you: click to see what it asks';
        } else if (busy) {
            this.statusBar.text = '$(loading~spin) COMU';
            this.statusBar.tooltip = 'COMU is working: click to watch';
        } else {
            this.statusBar.text = 'COMU';
            this.statusBar.tooltip = 'Open the COMU conversation';
        }
    }

    public dispose() {
        for (const s of this.surfaces) s.controller.dispose();
        this.surfaces.clear();
        this.statusBar.dispose();
    }
}

/** The conversation in the sidebar. */
export class ChatViewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'comu.chatView';

    constructor(
        private readonly extensionUri: vscode.Uri,
        private readonly hub: ChatHub
    ) {}

    public resolveWebviewView(webviewView: vscode.WebviewView, _context: vscode.WebviewViewResolveContext, _token: vscode.CancellationToken) {
        const t0 = Date.now();
        webviewView.webview.options = {
            enableScripts: true,
            // Only the built bundle. The panel loads nothing from source and nothing remote.
            localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview')]
        };
        try {
            webviewView.webview.html = buildReactWebviewHtml(webviewView.webview, this.extensionUri);
            console.log(`[COMU WEBVIEW] HTML returned in ${Date.now() - t0}ms`);
        } catch (err: any) {
            console.error('[COMU ChatViewProvider] Error initializing webview HTML:', err);
            webviewView.webview.html = errorHtml(err);
            return;
        }
        const surface = this.hub.attach(webviewView.webview, 'sidebar', () => webviewView.show(false));
        webviewView.onDidChangeVisibility(() => {
            if (webviewView.visible) this.hub.markActive(surface);
        });
        webviewView.onDidDispose(() => this.hub.detach(surface));
        surface.controller.sendSettingsToWebview();
        void surface.controller.sendProvidersToWebview().catch(() => undefined);
    }
}

function errorHtml(err: any): string {
    const text = String(err?.stack || err?.message || err).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
    return `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"></head>
<body style="padding:16px; font-family:sans-serif; color:var(--vscode-editor-foreground, #ccc); background:var(--vscode-editor-background, #1e1e1e);">
    <h3 style="color:var(--vscode-errorForeground, #f48771);">COMU could not start its panel</h3>
    <pre style="background:rgba(0,0,0,0.3); padding:8px; border-radius:4px; overflow:auto;">${text}</pre>
</body>
</html>`;
}
