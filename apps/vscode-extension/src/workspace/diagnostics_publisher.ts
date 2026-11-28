import * as vscode from 'vscode';
import * as path from 'path';
import type { WorkspaceDiagnosticsReport } from '@comu/protocol';
import { ReportBatcher, contentHash, relativeTo, toReported } from './diagnostics_report';

/**
 * Tells the runtime what the editor's language services report, so a task hears after each write
 * what it broke (see the runtime's diagnostics_hub.ts).
 *
 * - On connecting, it says it is there for each workspace folder. Only then will a task wait for
 *   diagnostics; without an editor nothing waits.
 * - Every change to the editor's diagnostics for a workspace file is pushed, batched, with the hash
 *   of the text it was computed on when the file is open and saved, so the runtime can refuse a
 *   report about anything but what it just wrote.
 * - When a task changes a file, the file is opened (not shown) so its language service analyses
 *   it. A file no language service covers would never be reported on, and the task would wait out
 *   its timeout for nothing, so after a short while what is known is reported anyway.
 */

interface PushClient {
    pushDiagnostics(report: WorkspaceDiagnosticsReport): Promise<void>;
}

/** How long a changed file has to be analysed before what is known is reported regardless. */
const FALLBACK_REPORT_MS = 1500;

export class DiagnosticsPublisher implements vscode.Disposable {
    private readonly batcher: ReportBatcher;
    private readonly subscription: vscode.Disposable;
    private readonly fallbacks = new Map<string, ReturnType<typeof setTimeout>>();

    constructor(
        private readonly client: PushClient,
        private readonly enabled: () => boolean
    ) {
        this.batcher = new ReportBatcher(keys => void this.flush(keys));
        this.subscription = vscode.languages.onDidChangeDiagnostics(event => this.queue(event.uris));
    }

    /** Says the editor is reporting, for every workspace folder. Call whenever a runtime is (re)connected. */
    public async hello(): Promise<void> {
        if (!this.enabled()) return;
        for (const folder of vscode.workspace.workspaceFolders ?? []) {
            await this.client.pushDiagnostics({ workspace: { rootPath: folder.uri.fsPath }, files: [] }).catch(() => undefined);
        }
    }

    /** A task changed this file: have its language service look at it now. */
    public async analyse(filePath: string, taskRoot: string | undefined): Promise<void> {
        if (!this.enabled() || !filePath) return;
        const root = taskRoot ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (!root) return;
        const uri = vscode.Uri.file(path.isAbsolute(filePath) ? filePath : path.join(root, filePath));
        try {
            await vscode.workspace.openTextDocument(uri);
        } catch {
            return; // deleted again, or not a text file: there is nothing to analyse
        }
        const key = uri.toString();
        const pending = this.fallbacks.get(key);
        if (pending) clearTimeout(pending);
        this.fallbacks.set(
            key,
            setTimeout(() => {
                this.fallbacks.delete(key);
                this.batcher.add([key]);
            }, FALLBACK_REPORT_MS)
        );
    }

    private queue(uris: readonly vscode.Uri[]) {
        if (!this.enabled()) return;
        const keys: string[] = [];
        for (const uri of uris) {
            if (uri.scheme !== 'file' || !vscode.workspace.getWorkspaceFolder(uri)) continue;
            const key = uri.toString();
            // The language service answered: no fallback needed for this file.
            const pending = this.fallbacks.get(key);
            if (pending) {
                clearTimeout(pending);
                this.fallbacks.delete(key);
            }
            keys.push(key);
        }
        this.batcher.add(keys);
    }

    private async flush(keys: string[]) {
        const byRoot = new Map<string, WorkspaceDiagnosticsReport['files']>();
        for (const key of keys) {
            const uri = vscode.Uri.parse(key);
            const folder = vscode.workspace.getWorkspaceFolder(uri);
            if (!folder) continue;
            const relative = relativeTo(folder.uri.fsPath, uri.fsPath);
            if (!relative) continue;
            const document = vscode.workspace.textDocuments.find(d => d.uri.toString() === key);
            const files = byRoot.get(folder.uri.fsPath) ?? [];
            files.push({
                path: relative,
                // Only a saved document's text is the file on disk, which is what the runtime wrote.
                ...(document && !document.isDirty ? { contentHash: contentHash(document.getText()) } : {}),
                diagnostics: toReported(vscode.languages.getDiagnostics(uri))
            });
            byRoot.set(folder.uri.fsPath, files);
        }
        for (const [rootPath, files] of byRoot) {
            await this.client.pushDiagnostics({ workspace: { rootPath }, files }).catch(() => undefined);
        }
    }

    public dispose() {
        this.subscription.dispose();
        this.batcher.dispose();
        for (const timer of this.fallbacks.values()) clearTimeout(timer);
        this.fallbacks.clear();
    }
}
