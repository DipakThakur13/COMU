import { promises as fs } from "node:fs";
import path from "node:path";
import { isIgnored, parseGitignore, type IgnoreRule } from "./gitignore.js";
import { languageFor, type LanguageSpec } from "./languages.js";

/**
 * The source files the map is built from: what the repository considers its own code.
 *
 * Found by reading the folder, not by running anything. Directories that are generated, vendored or
 * private to a tool are never entered, nor any hidden directory; .gitignore files are honoured at
 * every level; symbolic links are never followed, so nothing outside the workspace is read however
 * the links point. Files too large to be hand-written are left out.
 */

export interface SourceFile {
  /** Relative to the root, with forward slashes. */
  path: string;
  size: number;
  mtimeMs: number;
  language: LanguageSpec;
}

export interface Discovery {
  files: SourceFile[];
  /** The walk stopped at a limit before it had seen everything. */
  truncated: boolean;
}

export const SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([
  "node_modules",
  "bower_components",
  "vendor",
  "third_party",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  "obj",
  "__pycache__",
  "venv",
  "Pods",
  "DerivedData",
  // Sample inputs for tests: whole small projects whose names collide with the real ones.
  "fixtures",
  "__fixtures__",
  "testdata",
  "__snapshots__"
]);

/** Larger than this, a source file is generated or data, not something to outline. */
export const MAX_SOURCE_BYTES = 512 * 1024;
const GENERATED = /(\.min\.[cm]?js|\.bundle\.[cm]?js|\.generated\.\w+|_pb2(_grpc)?\.py|\.pb\.go|\.g\.dart)$/i;

export interface DiscoverOptions {
  maxFiles?: number;
  /** Directory entries examined before the walk gives up. */
  maxEntries?: number;
  signal?: AbortSignal;
}

export async function discoverSourceFiles(root: string, options: DiscoverOptions = {}): Promise<Discovery> {
  const maxFiles = options.maxFiles ?? 20_000;
  const maxEntries = options.maxEntries ?? 200_000;
  const files: SourceFile[] = [];
  let entriesSeen = 0;
  let truncated = false;

  // Breadth first, so a limit costs the deepest corners and not whole top-level folders.
  const queue: Array<{ dir: string; rel: string; rules: IgnoreRule[] }> = [{ dir: root, rel: "", rules: [] }];
  while (queue.length > 0) {
    options.signal?.throwIfAborted();
    const { dir, rel, rules: inherited } = queue.shift()!;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    let rules = inherited;
    if (entries.some(e => e.isFile() && e.name === ".gitignore")) {
      try {
        rules = [...inherited, ...parseGitignore(await fs.readFile(path.join(dir, ".gitignore"), "utf8"), rel)];
      } catch {
        // unreadable: the parent's rules stand
      }
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (++entriesSeen > maxEntries || files.length >= maxFiles) {
        truncated = true;
        return { files, truncated };
      }
      // Dirent says what the entry itself is: a link is neither a file nor a directory here.
      if (entry.isSymbolicLink()) continue;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".") || SKIPPED_DIRECTORIES.has(entry.name)) continue;
        if (isIgnored(rules, childRel, true)) continue;
        queue.push({ dir: path.join(dir, entry.name), rel: childRel, rules });
        continue;
      }
      if (!entry.isFile()) continue;
      const language = languageFor(entry.name);
      if (!language || GENERATED.test(entry.name)) continue;
      if (isIgnored(rules, childRel, false)) continue;
      let stat;
      try {
        stat = await fs.lstat(path.join(dir, entry.name));
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_SOURCE_BYTES) continue;
      files.push({ path: childRel, size: stat.size, mtimeMs: Math.trunc(stat.mtimeMs), language });
    }
  }
  return { files, truncated };
}

/** A file whose lines are this long is minified or generated, whatever its name says. */
export function looksMinified(source: string): boolean {
  const sample = source.slice(0, 32 * 1024);
  const lines = sample.split("\n");
  const longest = lines.reduce((m, l) => Math.max(m, l.length), 0);
  return longest > 1000 && sample.length / lines.length > 200;
}
