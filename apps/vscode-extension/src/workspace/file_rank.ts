/**
 * Ranking workspace paths against what was typed after "@": the file's own name first, then a
 * path that contains the text, then one with its letters in order. No editor API, so it is tested
 * on its own.
 */

const MAX_MATCHES = 10;

/** How well `file` matches `query`: lower is better; undefined is no match. */
export function rankMatch(file: string, query: string): number | undefined {
    const q = query.toLowerCase().replace(/\\/g, '/');
    const f = file.toLowerCase();
    const base = f.slice(f.lastIndexOf('/') + 1);
    if (!q) return f.split('/').length;
    if (base === q) return 0;
    if (base.startsWith(q)) return 1;
    if (base.includes(q)) return 2;
    if (f.includes(q)) return 3;
    // The letters in order, as a fuzzy finder takes them: "authlg" finds "auth/login.ts".
    let at = 0;
    for (const ch of q) {
        at = f.indexOf(ch, at);
        if (at < 0) return undefined;
        at += 1;
    }
    return 4;
}

export function bestMatches(files: string[], query: string, limit = MAX_MATCHES): string[] {
    const ranked: Array<{ file: string; rank: number }> = [];
    for (const file of files) {
        const rank = rankMatch(file, query);
        if (rank !== undefined) ranked.push({ file, rank });
    }
    ranked.sort((a, b) => a.rank - b.rank || a.file.length - b.file.length || a.file.localeCompare(b.file));
    return ranked.slice(0, limit).map(r => r.file);
}
