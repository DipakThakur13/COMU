import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { SourceFile } from "./discover.js";
import { GRAMMAR_VERSION, QUERY_VERSION } from "./languages.js";
import type { FileTags } from "./parser.js";

/**
 * Tags already extracted, keyed by each file's size and modification time.
 *
 * Kept in memory for the life of the process (the extension's runtime serves many tasks) and, when
 * a directory is given, on disk, so a CLI run or a restarted editor does not parse the repository
 * again. A file whose size or time has changed is parsed again; the cache never decides what a file
 * contains. Entries carry the query and grammar versions, so a COMU that reads definitions
 * differently starts afresh.
 */

interface Entry extends FileTags {
  size: number;
  mtimeMs: number;
}

interface DiskFormat {
  version: number;
  grammar: string;
  root: string;
  entries: Record<string, Entry>;
}

const DISK_VERSION = 1;
/** A cache larger than this is not written: a repository that big is mapped from memory. */
const MAX_DISK_BYTES = 48 * 1024 * 1024;
const memory = new Map<string, Map<string, Entry>>();

export class TagCache {
  private dirty = false;

  private constructor(
    private readonly root: string,
    private readonly entries: Map<string, Entry>,
    private readonly file: string | undefined
  ) {}

  static async open(root: string, cacheDir?: string): Promise<TagCache> {
    const file = cacheDir ? path.join(cacheDir, `repo-map-v${QUERY_VERSION}`, `${createHash("sha256").update(root).digest("hex").slice(0, 24)}.json`) : undefined;
    let entries = memory.get(root);
    if (!entries) {
      entries = new Map();
      if (file) {
        try {
          const disk = JSON.parse(await fs.readFile(file, "utf8")) as DiskFormat;
          if (disk.version === DISK_VERSION && disk.grammar === GRAMMAR_VERSION && disk.root === root) {
            for (const [key, value] of Object.entries(disk.entries)) entries.set(key, value);
          }
        } catch {
          // absent or unreadable: start empty
        }
      }
      memory.set(root, entries);
    }
    return new TagCache(root, entries, file);
  }

  get(file: SourceFile): FileTags | undefined {
    const entry = this.entries.get(file.path);
    if (!entry || entry.size !== file.size || entry.mtimeMs !== file.mtimeMs) return undefined;
    return entry;
  }

  set(file: SourceFile, tags: FileTags): void {
    this.entries.set(file.path, { ...tags, size: file.size, mtimeMs: file.mtimeMs });
    this.dirty = true;
  }

  /** Forgets files that are gone and writes the cache, if anything changed. */
  async save(present: ReadonlySet<string>): Promise<void> {
    for (const key of [...this.entries.keys()]) {
      if (!present.has(key)) {
        this.entries.delete(key);
        this.dirty = true;
      }
    }
    if (!this.dirty || !this.file) return;
    const disk: DiskFormat = { version: DISK_VERSION, grammar: GRAMMAR_VERSION, root: this.root, entries: Object.fromEntries(this.entries) };
    const text = JSON.stringify(disk);
    if (text.length > MAX_DISK_BYTES) return;
    try {
      await fs.mkdir(path.dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(temp, text, "utf8");
      await fs.rename(temp, this.file);
      this.dirty = false;
    } catch {
      // A cache that cannot be written costs time on the next run, nothing else.
    }
  }
}

/** Test seam: forget what this process has cached. */
export function clearMemoryCache(): void {
  memory.clear();
}
