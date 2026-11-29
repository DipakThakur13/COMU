import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type * as TreeSitter from "@vscode/tree-sitter-wasm";
import { type LanguageSpec, type SymbolKind } from "./languages.js";

/**
 * Definitions and references in one file, from tree-sitter.
 *
 * The binding and its grammars are WebAssembly, so the same files run on every platform VS Code
 * does and nothing is compiled at install. They are loaded at run time from one folder: next to the
 * bundle when COMU is packaged (the extension's runtime and the CLI ship them in `tree-sitter/`),
 * otherwise from the @vscode/tree-sitter-wasm package itself.
 */

export interface Definition {
  name: string;
  kind: SymbolKind;
  /** 1-based line of the definition's name: the line the map shows. */
  line: number;
  /** 1-based lines the whole definition spans. */
  startLine: number;
  endLine: number;
  /** The source line the name is on, up to the body when the body starts on it, trimmed and shortened. */
  signature: string;
  /** Index of the enclosing definition in the same file, when there is one. */
  parent?: number;
}

export interface FileTags {
  definitions: Definition[];
  /** How many times each name is used in the file by itself, not counting where it is defined. */
  references: Record<string, number>;
  /** How many times each name is reached through something else: `a.name`, `a::name`. */
  members: Record<string, number>;
}

type TS = typeof TreeSitter;

const MAX_SIGNATURE = 120;
const REQUIRE = /=\s*(await\s+import|require)\s*\(/;
const MAX_NAME = 80;
/** Distinct names kept per file. A file naming more is generated or a fixture. */
const MAX_REFERENCED_NAMES = 2000;

let loaded: { ts: TS; dir: string } | undefined;
let loading: Promise<{ ts: TS; dir: string }> | undefined;
interface CompiledLanguage {
  language: TreeSitter.Language;
  definitions: TreeSitter.Query;
  identifiers: TreeSitter.Query;
  members: TreeSitter.Query;
}
const languages = new Map<string, Promise<CompiledLanguage>>();

/** Where the binding and grammars are, or why they could not be found. */
export function locateGrammars(explicit?: string): string {
  const candidates: string[] = [];
  if (explicit) candidates.push(explicit);
  if (process.env.COMU_TREE_SITTER_DIR) candidates.push(process.env.COMU_TREE_SITTER_DIR);
  if (typeof __dirname === "string") candidates.push(join(__dirname, "tree-sitter"));
  try {
    const base = typeof __filename === "string" ? __filename : join(process.cwd(), "index.js");
    candidates.push(join(dirname(createRequire(base).resolve("@vscode/tree-sitter-wasm/package.json")), "wasm"));
  } catch {
    // not installed beside this file: a bundle, which ships the folder instead
  }
  const found = candidates.find(dir => existsSync(join(dir, "tree-sitter.js")) && existsSync(join(dir, "tree-sitter.wasm")));
  if (!found) throw new Error(`The tree-sitter grammars were not found (looked in ${candidates.join(", ") || "no folder"}).`);
  return found;
}

async function runtime(grammarDir?: string): Promise<{ ts: TS; dir: string }> {
  if (loaded) return loaded;
  loading ??= (async () => {
    const dir = locateGrammars(grammarDir);
    const base = typeof __filename === "string" ? __filename : join(process.cwd(), "index.js");
    const ts = createRequire(base)(join(dir, "tree-sitter.js")) as TS;
    await ts.Parser.init({ locateFile: (file: string) => join(dir, file) });
    loaded = { ts, dir };
    return loaded;
  })();
  try {
    return await loading;
  } catch (error) {
    loading = undefined;
    throw error;
  }
}

async function languageOf(spec: LanguageSpec, grammarDir?: string) {
  let entry = languages.get(spec.id);
  if (!entry) {
    entry = (async () => {
      const { ts, dir } = await runtime(grammarDir);
      const language = await ts.Language.load(join(dir, spec.grammar));
      return {
        language,
        definitions: new ts.Query(language, spec.definitions),
        identifiers: new ts.Query(language, `[${spec.identifiers.map(t => `(${t})`).join(" ")}] @ref`),
        members: new ts.Query(language, spec.members)
      };
    })();
    languages.set(spec.id, entry);
    entry.catch(() => languages.delete(spec.id));
  }
  return entry;
}

/** Loads the runtime and a language's grammar and queries, so a bad query fails here and not later. */
export async function prepareLanguage(spec: LanguageSpec, grammarDir?: string): Promise<void> {
  await languageOf(spec, grammarDir);
}

let parser: TreeSitter.Parser | undefined;

export async function extractTags(source: string, spec: LanguageSpec, grammarDir?: string): Promise<FileTags> {
  const { ts } = await runtime(grammarDir);
  const lang = await languageOf(spec, grammarDir);
  parser ??= new ts.Parser();
  parser.setLanguage(lang.language);
  const tree = parser.parse(source);
  if (!tree) return { definitions: [], references: {}, members: {} };
  try {
    return tagsOf(tree, lang, source);
  } finally {
    // WebAssembly memory is not garbage collected: a tree not deleted is a leak.
    tree.delete();
  }
}

interface Candidate {
  name: string;
  kind: SymbolKind;
  nameStart: number;
  nameRow: number;
  start: number;
  end: number;
  startRow: number;
  endRow: number;
  pattern: number;
  /** Where the definition's body starts on the name's line, when it does: the signature ends there. */
  cut?: number;
}

function tagsOf(tree: TreeSitter.Tree, lang: CompiledLanguage, source: string): FileTags {
  // The first pattern to claim a name wins, so the specific patterns are listed first.
  const byName = new Map<number, Candidate>();
  for (const match of lang.definitions.matches(tree.rootNode)) {
    const name = match.captures.find(c => c.name === "name")?.node;
    const def = match.captures.find(c => c.name.startsWith("definition."));
    if (!name || !def) continue;
    const text = name.text;
    if (!text || text.length > MAX_NAME) continue;
    const existing = byName.get(name.startIndex);
    if (existing && existing.pattern <= match.patternIndex) continue;
    const body = def.node.childForFieldName("body");
    const cut = body && body.startPosition.row === name.startPosition.row ? body.startPosition.column : undefined;
    byName.set(name.startIndex, {
      name: text,
      kind: def.name.slice("definition.".length) as SymbolKind,
      nameStart: name.startIndex,
      nameRow: name.startPosition.row,
      start: def.node.startIndex,
      end: def.node.endIndex,
      startRow: def.node.startPosition.row,
      endRow: def.node.endPosition.row,
      pattern: match.patternIndex,
      ...(cut !== undefined ? { cut } : {})
    });
  }

  // A Map, not an object: names such as "constructor" and "toString" would otherwise read the
  // object's prototype and turn every count, and then every score, into nonsense.
  const members = new Map<string, number>();
  const memberAt = new Set<number>();
  for (const capture of lang.members.captures(tree.rootNode)) {
    memberAt.add(capture.node.startIndex);
    if (byName.has(capture.node.startIndex)) continue;
    const text = capture.node.text;
    if (text && text.length <= MAX_NAME) members.set(text, (members.get(text) ?? 0) + 1);
  }
  const references = new Map<string, number>();
  for (const capture of lang.identifiers.captures(tree.rootNode)) {
    const at = capture.node.startIndex;
    if (byName.has(at) || memberAt.has(at)) continue;
    const text = capture.node.text;
    if (text && text.length <= MAX_NAME) references.set(text, (references.get(text) ?? 0) + 1);
  }

  return { definitions: nest([...byName.values()], source), references: capReferences(references), members: capReferences(members) };
}

/**
 * Orders definitions as they appear and links each to the one it sits inside. A definition inside a
 * function is local to it and dropped; a function inside anything else is a method of it.
 */
function nest(candidates: Candidate[], source: string): Definition[] {
  candidates.sort((a, b) => a.start - b.start || b.end - a.end);
  const lines = source.split("\n");
  const out: Definition[] = [];
  const stack: Array<{ index: number; end: number; local: boolean }> = [];
  for (const c of candidates) {
    while (stack.length > 0 && stack[stack.length - 1].end <= c.start) stack.pop();
    const top = stack[stack.length - 1];
    if (top?.local) continue;
    const parent = top ? out[top.index] : undefined;
    if (parent && (parent.kind === "function" || parent.kind === "method")) {
      // Remember the span, so what is nested deeper inside this function is dropped too.
      stack.push({ index: top!.index, end: c.end, local: true });
      continue;
    }
    let kind = c.kind;
    if (parent && kind === "function") kind = "method";
    // `const fs = require("fs")` binds an import; it defines nothing of the repository's.
    if (kind === "constant" && REQUIRE.test(lines[c.nameRow] ?? "")) continue;
    out.push({
      name: c.name,
      kind,
      line: c.nameRow + 1,
      startLine: c.startRow + 1,
      endLine: c.endRow + 1,
      signature: signatureOf(c.cut !== undefined ? (lines[c.nameRow] ?? "").slice(0, c.cut) : (lines[c.nameRow] ?? c.name)),
      ...(top ? { parent: top.index } : {})
    });
    stack.push({ index: out.length - 1, end: c.end, local: false });
  }
  return out;
}

function signatureOf(line: string): string {
  let s = line.replace(/\s+/g, " ").trim();
  s = s.replace(/\s*\{\s*$/, "");
  return s.length > MAX_SIGNATURE ? `${s.slice(0, MAX_SIGNATURE - 1)}…` : s;
}

/** As own properties only (Object.fromEntries never touches the prototype), capped. */
function capReferences(references: Map<string, number>): Record<string, number> {
  const entries = [...references];
  if (entries.length > MAX_REFERENCED_NAMES) {
    entries.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
    entries.length = MAX_REFERENCED_NAMES;
  }
  return Object.fromEntries(entries);
}
