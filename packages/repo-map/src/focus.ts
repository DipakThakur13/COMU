import path from "node:path";
import { isTestFile } from "./paths.js";

/**
 * What the task is about, as far as ranking is concerned: files and names.
 *
 * The caller names files it knows matter (the file open in the editor, files changed earlier in the
 * session) with a weight each. The request's text adds the files and the defined names it mentions:
 * "fix parseConfig in config/loader.ts" focuses loader.ts, and every use of parseConfig counts for
 * more. Nothing here reads a file; it only matches text against what was indexed.
 */

export interface FocusFile {
  /** Absolute, or relative to the root. */
  path: string;
  weight: number;
}

export interface RepoMapFocus {
  files?: FocusFile[];
  /** The request, and anything else the user wrote that names files or symbols. */
  text?: string;
}

export interface ResolvedFocus {
  /** Relative path to weight, for files that were indexed. */
  files: Map<string, number>;
  /** Defined names the request mentions: uses of them count for more. */
  identifiers: Set<string>;
  /**
   * The ones written as code (`parseConfig`, `session_store`, anything in backticks), not words
   * that happen to be names too ("write", "file"): those are shown first wherever they are defined.
   */
  distinctive: Set<string>;
}

/** The weight a file gets for being named in the request. */
export const MENTIONED_WEIGHT = 3;
/** A test file matched only by a word of the request, when the request is not about tests. */
const INCIDENTAL_WEIGHT = 1;
/** A word this short is too likely to be ordinary prose to focus a file by its stem. */
const MIN_STEM = 6;
/** A name or stem shared by more files than this says nothing about which one is meant. */
const MAX_AMBIGUOUS = 3;

export function resolveFocus(root: string, focus: RepoMapFocus | undefined, indexed: readonly string[], defined: ReadonlySet<string>): ResolvedFocus {
  const files = new Map<string, number>();
  const identifiers = new Set<string>();
  const distinctive = new Set<string>();
  const known = new Set(indexed);
  const add = (file: string, weight: number) => {
    if (known.has(file)) files.set(file, Math.max(files.get(file) ?? 0, weight));
  };

  for (const f of focus?.files ?? []) {
    const rel = relativeInside(root, f.path);
    if (rel) add(rel, f.weight);
  }

  const text = focus?.text ?? "";
  if (text) {
    const byBase = groupBy(indexed, p => p.slice(p.lastIndexOf("/") + 1));
    const byStem = groupBy(indexed, p => {
      const base = p.slice(p.lastIndexOf("/") + 1);
      const dot = base.indexOf(".");
      return (dot > 0 ? base.slice(0, dot) : base).toLowerCase();
    });

    // Paths and file names, and what is left once they are taken out: the words. A word inside a
    // path the request names is not a second mention of some other file.
    const words: string[] = [];
    for (const raw of text.split(/[\s`'"(),;<>[\]{}]+/)) {
      const token = raw.replace(/\\/g, "/").replace(/^\.\//, "").replace(/[.:!?]+$/, "");
      if (!token) continue;
      if (token.includes("/")) {
        for (const p of indexed) if (p === token || p.endsWith(`/${token}`)) add(p, MENTIONED_WEIGHT);
      } else if (/\.[A-Za-z]+$/.test(token)) {
        const same = byBase.get(token);
        if (same && same.length <= MAX_AMBIGUOUS) for (const p of same) add(p, MENTIONED_WEIGHT);
      } else {
        words.push(raw);
      }
    }
    const rest = words.join(" ");
    // A word or a phrase matching a test file focuses it weakly, unless the request is about tests.
    const aboutTests = /\b(tests?|specs?|testing)\b/i.test(text);
    const addByWords = (p: string) => add(p, isTestFile(p) && !aboutTests ? INCIDENTAL_WEIGHT : MENTIONED_WEIGHT);

    // "the system prompt" names system_prompt.ts, "approval gate" ApprovalGate.ts: a file whose
    // name is several words is mentioned when the request says those words in order.
    const prose = ` ${rest.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
    for (const [phrase, same] of byPhrase(indexed)) {
      if (same.length <= MAX_AMBIGUOUS && prose.includes(` ${phrase} `)) for (const p of same) addByWords(p);
    }

    const quoted = new Set((text.match(/`[^`\n]+`/g) ?? []).flatMap(q => q.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []));
    for (const word of text.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) {
      if (word.length < 3 || !defined.has(word)) continue;
      identifiers.add(word);
      if (quoted.has(word) || looksLikeCode(word)) distinctive.add(word);
    }
    for (const word of rest.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []) {
      if (word.length >= MIN_STEM) {
        const same = byStem.get(word.toLowerCase());
        if (same && same.length <= MAX_AMBIGUOUS) for (const p of same) addByWords(p);
      }
    }
  }
  return { files, identifiers, distinctive };
}

/** `parseConfig`, `ParseConfig`, `parse_config`, `md5`: a word no one writes as plain prose. */
export function looksLikeCode(word: string): boolean {
  return /[a-z][A-Z]/.test(word) || /^[A-Z][a-z0-9]+[A-Z]/.test(word) || /[A-Za-z]_[A-Za-z0-9]/.test(word) || /[A-Za-z]\d/.test(word);
}

/** The path relative to the root with forward slashes, or undefined when it is not inside it. */
export function relativeInside(root: string, file: string): string | undefined {
  const absolute = path.isAbsolute(file) ? file : path.join(root, file);
  const rel = path.relative(root, absolute);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
  return rel.split(path.sep).join("/");
}

/** Files by the words of their name, for names of two words or more: "system prompt". */
function byPhrase(indexed: readonly string[]): Map<string, string[]> {
  return groupBy(
    indexed.filter(p => phraseOf(p).includes(" ")),
    phraseOf
  );
}

function phraseOf(file: string): string {
  const base = file.slice(file.lastIndexOf("/") + 1);
  const dot = base.indexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  return stem
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join(" ");
}

function groupBy(items: readonly string[], key: (item: string) => string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const item of items) {
    const k = key(item);
    const list = out.get(k);
    if (list) list.push(item);
    else out.set(k, [item]);
  }
  return out;
}
