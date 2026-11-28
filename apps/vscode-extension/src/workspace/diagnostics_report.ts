import { createHash } from 'crypto';
import * as path from 'path';
import type { ReportedDiagnostic } from '@comu/protocol';

/**
 * Turning what VS Code's language services report into what COMU passes to the runtime.
 *
 * Pure: the VS Code shapes are described structurally here, so this is testable without an editor.
 * The adapter that subscribes to the editor is diagnostics_publisher.ts.
 */

/** The parts of vscode.Diagnostic this reads. */
export interface EditorDiagnostic {
    /** vscode.DiagnosticSeverity: Error 0, Warning 1, Information 2, Hint 3. */
    severity: number;
    message: string;
    range: { start: { line: number; character: number } };
    source?: string;
    code?: string | number | { value: string | number };
}

/** Problems kept per file. More than this is a file to look at, not a list to read. */
export const MAX_DIAGNOSTICS_PER_FILE = 100;

/** Errors and warnings only, 1-based positions, the code as a string. */
export function toReported(diagnostics: readonly EditorDiagnostic[]): ReportedDiagnostic[] {
    const out: ReportedDiagnostic[] = [];
    for (const d of diagnostics) {
        if (d.severity !== 0 && d.severity !== 1) continue;
        const code = typeof d.code === 'object' && d.code !== null ? d.code.value : d.code;
        out.push({
            severity: d.severity === 0 ? 'error' : 'warning',
            message: d.message,
            line: d.range.start.line + 1,
            column: d.range.start.character + 1,
            ...(d.source ? { source: d.source } : {}),
            ...(code !== undefined && code !== '' ? { code: String(code) } : {})
        });
        if (out.length >= MAX_DIAGNOSTICS_PER_FILE) break;
    }
    return out;
}

/** sha256 of a document's text, the same hash the runtime takes of what it wrote. */
export function contentHash(text: string): string {
    return createHash('sha256').update(text).digest('hex');
}

/** Workspace-relative with forward slashes, or undefined for a file outside the root. */
export function relativeTo(root: string, fsPath: string): string | undefined {
    const rel = path.relative(root, fsPath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return undefined;
    return rel.split(path.sep).join('/');
}

/**
 * Collects the files whose diagnostics changed and hands them over in one batch after a short
 * delay. A language service publishes in bursts (every open file, then again for the semantic
 * pass), and one request per burst beats one per file.
 */
export class ReportBatcher {
    private readonly pending = new Set<string>();
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(
        private readonly flush: (keys: string[]) => void,
        private readonly delayMs = 120,
        private readonly schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = setTimeout,
        private readonly cancel: (t: ReturnType<typeof setTimeout>) => void = clearTimeout
    ) {}

    add(keys: Iterable<string>) {
        for (const key of keys) this.pending.add(key);
        if (this.pending.size === 0 || this.timer) return;
        this.timer = this.schedule(() => {
            this.timer = undefined;
            const batch = [...this.pending];
            this.pending.clear();
            if (batch.length > 0) this.flush(batch);
        }, this.delayMs);
    }

    dispose() {
        if (this.timer) this.cancel(this.timer);
        this.timer = undefined;
        this.pending.clear();
    }
}
