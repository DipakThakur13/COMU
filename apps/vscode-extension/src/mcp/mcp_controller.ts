import * as vscode from 'vscode';
import type { McpServerConfig, McpServerStatus } from '@comu/protocol';
import {
    DeclaredServer,
    TrustDecision,
    describeDeclared,
    parseConfigFile,
    parseServersMap,
    partition,
    trustKey
} from './mcp_config';

export interface McpRunOptions {
    /** How stdio servers are confined: comu.sandbox.mode. */
    sandbox: { mode: 'auto' | 'required' | 'off' };
    /** The workspace folders, which servers may write. */
    workspaceRoots: string[];
}

interface McpClient {
    configureMcp(servers: McpServerConfig[], options?: McpRunOptions): Promise<McpServerStatus[]>;
    getMcpServers(): Promise<McpServerStatus[]>;
}

const DECISIONS_KEY = 'comu.mcp.decisions';
const WORKSPACE_FILES = ['.mcp.json', '.vscode/mcp.json'];

/**
 * Keeps the runtime connected to the MCP servers the person trusts (see mcp_config.ts for the rule).
 *
 * Re-reads every source and re-sends the whole set whenever anything changes: the user setting, a
 * workspace's config files, a decision, or a runtime that has just (re)started. A workspace server
 * nobody has decided about is never started; the person is asked, once, with exactly what it runs.
 */
export class McpController implements vscode.Disposable {
    private readonly disposables: vscode.Disposable[] = [];
    private prompting = false;
    private lastProblems = '';
    private lastFailures = '';

    constructor(
        private readonly context: vscode.ExtensionContext,
        private readonly client: McpClient,
        private readonly log: (line: string) => void = () => {}
    ) {
        this.disposables.push(
            vscode.workspace.onDidChangeConfiguration(e => {
                if (e.affectsConfiguration('comu.mcp') || e.affectsConfiguration('comu.sandbox')) void this.sync();
            }),
            vscode.workspace.onDidGrantWorkspaceTrust(() => void this.sync()),
            vscode.workspace.onDidChangeWorkspaceFolders(() => void this.sync())
        );
        for (const file of WORKSPACE_FILES) {
            const watcher = vscode.workspace.createFileSystemWatcher(`**/${file}`);
            watcher.onDidCreate(() => void this.sync());
            watcher.onDidChange(() => void this.sync());
            watcher.onDidDelete(() => void this.sync());
            this.disposables.push(watcher);
        }
    }

    /** Reads every source, decides, and tells the runtime which servers to run. */
    public async sync(): Promise<McpServerStatus[] | undefined> {
        const { servers, roots, problems } = await this.readSources();
        if (problems.join('\n') !== this.lastProblems) {
            this.lastProblems = problems.join('\n');
            for (const problem of problems) this.log(`[MCP] ${problem}`);
        }

        const decided = partition(servers, this.decisions(), roots, vscode.workspace.isTrusted);
        if (decided.pending.length > 0 && !this.prompting) void this.askAbout(decided.pending, roots);

        let status: McpServerStatus[];
        try {
            status = await this.client.configureMcp(decided.run, this.runOptions());
        } catch (e: any) {
            this.log(`[MCP] The runtime could not be configured: ${e?.message || e}`);
            return undefined;
        }
        const failures = status.filter(s => s.status === 'failed');
        const signature = failures.map(f => `${f.name}:${f.error}`).join('\n');
        if (failures.length > 0 && signature !== this.lastFailures) {
            for (const f of failures) this.log(`[MCP] ${f.name} could not start: ${f.error ?? 'no reason given'}`);
            void vscode.window.showWarningMessage(
                `COMU could not start the MCP server${failures.length === 1 ? '' : 's'} ${failures.map(f => `"${f.name}"`).join(', ')}. Run "COMU: Show MCP Servers" for why.`
            );
        }
        this.lastFailures = signature;
        return status;
    }

    /** "COMU: Show MCP Servers": each server, its state and its tools. */
    public async showServers(): Promise<void> {
        const { servers, roots } = await this.readSources();
        const decided = partition(servers, this.decisions(), roots, vscode.workspace.isTrusted);
        let status: McpServerStatus[] = [];
        try {
            status = await this.client.getMcpServers();
        } catch {
            // the runtime is not reachable: show what is declared
        }
        const items: vscode.QuickPickItem[] = [
            ...status.map(s => ({
                label: `${s.status === 'connected' ? '$(pass)' : s.status === 'failed' ? '$(error)' : '$(sync)'} ${s.name}`,
                description: `${s.status === 'connected' ? `${s.tools.length} tool${s.tools.length === 1 ? '' : 's'}` : s.status}${s.sandbox ? ' · sandboxed' : s.unconfined ? ' · not sandboxed' : ''}`,
                detail: s.status === 'failed' ? s.error : [s.unconfined ? `Not sandboxed: ${s.unconfined}` : '', s.tools.map(t => t.name).join(', ')].filter(Boolean).join(' · ') || undefined
            })),
            ...decided.pending.map(s => ({ label: `$(question) ${s.name}`, description: `waiting for your approval (${s.source})`, detail: describeDeclared(s) })),
            ...decided.blocked.map(b => ({ label: `$(circle-slash) ${b.server.name}`, description: `not started: ${b.reason}`, detail: describeDeclared(b.server) }))
        ];
        if (items.length === 0) {
            void vscode.window.showInformationMessage(
                'No MCP servers are configured. Add them to comu.mcp.servers in your user settings, or to .mcp.json or .vscode/mcp.json in the workspace.'
            );
            return;
        }
        await vscode.window.showQuickPick(items, { title: 'COMU: MCP servers', placeHolder: 'Servers COMU connects to, and why any are not running' });
    }

    /** "COMU: Forget MCP Server Approvals": every workspace server is asked about again. */
    public async forgetDecisions(): Promise<void> {
        await this.context.globalState.update(DECISIONS_KEY, {});
        await this.sync();
    }

    private decisions(): Record<string, TrustDecision> {
        return this.context.globalState.get<Record<string, TrustDecision>>(DECISIONS_KEY, {});
    }

    private async askAbout(pending: DeclaredServer[], roots: Map<DeclaredServer, string>): Promise<void> {
        this.prompting = true;
        try {
            const names = pending.map(s => `"${s.name}"`).join(', ');
            const review = await vscode.window.showInformationMessage(
                `This workspace defines MCP server${pending.length === 1 ? '' : 's'} ${names}. COMU will not start ${pending.length === 1 ? 'it' : 'them'} until you allow it.`,
                'Review'
            );
            if (review !== 'Review') return;
            const decisions = { ...this.decisions() };
            for (const server of pending) {
                const choice = await vscode.window.showWarningMessage(
                    `Allow COMU to start the MCP server "${server.name}"?`,
                    {
                        modal: true,
                        detail: `Declared in ${server.source}. It ${server.config.type === 'stdio' ? 'runs' : 'connects to'}:\n\n${describeDeclared(server)}\n\nIt runs with your permissions, and its tools can be used by COMU's tasks. Only allow servers you trust. You will be asked again if its definition changes.`
                    },
                    'Allow',
                    "Don't Allow"
                );
                if (choice === undefined) break;
                decisions[trustKey(roots.get(server) ?? '', server)] = choice === 'Allow' ? 'allow' : 'deny';
            }
            await this.context.globalState.update(DECISIONS_KEY, decisions);
        } finally {
            this.prompting = false;
        }
        await this.sync();
    }

    private runOptions(): McpRunOptions {
        const mode = vscode.workspace.getConfiguration('comu').get<string>('sandbox.mode', 'auto');
        return {
            sandbox: { mode: mode === 'required' || mode === 'off' ? mode : 'auto' },
            workspaceRoots: (vscode.workspace.workspaceFolders ?? []).map(f => f.uri.fsPath)
        };
    }

    private async readSources(): Promise<{ servers: DeclaredServer[]; roots: Map<DeclaredServer, string>; problems: string[] }> {
        const env = process.env;
        const servers: DeclaredServer[] = [];
        const roots = new Map<DeclaredServer, string>();
        const problems: string[] = [];
        const folders = vscode.workspace.workspaceFolders ?? [];
        const firstRoot = folders[0]?.uri.fsPath ?? '';
        const add = (result: { servers: DeclaredServer[]; problems: string[] }, root: string) => {
            for (const server of result.servers) {
                servers.push(server);
                roots.set(server, root);
            }
            problems.push(...result.problems);
        };

        const setting = vscode.workspace.getConfiguration('comu').inspect<Record<string, unknown>>('mcp.servers');
        // Only the user's own settings count as theirs. A workspace's settings came with the repository.
        add(parseServersMap(setting?.globalValue, 'user', 'User settings', firstRoot, env), firstRoot);
        add(parseServersMap(setting?.workspaceValue, 'workspace', 'workspace settings', firstRoot, env), firstRoot);

        for (const folder of folders) {
            const root = folder.uri.fsPath;
            for (const file of WORKSPACE_FILES) {
                const uri = vscode.Uri.joinPath(folder.uri, file);
                let text: string;
                try {
                    text = new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
                } catch {
                    continue; // no such file
                }
                add(parseConfigFile(text, folders.length > 1 ? `${folder.name}/${file}` : file, root, env), root);
            }
        }
        return { servers, roots, problems };
    }

    public dispose() {
        for (const d of this.disposables) d.dispose();
    }
}
