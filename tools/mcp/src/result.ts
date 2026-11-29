import { ToolError } from "@comu/shared";

/**
 * An MCP tool result as text the model can read.
 *
 * Text content is kept, in order. Everything else is named rather than inlined: an image is bytes
 * the model cannot see through this channel, and a resource may be anything. A result the server
 * marks as an error becomes a tool error, so it reads as a failure to the model and in the thread,
 * not as a successful call that happened to say something went wrong.
 */
export const MAX_RESULT_CHARS = 100_000;

interface ContentPart {
  type: string;
  text?: string;
  mimeType?: string;
  data?: string;
  uri?: string;
  name?: string;
  resource?: { uri?: string; text?: string; mimeType?: string };
}

export interface McpCallResult {
  content?: ContentPart[];
  structuredContent?: unknown;
  isError?: boolean;
}

export function resultText(result: McpCallResult): string {
  const parts: string[] = [];
  for (const part of result.content ?? []) {
    switch (part.type) {
      case "text":
        if (part.text) parts.push(part.text);
        break;
      case "image":
      case "audio":
        parts.push(`[${part.type} (${part.mimeType ?? "unknown type"}) returned by the tool, not shown]`);
        break;
      case "resource":
        parts.push(part.resource?.text ?? `[resource ${part.resource?.uri ?? ""}]`);
        break;
      case "resource_link":
        parts.push(`[link to ${part.name ?? part.uri ?? "a resource"}${part.uri ? `: ${part.uri}` : ""}]`);
        break;
      default:
        parts.push(`[${part.type} content, not shown]`);
    }
  }
  if (parts.length === 0 && result.structuredContent !== undefined) {
    parts.push(JSON.stringify(result.structuredContent, null, 2));
  }
  let text = parts.join("\n\n").trim();
  if (text.length > MAX_RESULT_CHARS) {
    text = `${text.slice(0, MAX_RESULT_CHARS)}\n[... ${text.length - MAX_RESULT_CHARS} more characters not shown]`;
  }
  return text;
}

/** The result for the model, or a ToolError when the server reported the call as failed. */
export function interpretResult(result: McpCallResult): string {
  const text = resultText(result);
  if (result.isError) throw new ToolError(text || "The MCP tool reported an error without saying what it was.");
  return text || "(The tool returned nothing.)";
}
