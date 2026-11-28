import { createHash } from "node:crypto";

/**
 * The name an MCP tool is offered to the model under: `mcp__<server>__<tool>`.
 *
 * Model providers accept tool names matching ^[a-zA-Z0-9_-]{1,64}$, and an MCP server may name its
 * tools anything, so the parts are reduced to that alphabet. A name that would run past 64 keeps a
 * short hash of the whole, so two long names cannot collide into one. Nothing ever parses this name
 * back: the tool carries its origin as a typed field.
 */
export const MAX_TOOL_NAME = 64;

const slug = (s: string) => s.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/_{3,}/g, "__") || "x";

export function mcpToolName(server: string, tool: string): string {
  const full = `mcp__${slug(server)}__${slug(tool)}`;
  if (full.length <= MAX_TOOL_NAME) return full;
  const hash = createHash("sha256").update(`${server}\u0000${tool}`).digest("hex").slice(0, 8);
  return `${full.slice(0, MAX_TOOL_NAME - 9)}_${hash}`;
}

/** A server's name as a person reads it in a list: bounded, and free of control characters. */
export function displayName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 64);
}
