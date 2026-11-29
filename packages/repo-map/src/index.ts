import { promises as fs } from "node:fs";
import path from "node:path";
import { TagCache } from "./cache.js";
import { discoverSourceFiles, looksMinified, type SourceFile } from "./discover.js";
import { relativeInside, resolveFocus, type RepoMapFocus } from "./focus.js";
import { languageFor } from "./languages.js";
import { extractTags, type FileTags } from "./parser.js";
import { rankDefinitions } from "./rank.js";
import { renderMap } from "./render.js";

export type { RepoMapFocus, FocusFile } from "./focus.js";
export type { Definition, FileTags } from "./parser.js";
export type { SymbolKind } from "./languages.js";
export { LANGUAGES, languageFor } from "./languages.js";
export { locateGrammars } from "./parser.js";
export { clearMemoryCache } from "./cache.js";
export { parseGitignore, isIgnored, type IgnoreRule } from "./gitignore.js";

/**
 * A ranked outline of the repository's code, sized to a token budget, for the start of a task.
 *
 * A model starting a task in an unfamiliar repository otherwise spends its first several requests
 * listing directories and opening files to learn where things are. The map tells it up front: the
 * definitions that matter most to this request, with the line each starts at.
 *
 * Built from the files on disk, by reading only: nothing is run, nothing outside the workspace is
 * read, nothing is written there. Parsing is bounded by time; a map that ran out of time says so,
 * and what was parsed is cached, so the next task's map goes further.
 */

export interface RepoMapOptions {
  root: string;
  /** The most the map may cost in the prompt. 0 or less builds nothing. */
  maxTokens: number;
  focus?: RepoMapFocus;
  /** Where parsed tags persist between processes. Without it they persist only in memory. */
  cacheDir?: string;
  /** How long parsing may take before the map is built from what was parsed. */
  timeBudgetMs?: number;
  signal?: AbortSignal;
  /** Where the tree-sitter binding and grammars are, when not in the usual places. */
  grammarDir?: string;
}

export interface RepoMap {
  /** The map, or "" when there is nothing to show. */
  text: string;
  tokens: number;
  filesShown: number;
  symbolsShown: number;
  /** Source files found, and how many of them were indexed (parsed now or from the cache). */
  sourceFiles: number;
  filesIndexed: number;
  parsed: number;
  fromCache: number;
  /** Not every source file could be indexed in time, or the walk stopped at a limit. */
  partial: boolean;
  /** Indexed files per language. */
  languages: Record<string, number>;
  /** The files the ranking was focused on. */
  focusFiles: string[];
  durationMs: number;
}

export const DEFAULT_TIME_BUDGET_MS = 4000;
/** Parse for at most this long before letting the event loop run: the runtime serves other work. */
const SLICE_MS = 25;

export async function buildRepoMap(options: RepoMapOptions): Promise<RepoMap> {
  const started = Date.now();
  const root = path.resolve(options.root);
  const budget = options.timeBudgetMs ?? DEFAULT_TIME_BUDGET_MS;
  const signal = options.signal;

  const discovery = await discoverSourceFiles(root, { signal });
  const cache = await TagCache.open(root, options.cacheDir);

  // Files the caller named are parsed first, so a short budget still covers them.
  const named = new Set((options.focus?.files ?? []).map(f => relativeInside(root, f.path)).filter((p): p is string => !!p));
  const order = [...discovery.files.filter(f => named.has(f.path)), ...discovery.files.filter(f => !named.has(f.path))];

  const tags = new Map<string, FileTags>();
  const languages: Record<string, number> = {};
  let parsed = 0;
  let fromCache = 0;
  let partial = discovery.truncated;
  let slice = Date.now();
  for (const file of order) {
    signal?.throwIfAborted();
    const hit = cache.get(file);
    if (hit) {
      tags.set(file.path, hit);
      fromCache++;
    } else if (Date.now() - started > budget) {
      partial = true;
      continue;
    } else {
      const result = await parseFile(root, file, options.grammarDir);
      if (!result) continue;
      cache.set(file, result);
      tags.set(file.path, result);
      parsed++;
      if (Date.now() - slice > SLICE_MS) {
        await new Promise(resolve => setImmediate(resolve));
        slice = Date.now();
      }
    }
    languages[file.language.id] = (languages[file.language.id] ?? 0) + 1;
  }
  await cache.save(new Set(discovery.files.map(f => f.path)));

  const defined = new Set<string>();
  for (const t of tags.values()) for (const d of t.definitions) defined.add(d.name);
  const focus = resolveFocus(root, options.focus, [...tags.keys()], defined);
  const ranking = rankDefinitions(tags, focus);
  const rendered = renderMap(ranking, tags, options.maxTokens);

  return {
    ...rendered,
    sourceFiles: discovery.files.length,
    filesIndexed: tags.size,
    parsed,
    fromCache,
    partial,
    languages,
    focusFiles: [...focus.files.keys()].sort(),
    durationMs: Date.now() - started
  };
}

async function parseFile(root: string, file: SourceFile, grammarDir?: string): Promise<FileTags | undefined> {
  let source: string;
  try {
    source = await fs.readFile(path.join(root, file.path), "utf8");
  } catch {
    return undefined;
  }
  // Recorded as empty rather than skipped, so a minified file is not read again on every task.
  if (looksMinified(source)) return { definitions: [], references: {}, members: {} };
  try {
    return await extractTags(source, file.language, grammarDir);
  } catch {
    return undefined;
  }
}

/** Every definition in one file, in order, for a tool that outlines a file on request. */
export async function outlineSource(file: string, source: string, grammarDir?: string): Promise<FileTags | undefined> {
  const language = languageFor(file);
  if (!language) return undefined;
  return extractTags(source, language, grammarDir);
}

/** An outline as text: one definition per line, its line number first, nested under its parent. */
export function formatOutline(tags: FileTags): string {
  return tags.definitions
    .map(d => {
      let depth = 0;
      for (let p = d.parent; p !== undefined; p = tags.definitions[p].parent) depth++;
      return `${"  ".repeat(depth)}${d.line}: ${d.signature}`;
    })
    .join("\n");
}
