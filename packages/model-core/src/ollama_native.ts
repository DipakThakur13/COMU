/**
 * Ollama's native API, for what its OpenAI-compatible endpoint cannot say.
 *
 * COMU used to send every local request to `/v1/chat/completions`. That endpoint has no field for
 * the context window, so a request ran at the daemon's default: 4,096 tokens on a machine with less
 * than 24 GiB of VRAM, which is most laptops. COMU's system prompt and tool definitions alone come
 * close to that, so on a typical machine the history was silently truncated and the model lost the
 * task. Ollama's own guidance is that coding agents need far more.
 *
 * The native `/api/chat` takes `options.num_ctx` per request, and `/api/show` says what the model
 * can do: its trained context length and its capabilities (tools, thinking, vision). A model
 * without the `tools` capability answers a request carrying tools with HTTP 400, so COMU now says
 * that before sending, in words a person can act on.
 */

import type { ModelMessage, ToolDefinition } from "./index.js";

export interface OllamaModelDetails {
  /** Capabilities as `/api/show` reports them, e.g. ["completion", "tools", "thinking"]. */
  capabilities: string[];
  /** The context length the model was trained for, when the model reports one. */
  contextLength?: number;
  family?: string;
  parameterSize?: string;
  /** True for models served from ollama.com rather than run locally. */
  remote: boolean;
}

/** The context window COMU asks for when nobody configured one. */
export const DEFAULT_OLLAMA_CONTEXT = 32_768;
/** Used when `/api/show` is unavailable and nothing better is known. */
export const UNKNOWN_MODEL_CONTEXT = 8_192;

export function parseShowResponse(data: any): OllamaModelDetails {
  const capabilities: string[] = Array.isArray(data?.capabilities) ? data.capabilities.filter((c: unknown) => typeof c === "string") : [];
  let contextLength: number | undefined;
  const info = data?.model_info && typeof data.model_info === "object" ? data.model_info : {};
  for (const [key, value] of Object.entries(info)) {
    if (key.endsWith(".context_length") && typeof value === "number" && value > 0) {
      contextLength = value;
      break;
    }
  }
  return {
    capabilities,
    contextLength,
    family: data?.details?.family,
    parameterSize: data?.details?.parameter_size,
    remote: typeof data?.remote_model === "string" && data.remote_model.length > 0
  };
}

/**
 * The context window to request.
 *
 * A configured value wins (capped at what the model was trained for, since beyond that quality
 * collapses). Otherwise DEFAULT_OLLAMA_CONTEXT, again capped. Cloud models already run at their
 * maximum, so they are asked for it.
 */
export function chooseContextWindow(details: OllamaModelDetails | undefined, configured?: number): number {
  const trained = details?.contextLength;
  if (details?.remote && trained) return trained;
  const wanted = configured && configured > 0 ? Math.floor(configured) : DEFAULT_OLLAMA_CONTEXT;
  if (trained) return Math.min(wanted, trained);
  return details ? wanted : Math.min(wanted, UNKNOWN_MODEL_CONTEXT);
}

/**
 * COMU messages in the shape `/api/chat` expects.
 *
 * Native tool calls carry arguments as an object and no id; a tool result is matched to its call by
 * `tool_name`, so each result is given the name of the call it answers.
 */
export function toNativeMessages(systemPrompt: string | undefined, messages: ModelMessage[] | undefined, prompt: string): any[] {
  const out: any[] = [];
  if (systemPrompt) out.push({ role: "system", content: systemPrompt });
  if (!messages || messages.length === 0) {
    out.push({ role: "user", content: prompt });
    return out;
  }

  const callNames = new Map<string, string>();
  for (const msg of messages) {
    const text = Array.isArray(msg.content)
      ? msg.content.filter(p => p.type === "text").map(p => (p as { text: string }).text).join("\n")
      : msg.content ?? "";

    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      for (const tc of msg.toolCalls) callNames.set(tc.id, tc.name);
      out.push({
        role: "assistant",
        content: text,
        tool_calls: msg.toolCalls.map(tc => ({
          function: { name: tc.name, arguments: argumentsObject(tc.arguments) }
        }))
      });
    } else if (msg.role === "tool") {
      const name = msg.toolCallId ? callNames.get(msg.toolCallId) : undefined;
      out.push({ role: "tool", content: text, ...(name ? { tool_name: name } : {}) });
    } else {
      out.push({ role: msg.role, content: text });
    }
  }
  return out;
}

function argumentsObject(args: unknown): Record<string, unknown> {
  if (args && typeof args === "object") return args as Record<string, unknown>;
  if (typeof args === "string") {
    try {
      const parsed = JSON.parse(args);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      // not JSON: fall through
    }
  }
  return {};
}

export function toNativeTools(tools: ToolDefinition[] | undefined): any[] | undefined {
  if (!tools || tools.length === 0) return undefined;
  return tools.map(t => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
}
