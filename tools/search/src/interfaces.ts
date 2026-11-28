import { ToolContext } from "@comu/tool-core";

export interface SearchResult {
  path: string;
  line: number;
  column?: number;
  preview: string;
}

export interface SearchTextResult {
  matches: SearchResult[];
  truncated: boolean;
}

export interface SearchQuery {
  query: string;
  isRegex?: boolean;
  caseSensitive?: boolean;
  /** Directory to search in, relative to the workspace root. Defaults to the root. */
  path?: string;
  /** Glob of files to search, e.g. "*.ts" or "src/**\/*.py". Defaults to every text file. */
  include?: string;
}

export interface SearchBackend {
  search(query: SearchQuery, context: ToolContext): Promise<SearchTextResult>;
}
