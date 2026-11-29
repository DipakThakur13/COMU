/**
 * Locating the text an edit replaces.
 *
 * edit_file used to accept only a byte-exact match. That is the right first answer and the wrong
 * only answer: a model reproducing a block from memory gets a trailing space, a CRLF, or the
 * indentation of a nested scope wrong far more often than it gets the code wrong, and every such
 * miss cost a full turn ("oldText not found") with nothing to correct against.
 *
 * Matching is a cascade, strictest first, and stops at the first strategy that finds anything:
 *
 *   exact          byte-for-byte
 *   line-endings   the same, after converting the edit to the file's line endings
 *   typography     curly quotes, en/em dashes and non-breaking spaces read as their ASCII forms
 *   trailing-ws    whole lines, ignoring trailing whitespace
 *   indentation    whole lines shifted by one uniform indent (relative indentation must agree)
 *   whitespace     whole lines, with runs of whitespace inside a line collapsed
 *
 * Every relaxed strategy is held to the same rule as exact matching: one match, or the edit is
 * refused, unless the caller asked for replaceAll. A loose strategy that could pick between two
 * regions is never allowed to pick. Text that is only whitespace is never matched loosely.
 *
 * When nothing matches, the closest region is reported with the first line that differs, so the
 * model's next attempt is a correction rather than a guess.
 */

export type MatchStrategy = "exact" | "line-endings" | "typography" | "trailing-ws" | "indentation" | "whitespace";

export interface EditSpec {
  oldText: string;
  newText: string;
  /** Replace every occurrence instead of requiring exactly one. */
  replaceAll?: boolean;
}

export interface AppliedEdit {
  content: string;
  strategy: MatchStrategy;
  replacements: number;
}

export class EditMatchError extends Error {
  constructor(
    message: string,
    public readonly code: "NOT_FOUND" | "AMBIGUOUS" | "EMPTY_OLD_TEXT" | "NO_CHANGE"
  ) {
    super(message);
    this.name = "EditMatchError";
  }
}

interface Region {
  start: number;
  end: number;
  replacement: string;
  /** 1-indexed first line of the region, for messages. */
  line: number;
}

const MAX_HINT_LINE = 160;

/** Applies one edit to content, or throws EditMatchError saying why it could not. */
export function applyEdit(content: string, edit: EditSpec): AppliedEdit {
  if (edit.oldText.length === 0) {
    throw new EditMatchError(
      "Edit failed: oldText is empty. To add text, include a few existing lines around the insertion point in oldText and repeat them in newText.",
      "EMPTY_OLD_TEXT"
    );
  }
  if (edit.oldText === edit.newText) {
    throw new EditMatchError("Edit failed: oldText and newText are identical, so the edit would change nothing.", "NO_CHANGE");
  }

  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const strategies: Array<[MatchStrategy, () => Region[]]> = [
    ["exact", () => exactRegions(content, edit.oldText, edit.newText)],
    ["line-endings", () => lineEndingRegions(content, edit, eol)],
    ["typography", () => typographyRegions(content, edit, eol)],
    ["trailing-ws", () => lineRegions(content, edit, eol, sameIgnoringTrailing)],
    ["indentation", () => lineRegions(content, edit, eol, null)],
    ["whitespace", () => lineRegions(content, edit, eol, sameCollapsed)]
  ];

  const whitespaceOnly = edit.oldText.trim().length === 0;

  for (const [strategy, find] of strategies) {
    if (whitespaceOnly && strategy !== "exact" && strategy !== "line-endings") break;
    const regions = find();
    if (regions.length === 0) continue;
    if (regions.length > 1 && !edit.replaceAll) {
      const lines = regions.slice(0, 8).map(r => r.line).join(", ");
      throw new EditMatchError(
        `Edit failed: oldText matches multiple times (${regions.length} occurrences, at lines ${lines}${regions.length > 8 ? ", ..." : ""})${
          strategy === "exact" ? "" : ` when compared ${describe(strategy)}`
        }. Include more surrounding lines to make it unique, or set replaceAll to change every occurrence.`,
        "AMBIGUOUS"
      );
    }
    return { content: splice(content, regions), strategy, replacements: regions.length };
  }

  throw new EditMatchError(notFoundMessage(content, edit.oldText), "NOT_FOUND");
}

function describe(strategy: MatchStrategy): string {
  switch (strategy) {
    case "line-endings":
      return "with line endings normalised";
    case "typography":
      return "with typographic quotes and dashes read as plain ones";
    case "trailing-ws":
      return "ignoring trailing whitespace";
    case "indentation":
      return "ignoring a uniform indentation shift";
    case "whitespace":
      return "ignoring whitespace differences";
    default:
      return "exactly";
  }
}

/** Replaces non-overlapping regions, last first so earlier offsets stay valid. */
function splice(content: string, regions: Region[]): string {
  let out = content;
  for (const r of [...regions].sort((a, b) => b.start - a.start)) {
    out = out.slice(0, r.start) + r.replacement + out.slice(r.end);
  }
  return out;
}

function lineOf(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset; i++) if (content.charCodeAt(i) === 10) line++;
  return line;
}

function exactRegions(content: string, oldText: string, newText: string): Region[] {
  const regions: Region[] = [];
  let from = 0;
  for (;;) {
    const at = content.indexOf(oldText, from);
    if (at < 0) break;
    regions.push({ start: at, end: at + oldText.length, replacement: newText, line: lineOf(content, at) });
    from = at + oldText.length;
  }
  return regions;
}

/** The file uses CRLF and the edit was written with LF (or the reverse). */
function lineEndingRegions(content: string, edit: EditSpec, eol: string): Region[] {
  const toEol = (s: string) => s.replace(/\r?\n/g, eol);
  const oldText = toEol(edit.oldText);
  if (oldText === edit.oldText) return [];
  return exactRegions(content, oldText, toEol(edit.newText));
}

/**
 * One character for one character, so an offset in the folded text is the same offset in the
 * original, and only the region that matched is replaced: the rest of the file keeps its quotes.
 */
const TYPOGRAPHIC: Record<string, string> = {
  "\u2018": "'", "\u2019": "'", "\u201A": "'", "\u2032": "'",
  "\u201C": '"', "\u201D": '"', "\u201E": '"', "\u2033": '"',
  "\u2010": "-", "\u2011": "-", "\u2012": "-", "\u2013": "-", "\u2014": "-", "\u2212": "-",
  "\u00A0": " ", "\u2007": " ", "\u202F": " "
};
const TYPOGRAPHIC_RE = new RegExp(`[${Object.keys(TYPOGRAPHIC).join("")}]`, "g");
const foldTypography = (s: string) => s.replace(TYPOGRAPHIC_RE, c => TYPOGRAPHIC[c]);

function typographyRegions(content: string, edit: EditSpec, eol: string): Region[] {
  const toEol = (s: string) => s.replace(/\r?\n/g, eol);
  const folded = foldTypography(content);
  const oldText = foldTypography(toEol(edit.oldText));
  if (folded === content && oldText === toEol(edit.oldText)) return [];
  return exactRegions(folded, oldText, toEol(edit.newText));
}

// ── Whole-line strategies ────────────────────────────────────────────────────

interface Line {
  /** Line text without its terminator (a trailing \r is removed too). */
  text: string;
  start: number;
  /** Offset just past the text, before \r\n or \n. */
  end: number;
  /** Offset just past the terminator; equals end on the last line. */
  next: number;
}

function splitLines(content: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  for (;;) {
    const nl = content.indexOf("\n", start);
    if (nl < 0) {
      lines.push({ text: content.slice(start), start, end: content.length, next: content.length });
      return lines;
    }
    const end = nl > start && content.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
    lines.push({ text: content.slice(start, end), start, end, next: nl + 1 });
    start = nl + 1;
  }
}

const leading = (s: string) => s.match(/^[ \t]*/)![0];
const sameIgnoringTrailing = (a: string, b: string) => a.trimEnd() === b.trimEnd();
const collapse = (s: string) => s.trim().replace(/\s+/g, " ");
const sameCollapsed = (a: string, b: string) => collapse(a) === collapse(b);

/**
 * Matches oldText as a block of whole lines.
 *
 * With a comparator, each line pair is compared with it. With null, the block may be shifted by
 * one uniform indent: the base indent is taken from the first non-blank line of each side, and
 * every other line must have the same indentation relative to its own base. That admits "the
 * model forgot this was inside a class" and refuses "the model re-nested the block".
 *
 * The replacement is re-indented by the same shift, so newText written at the model's indentation
 * lands at the file's.
 */
function lineRegions(
  content: string,
  edit: EditSpec,
  eol: string,
  same: ((a: string, b: string) => boolean) | null
): Region[] {
  const fileLines = splitLines(content);
  const oldTrailingNewline = /\r?\n$/.test(edit.oldText);
  const oldLines = edit.oldText.split(/\r?\n/);
  if (oldTrailingNewline) oldLines.pop();
  const n = oldLines.length;
  const firstSolid = oldLines.findIndex(l => l.trim().length > 0);
  if (n === 0 || firstSolid < 0 || n > fileLines.length) return [];

  const regions: Region[] = [];
  for (let i = 0; i + n <= fileLines.length; i++) {
    const window = fileLines.slice(i, i + n);
    let shift: { from: string; to: string } | undefined;
    if (same) {
      if (!window.every((line, j) => same(line.text, oldLines[j]))) continue;
      shift = { from: leading(oldLines[firstSolid]), to: leading(window[firstSolid].text) };
    } else {
      shift = uniformShift(window.map(l => l.text), oldLines, firstSolid);
      if (!shift) continue;
    }

    const start = window[0].start;
    const last = window[n - 1];
    // A block that ended with a newline owns that newline, so deleting it removes the lines.
    const end = oldTrailingNewline ? last.next : last.end;
    regions.push({
      start,
      end,
      replacement: reindent(edit.newText, shift, eol, oldTrailingNewline && end > last.end),
      line: i + 1
    });
    i += n - 1; // non-overlapping
  }
  return regions;
}

function uniformShift(actual: string[], expected: string[], firstSolid: number): { from: string; to: string } | undefined {
  const from = leading(expected[firstSolid]);
  const to = leading(actual[firstSolid]);
  if (from === to) return undefined; // no shift: trailing-ws already had its chance
  for (let j = 0; j < expected.length; j++) {
    const e = expected[j];
    const a = actual[j];
    if (e.trim() === "" && a.trim() === "") continue;
    if (!e.startsWith(from) || !a.startsWith(to)) return undefined;
    if (e.slice(from.length).trimEnd() !== a.slice(to.length).trimEnd()) return undefined;
  }
  return { from, to };
}

function reindent(newText: string, shift: { from: string; to: string }, eol: string, ownsNewline: boolean): string {
  if (newText === "") return "";
  const lines = newText.split(/\r?\n/);
  if (/\r?\n$/.test(newText)) lines.pop();
  const moved = lines.map(line => {
    if (line.trim() === "") return "";
    if (shift.from === shift.to) return line;
    return line.startsWith(shift.from) ? shift.to + line.slice(shift.from.length) : line;
  });
  return moved.join(eol) + (ownsNewline ? eol : "");
}

// ── Not found ────────────────────────────────────────────────────────────────

function clip(s: string): string {
  const t = s.trimEnd();
  return t.length > MAX_HINT_LINE ? `${t.slice(0, MAX_HINT_LINE)}...` : t;
}

/** Names the region most like oldText and the first line where they part, when one is close. */
function notFoundMessage(content: string, oldText: string): string {
  const base = "Edit failed: oldText not found in file, exactly or with whitespace, indentation or line-ending differences ignored.";
  const fileLines = splitLines(content).map(l => l.text);
  const oldLines = oldText.split(/\r?\n/);
  if (/\r?\n$/.test(oldText)) oldLines.pop();
  const n = oldLines.length;
  if (n === 0 || fileLines.length === 0) return `${base} Read the file again before retrying.`;

  let best = { at: -1, score: 0 };
  const span = Math.min(n, fileLines.length);
  for (let i = 0; i + span <= fileLines.length; i++) {
    let score = 0;
    for (let j = 0; j < span; j++) if (oldLines[j].trim() && collapse(fileLines[i + j]) === collapse(oldLines[j])) score++;
    if (score > best.score) best = { at: i, score };
  }

  const solid = oldLines.filter(l => l.trim()).length;
  if (best.at < 0 || best.score === 0 || best.score < Math.min(2, solid)) {
    return `${base} No region of the file resembles it; read the file again before retrying.`;
  }

  let diff = "";
  for (let j = 0; j < span; j++) {
    const actual = fileLines[best.at + j];
    if (collapse(actual) !== collapse(oldLines[j])) {
      diff = ` The first difference is at line ${best.at + j + 1}: you wrote ${JSON.stringify(clip(oldLines[j]))} but the file has ${JSON.stringify(
        clip(actual)
      )}.`;
      break;
    }
  }
  return `${base} The closest region is lines ${best.at + 1}-${best.at + span} (${best.score} of ${solid} lines agree).${diff} Copy oldText from the file as it is now.`;
}
