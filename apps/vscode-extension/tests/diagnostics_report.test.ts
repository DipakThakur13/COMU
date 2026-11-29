import { describe, it, expect, vi } from 'vitest';
import * as path from 'path';
import { createHash } from 'crypto';
import { ReportBatcher, contentHash, relativeTo, toReported, MAX_DIAGNOSTICS_PER_FILE } from '../src/workspace/diagnostics_report';

const at = (line: number, character: number) => ({ start: { line, character } });

describe('what the editor reports, as COMU passes it on', () => {
    it('keeps errors and warnings, 1-based, with the code as a string', () => {
        expect(
            toReported([
                { severity: 0, message: "Cannot find name 'foo'.", range: at(11, 4), source: 'ts', code: 2304 },
                { severity: 1, message: "'x' is unused.", range: at(0, 0), source: 'eslint', code: { value: 'no-unused-vars' } },
                { severity: 2, message: 'info', range: at(0, 0) },
                { severity: 3, message: 'hint', range: at(0, 0) }
            ])
        ).toEqual([
            { severity: 'error', message: "Cannot find name 'foo'.", line: 12, column: 5, source: 'ts', code: '2304' },
            { severity: 'warning', message: "'x' is unused.", line: 1, column: 1, source: 'eslint', code: 'no-unused-vars' }
        ]);
    });

    it('bounds what one file can carry', () => {
        const many = Array.from({ length: 300 }, (_, i) => ({ severity: 0, message: `e${i}`, range: at(i, 0) }));
        expect(toReported(many)).toHaveLength(MAX_DIAGNOSTICS_PER_FILE);
    });

    it('hashes exactly as the runtime does', () => {
        expect(contentHash('export const a = 1;\r\n')).toBe(createHash('sha256').update('export const a = 1;\r\n').digest('hex'));
    });

    it('names files relative to the workspace, and refuses ones outside it', () => {
        const root = path.resolve('/work/repo');
        expect(relativeTo(root, path.join(root, 'src', 'a.ts'))).toBe('src/a.ts');
        expect(relativeTo(root, path.resolve('/work/other/a.ts'))).toBeUndefined();
        expect(relativeTo(root, root)).toBeUndefined();
    });
});

describe('ReportBatcher', () => {
    it('sends one batch per burst, each file once', () => {
        vi.useFakeTimers();
        const flush = vi.fn();
        const batcher = new ReportBatcher(flush, 100);
        batcher.add(['a', 'b']);
        batcher.add(['b', 'c']);
        expect(flush).not.toHaveBeenCalled();
        vi.advanceTimersByTime(100);
        expect(flush).toHaveBeenCalledTimes(1);
        expect(flush.mock.calls[0][0].sort()).toEqual(['a', 'b', 'c']);
        batcher.add(['d']);
        vi.advanceTimersByTime(100);
        expect(flush).toHaveBeenLastCalledWith(['d']);
        vi.useRealTimers();
    });

    it('sends nothing after it is disposed', () => {
        vi.useFakeTimers();
        const flush = vi.fn();
        const batcher = new ReportBatcher(flush, 100);
        batcher.add(['a']);
        batcher.dispose();
        vi.advanceTimersByTime(500);
        expect(flush).not.toHaveBeenCalled();
        vi.useRealTimers();
    });
});
