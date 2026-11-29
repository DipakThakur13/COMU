import { AgentTool, throwIfAborted } from "@comu/tool-core";
import { SearchBackend, SearchTextResult } from "./interfaces.js";
import { NodeRecursiveSearchBackend } from "./backends/node_recursive.js";
import { ToolError } from "@comu/shared";

export interface SearchTextArgs {
  query: string;
  isRegex?: boolean;
  caseSensitive?: boolean;
  path?: string;
  include?: string;
}

// In the future, this backend could be configurable or auto-detected (e.g. using RipgrepSearchBackend if rg is installed)
const defaultBackend: SearchBackend = new NodeRecursiveSearchBackend();

export const SearchTextTool: AgentTool<SearchTextArgs, SearchTextResult> = {
  name: "search_text",
  description:
    "Searches file contents for a string or regular expression and returns matching lines with their path and line number. Narrow it with path (a directory) and include (a file glob such as \"*.ts\").",
  capabilities: ["read"],
  inputSchema: {
    type: "object",
    properties: {
      query: { type: "string", description: "Text to find, or a regular expression when isRegex is true" },
      isRegex: { type: "boolean" },
      caseSensitive: { type: "boolean", description: "Default false" },
      path: { type: "string", description: "Directory to search in, relative to the workspace root (default: the root)" },
      include: { type: "string", description: 'Only search files matching this glob, e.g. "*.ts" or "*.{py,pyi}"' }
    },
    required: ["query"]
  },
  execute: async (args, context) => {
    throwIfAborted(context.abortSignal, "search_text");
    try {
      return await defaultBackend.search(args, context);
    } catch (e: any) {
      throw new ToolError(`Search failed: ${e.message}`);
    }
  }
};
