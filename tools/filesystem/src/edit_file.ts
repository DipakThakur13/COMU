import { AgentTool, throwIfAborted } from "@comu/tool-core";
import { resolveAndVerifyPath } from "./security.js";
import { refuseElisionNote } from "./elision.js";
import { ToolError } from "@comu/shared";
import * as fs from "fs/promises";
import * as crypto from "crypto";
import { applyEdit, EditMatchError, MatchStrategy, readEditArgs } from "@comu/diff-engine";

export interface EditFileInput {
  path: string;
  edits: Array<{
    oldText: string;
    newText: string;
    replaceAll?: boolean;
  }>;
  expectedHash?: string;
}

export interface EditFileResult {
  success: boolean;
  hash: string;
  /** How each edit was located, in order. Anything but "exact" means the edit was adapted to the file. */
  matchedBy: MatchStrategy[];
  replacements: number;
}

export const EditFileTool: AgentTool<EditFileInput, EditFileResult> = {
  name: "edit_file",
  description:
    "Replaces text in an existing file. Each edit's oldText must identify exactly one place in the file (include a few surrounding lines to make it unique), unless replaceAll is set. Copy oldText from the file as read; small whitespace, indentation and line-ending differences are tolerated, but the code itself must match. Edits apply in order, and either all apply or none do.",
  capabilities: ["write"],
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "File to edit, relative to the workspace root" },
      expectedHash: { type: "string", description: "Optional sha256 from read_file; the edit is refused if the file changed since" },
      edits: {
        type: "array",
        items: {
          type: "object",
          properties: {
            oldText: { type: "string", description: "The text to replace, copied from the file" },
            newText: { type: "string", description: "The text to put in its place" },
            replaceAll: { type: "boolean", description: "Replace every occurrence of oldText (for renames). Default false." }
          },
          required: ["oldText", "newText"]
        }
      }
    },
    required: ["path", "edits"]
  },
  execute: async (args, context) => {
    throwIfAborted(context.abortSignal, "edit_file");
    try {
      const targetPath = resolveAndVerifyPath(args.path, context.workspace.rootPath);
      let content = "";

      try {
        content = await fs.readFile(targetPath, "utf-8");
      } catch (e: any) {
        throw new ToolError(`Failed to read file for editing: ${e.message}`);
      }

      const existingHash = crypto.createHash("sha256").update(content).digest("hex");
      if (args.expectedHash && existingHash !== args.expectedHash) {
        throw new ToolError(`CONFLICT: The file at ${args.path} has been modified. Expected hash: ${args.expectedHash}, Current hash: ${existingHash}`);
      }
      const read = readEditArgs(args);
      if (!read.ok) throw new ToolError(read.problem);
      const edits = read.edits;
      for (const edit of edits) refuseElisionNote(edit.newText, "newText");

      // All edits are applied in memory first: a failure part-way leaves the file untouched.
      const matchedBy: MatchStrategy[] = [];
      let replacements = 0;
      for (const [index, edit] of edits.entries()) {
        try {
          let applied;
          try {
            applied = applyEdit(content, edit);
          } catch (first) {
            // oldText copied from read_file with its "12: " line numbers still on: try it without them.
            const stripped = withoutLineNumbers(edit.oldText);
            if (!(first instanceof EditMatchError) || stripped === undefined) throw first;
            applied = applyEdit(content, { ...edit, oldText: stripped, newText: withoutLineNumbers(edit.newText) ?? edit.newText });
          }
          content = applied.content;
          matchedBy.push(applied.strategy);
          replacements += applied.replacements;
        } catch (e) {
          if (e instanceof EditMatchError) {
            const which = edits.length > 1 ? ` (edit ${index + 1} of ${edits.length}; no edit was applied)` : "";
            throw new ToolError(`${e.message}${which}`);
          }
          throw e;
        }
      }

      throwIfAborted(context.abortSignal, "edit_file");
      await fs.writeFile(targetPath, content, "utf-8");
      const newHash = crypto.createHash("sha256").update(content).digest("hex");

      return { success: true, hash: newHash, matchedBy, replacements };
    } catch (e: any) {
      if (e instanceof Error) throw e;
      throw new ToolError(`Failed to edit file: ${e}`);
    }
  }
};

/**
 * The text without read_file's "12: " line-number prefixes, when every line has one; otherwise
 * undefined. Models copying from read_file's output sometimes keep them.
 */
export function withoutLineNumbers(text: string): string | undefined {
  const lines = text.split("\n");
  const prefix = /^\s*\d+: ?/;
  if (lines.length === 0 || !lines.every(l => prefix.test(l) || l === "")) return undefined;
  if (!lines.some(l => prefix.test(l))) return undefined;
  return lines.map(l => l.replace(prefix, "")).join("\n");
}
