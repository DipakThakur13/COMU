import { AgentTool, ToolContext, throwIfAborted } from "@comu/tool-core";
import { resolveAndVerifyPath } from "@comu/tool-filesystem";
import { ToolError } from "@comu/shared";
import * as fs from "fs/promises";
import * as path from "path";
import { compileGlob, IGNORED_DIRS } from "./glob.js";

export interface FindFilesArgs {
  pattern: string;
  /** Directory to search in, relative to the workspace root. Defaults to the root. */
  path?: string;
}

export interface FindFilesResult {
  /** Workspace-relative, forward-slash paths, most recently modified first. */
  files: string[];
  truncated: boolean;
}

/** Hard ceiling regardless of the context limit: a list longer than this is a tree dump. */
const MAX_FILES = 200;

export const FindFilesTool: AgentTool<FindFilesArgs, FindFilesResult> = {
  name: "find_files",
  description:
    'Finds files by name pattern. "*.ts" or "package.json" match a file name at any depth; "src/**/*.test.ts" matches a path. Supports *, **, ?, [abc] and {a,b}. Results are workspace-relative, most recently modified first. Skips node_modules, .git, build output and similar.',
  capabilities: ["read"],
  inputSchema: {
    type: "object",
    properties: {
      pattern: { type: "string", description: 'Glob pattern, e.g. "**/*.py" or "*.{ts,tsx}"' },
      path: { type: "string", description: "Directory to search in, relative to the workspace root (default: the root)" }
    },
    required: ["pattern"]
  },
  execute: async (args, context) => {
    throwIfAborted(context.abortSignal, "find_files");
    let glob;
    try {
      glob = compileGlob(String(args.pattern ?? ""));
    } catch (e: any) {
      throw new ToolError(`Invalid pattern: ${e.message}`);
    }
    const root = context.workspace.rootPath;
    const base = args.path ? resolveAndVerifyPath(args.path, root) : root;
    const limit = Math.min(context.limits.maxResults ?? 100, MAX_FILES);

    const found: Array<{ rel: string; mtime: number }> = [];
    let truncated = false;
    await walk(base, base, context, (full, relToBase) => {
      if (!glob.test(relToBase)) return true;
      if (found.length >= limit) {
        truncated = true;
        return false;
      }
      found.push({ rel: toPosix(path.relative(root, full)), mtime: 0 });
      return true;
    });

    await Promise.all(
      found.map(async f => {
        try {
          f.mtime = (await fs.stat(path.join(root, f.rel))).mtimeMs;
        } catch {
          // vanished since the walk: keep it, sorted last
        }
      })
    );
    found.sort((a, b) => b.mtime - a.mtime || a.rel.localeCompare(b.rel));
    return { files: found.map(f => f.rel), truncated };
  }
};

const toPosix = (p: string) => p.split(path.sep).join("/");

/**
 * Walks files under dir, skipping IGNORED_DIRS and anything that resolves outside the workspace.
 * visit returns false to stop the walk.
 */
export async function walk(
  dir: string,
  base: string,
  context: ToolContext,
  visit: (fullPath: string, relativeToBase: string) => boolean | Promise<boolean>
): Promise<boolean> {
  throwIfAborted(context.abortSignal, "walk");
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return true;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.isDirectory() && IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    try {
      resolveAndVerifyPath(full, context.workspace.rootPath);
    } catch {
      continue;
    }
    if (entry.isDirectory()) {
      if (!(await walk(full, base, context, visit))) return false;
    } else if (entry.isFile()) {
      if (!(await visit(full, toPosix(path.relative(base, full))))) return false;
    }
  }
  return true;
}
