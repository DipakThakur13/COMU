import { promises as fs, constants as fsConstants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isIgnored, parseGitignore, type IgnoreRule } from "@comu/repo-map";

/**
 * A private copy of the workspace for one implementation worker to change.
 *
 * Why not `git worktree`: a worktree checks out a commit, and the work in progress is not in any
 * commit. The user's uncommitted edits and the lead agent's changes so far this turn would both be
 * missing, so the worker would build on the wrong code. It also needs git, and creating one means
 * running a command, which COMU does only through its command policy. A copy of the working tree
 * as it is now has none of those problems.
 *
 * What is copied: everything the repository considers its own. .gitignore is honoured at every
 * level; version control, dependency and build folders are not copied; symbolic links are not
 * followed (a link out of the workspace would otherwise copy what it points at). The copy is made
 * in the system's temporary folder, readable only by this user, and removed when the worker ends.
 * Files are cloned where the file system supports it, so a large copy costs little.
 */

export interface ScratchCopy {
  root: string;
  files: number;
  bytes: number;
  remove(): Promise<void>;
}

export class ScratchCopyError extends Error {}

const NEVER_COPIED: ReadonlySet<string> = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "bower_components",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  "obj"
]);

export const MAX_SCRATCH_FILES = 20_000;
export const MAX_SCRATCH_BYTES = 256 * 1024 * 1024;
/** A single file larger than this is data, not code a worker edits: left out of the copy. */
const MAX_FILE_BYTES = 4 * 1024 * 1024;

export async function createScratchCopy(source: string, options: { parent?: string; signal?: AbortSignal } = {}): Promise<ScratchCopy> {
  const root = await fs.mkdtemp(path.join(options.parent ?? os.tmpdir(), "comu-worker-"));
  const remove = () => fs.rm(root, { recursive: true, force: true });
  let files = 0;
  let bytes = 0;
  try {
    const queue: Array<{ rel: string; rules: IgnoreRule[] }> = [{ rel: "", rules: [] }];
    while (queue.length > 0) {
      options.signal?.throwIfAborted();
      const { rel, rules: inherited } = queue.shift()!;
      const dir = path.join(source, rel);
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
      await fs.mkdir(path.join(root, rel), { recursive: true });
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (NEVER_COPIED.has(entry.name) || isIgnored(rules, childRel, true)) continue;
          queue.push({ rel: childRel, rules });
          continue;
        }
        if (!entry.isFile() || isIgnored(rules, childRel, false)) continue;
        const from = path.join(source, childRel);
        const stat = await fs.lstat(from);
        if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
        files++;
        bytes += stat.size;
        if (files > MAX_SCRATCH_FILES || bytes > MAX_SCRATCH_BYTES) {
          throw new ScratchCopyError(
            `The workspace is too large for a worker's private copy (more than ${MAX_SCRATCH_FILES} files or ${MAX_SCRATCH_BYTES / 1024 / 1024} MB of source). Make the change yourself, or ask a RESEARCH worker to find where it goes.`
          );
        }
        await fs.copyFile(from, path.join(root, childRel), fsConstants.COPYFILE_FICLONE);
      }
    }
    return { root, files, bytes, remove };
  } catch (error) {
    await remove();
    throw error;
  }
}
