import { AgentTool, throwIfAborted } from "@comu/tool-core";
import { resolveAndVerifyPath } from "@comu/tool-filesystem";
import { ToolError } from "@comu/shared";
import { formatOutline, languageFor, LANGUAGES, outlineSource } from "@comu/repo-map";
import * as fs from "fs/promises";
import * as path from "path";

/**
 * The definitions in a file, or in each source file of a folder, with the line each starts at.
 *
 * What a person does with an unfamiliar file before reading it: look at its outline. A model that
 * reads a 2,000-line file to find one function spends the context it needs for the work; with the
 * outline it reads the forty lines that matter, by range. The same parser and the same lines as the
 * repository map, on request, for any file or folder.
 */

export interface ListSymbolsArgs {
  /** A source file, or a folder (its source files directly inside, not below), relative to the root. */
  path: string;
}

export interface ListSymbolsResult {
  files: Array<{ path: string; outline: string; symbols: number }>;
  /** How many definitions were listed, across files. */
  symbolCount: number;
  /** Not everything in the folder was outlined: too many files, or too much text. */
  truncated: boolean;
}

const MAX_FILES = 40;
const MAX_OUTPUT_CHARS = 24_000;
const MAX_FILE_BYTES = 512 * 1024;
const SUPPORTED = [...new Set(LANGUAGES.map(l => l.id))].join(", ");

export const ListSymbolsTool: AgentTool<ListSymbolsArgs, ListSymbolsResult> = {
  name: "list_symbols",
  description:
    "Lists the definitions (classes, functions, methods, types, constants) in a source file, or in each source file directly inside a folder, each with the line it starts at, nested under its class. Use it to see a file's structure before reading it, then read_file the line range you need. Covers TypeScript, JavaScript, Python, Go, Rust, Java, C#, C, C++, Ruby and PHP.",
  capabilities: ["read"],
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "A source file or a folder, relative to the workspace root" }
    },
    required: ["path"]
  },
  execute: async (args, context) => {
    throwIfAborted(context.abortSignal, "list_symbols");
    const root = context.workspace.rootPath;
    const target = resolveAndVerifyPath(String(args.path ?? "."), root);
    let stat;
    try {
      stat = await fs.stat(target);
    } catch {
      throw new ToolError(`${args.path} does not exist.`);
    }

    const candidates: string[] = [];
    let truncated = false;
    if (stat.isDirectory()) {
      const entries = (await fs.readdir(target, { withFileTypes: true })).filter(e => e.isFile() && languageFor(e.name)).map(e => e.name);
      entries.sort();
      if (entries.length === 0) throw new ToolError(`${args.path} has no source files directly inside it that COMU can outline (${SUPPORTED}). Try a subfolder, or find_files.`);
      if (entries.length > MAX_FILES) truncated = true;
      for (const name of entries.slice(0, MAX_FILES)) candidates.push(path.join(target, name));
    } else {
      if (!languageFor(target)) throw new ToolError(`COMU cannot outline ${path.extname(target) || "this kind of"} files (it covers ${SUPPORTED}). Read the file instead.`);
      candidates.push(target);
    }

    const files: ListSymbolsResult["files"] = [];
    let chars = 0;
    let symbolCount = 0;
    for (const file of candidates) {
      throwIfAborted(context.abortSignal, "list_symbols");
      const rel = path.relative(root, file).split(path.sep).join("/");
      let st;
      try {
        // A link is outlined only if it stays inside the workspace, which the path check verified
        // for the folder; each file is checked again in case it is a link out.
        resolveAndVerifyPath(file, root);
        st = await fs.stat(file);
      } catch {
        continue;
      }
      if (st.size > MAX_FILE_BYTES) {
        files.push({ path: rel, outline: "(too large to outline; search it instead)", symbols: 0 });
        continue;
      }
      const tags = await outlineSource(file, await fs.readFile(file, "utf8"));
      const outline = tags && tags.definitions.length > 0 ? formatOutline(tags) : "(no definitions)";
      if (chars + outline.length > MAX_OUTPUT_CHARS && files.length > 0) {
        truncated = true;
        break;
      }
      chars += outline.length;
      const symbols = tags?.definitions.length ?? 0;
      symbolCount += symbols;
      files.push({ path: rel, outline, symbols });
    }
    return { files, symbolCount, truncated };
  }
};
