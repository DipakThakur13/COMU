import * as vscode from 'vscode';
import { bestMatches } from './file_rank';

/**
 * Workspace files for the prompt box's @ mentions.
 *
 * The file list is read once and kept for a short while, since every keystroke after "@" asks
 * again; matching is done here, on paths relative to the workspace, so the webview never sees
 * more than the few names it shows.
 */

const EXCLUDE = '**/{node_modules,.git,dist,out,build,.next,coverage,.venv,venv,__pycache__,target}/**';
const MAX_FILES = 20_000;
const CACHE_MS = 15_000;

let cache: { at: number; files: string[] } | undefined;

async function workspaceFiles(): Promise<string[]> {
    if (cache && Date.now() - cache.at < CACHE_MS) return cache.files;
    const uris = await vscode.workspace.findFiles('**/*', EXCLUDE, MAX_FILES);
    const files = uris.map(uri => vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/')).sort();
    cache = { at: Date.now(), files };
    return files;
}

export async function searchWorkspaceFiles(query: string): Promise<string[]> {
    if (!vscode.workspace.workspaceFolders?.length) return [];
    try {
        return bestMatches(await workspaceFiles(), query.slice(0, 200));
    } catch {
        return [];
    }
}
