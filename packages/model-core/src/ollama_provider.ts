import { randomUUID } from "node:crypto";
import { OpenAICompatibleProvider } from "./openai_provider.js";
import { OLLAMA_CAPABILITY_PROFILE } from "./profiles/ollama.js";
import { ProviderTestResult } from "@comu/protocol";
import { ProviderError, ProviderInvalidRequestError, ProviderProtocolError, ProviderUnavailableError } from "@comu/shared";
import type { ModelRequest, ModelRequestContext, ModelResponse, ToolCall } from "./index.js";
import {
  OllamaModelDetails,
  chooseContextWindow,
  parseShowResponse,
  toNativeMessages,
  toNativeTools
} from "./ollama_native.js";

export interface OllamaProviderOptions {
  /**
   * Context window to request, in tokens. Capped at what the model was trained for. Unset means
   * DEFAULT_OLLAMA_CONTEXT; COMU_OLLAMA_CONTEXT_LENGTH is read when this is unset.
   */
  contextLength?: number;
}

export interface OllamaModelInfo {
  /** COMU model id, always prefixed so provider selection is unambiguous, e.g. `ollama:llama3.1:8b`. */
  id: string;
  /** Raw Ollama model name as reported by `/api/tags`, e.g. `llama3.1:8b`. */
  name: string;
  sizeBytes?: number;
  parameterSize?: string;
  family?: string;
}

/**
 * Local Ollama provider. Uses Ollama's OpenAI-compatible chat endpoint for inference and its
 * native `/api/tags` endpoint for reachability and model discovery. No API key is ever sent.
 */
export class OllamaProvider extends OpenAICompatibleProvider {
  public static readonly DEFAULT_BASE_URL = "http://127.0.0.1:11434";
  public static readonly MODEL_ID_PREFIX = "ollama:";
  public static readonly DEFAULT_MODEL = "llama3.1";

  public readonly baseUrl: string;
  private readonly contextLength?: number;
  /** What /api/show said about the selected model: undefined until asked, null if it could not say. */
  private details: OllamaModelDetails | null | undefined;

  constructor(endpoint?: string, modelId?: string, options: OllamaProviderOptions = {}) {
    const baseUrl = OllamaProvider.normalizeBaseUrl(endpoint);
    super(undefined, `${baseUrl}/v1`, OllamaProvider.toOllamaModelName(modelId), OLLAMA_CAPABILITY_PROFILE);
    this.baseUrl = baseUrl;
    const fromEnv = Number(process.env.COMU_OLLAMA_CONTEXT_LENGTH);
    this.contextLength = options.contextLength ?? (Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : undefined);
    this.id = "ollama";
    this.providerId = "ollama";
    this.name = "Ollama";
    this.displayName = "Ollama (Local)";
  }

  /** Resolves the daemon base URL: explicit endpoint, then OLLAMA_HOST, then the default. */
  public static normalizeBaseUrl(endpoint?: string): string {
    let raw = (endpoint || "").trim() || (process.env.OLLAMA_HOST || "").trim() || OllamaProvider.DEFAULT_BASE_URL;
    if (!/^https?:\/\//i.test(raw)) {
      raw = `http://${raw}`;
    }
    raw = raw.replace(/\/+$/, "");
    raw = raw.replace(/\/chat\/completions$/i, "");
    raw = raw.replace(/\/v1$/i, "");
    return raw;
  }

  /** True when a COMU model id addresses Ollama. */
  public static isOllamaModelId(modelId: string | undefined): boolean {
    const lower = (modelId || "").toLowerCase();
    return lower.startsWith(OllamaProvider.MODEL_ID_PREFIX) || lower.startsWith("ollama-") || lower === "ollama" || lower.includes("local");
  }

  /**
   * Maps a COMU model id to the model name Ollama expects.
   *   `ollama:qwen2.5-coder:7b` -> `qwen2.5-coder:7b`
   *   `ollama-llama-3` (legacy id) -> `llama3`
   *   undefined -> default model
   */
  public static toOllamaModelName(modelId?: string): string {
    const raw = (modelId || "").trim();
    if (!raw) return OllamaProvider.DEFAULT_MODEL;
    const lower = raw.toLowerCase();
    if (lower.startsWith(OllamaProvider.MODEL_ID_PREFIX)) {
      const name = raw.slice(OllamaProvider.MODEL_ID_PREFIX.length).trim();
      return name || OllamaProvider.DEFAULT_MODEL;
    }
    if (lower === "ollama-llama-3" || lower === "ollama-local" || lower === "ollama") {
      return lower === "ollama-llama-3" ? "llama3" : OllamaProvider.DEFAULT_MODEL;
    }
    if (lower.startsWith("ollama-")) {
      return raw.slice("ollama-".length);
    }
    return raw;
  }

  public static toComuModelId(ollamaName: string): string {
    return `${OllamaProvider.MODEL_ID_PREFIX}${ollamaName}`;
  }

  /** Lists installed models via the native `/api/tags` endpoint. Throws if the daemon is unreachable. */
  public static async listModels(endpoint?: string, timeoutMs = 2000): Promise<OllamaModelInfo[]> {
    const baseUrl = OllamaProvider.normalizeBaseUrl(endpoint);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${baseUrl}/api/tags`, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`Ollama /api/tags returned HTTP ${res.status}`);
      }
      const data = (await res.json()) as any;
      const models: any[] = Array.isArray(data?.models) ? data.models : [];
      return models
        .filter(m => m && typeof m.name === "string")
        .map(m => ({
          id: OllamaProvider.toComuModelId(m.name),
          name: m.name,
          sizeBytes: typeof m.size === "number" ? m.size : undefined,
          parameterSize: m.details?.parameter_size,
          family: m.details?.family
        }));
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Real reachability check against the local daemon. Never contacts any remote host.
   * (Named `probe` because the inherited static `testConnection` has a different signature.)
   */
  public static async probe(endpoint?: string, timeoutMs = 2000): Promise<ProviderTestResult> {
    const baseUrl = OllamaProvider.normalizeBaseUrl(endpoint);
    const startTime = Date.now();
    try {
      const models = await OllamaProvider.listModels(baseUrl, timeoutMs);
      const latencyMs = Date.now() - startTime;
      if (models.length === 0) {
        return {
          provider: "ollama",
          status: "CONNECTED",
          latencyMs,
          message: `Ollama is running at ${baseUrl} but no models are installed. Run \`ollama pull ${OllamaProvider.DEFAULT_MODEL}\`.`
        };
      }
      return {
        provider: "ollama",
        status: "CONNECTED",
        model: models[0].name,
        latencyMs,
        message: `${models.length} local model${models.length === 1 ? "" : "s"} available.`
      };
    } catch (err: any) {
      const timedOut = err?.name === "AbortError";
      return {
        provider: "ollama",
        status: timedOut ? "TIMEOUT" : "CONNECTION_ERROR",
        message: timedOut
          ? `Ollama did not respond at ${baseUrl} within ${Math.round(timeoutMs / 1000)}s.`
          : `Could not reach Ollama at ${baseUrl}. Install it from https://ollama.com and make sure \`ollama serve\` is running.`
      };
    }
  }

  public async testConnection(): Promise<ProviderTestResult> {
    return OllamaProvider.probe(this.baseUrl);
  }

  /** What a model can do and how much context it was trained for, from the native `/api/show`. */
  public static async showModel(endpoint: string | undefined, model: string, timeoutMs = 3000, signal?: AbortSignal): Promise<OllamaModelDetails> {
    const baseUrl = OllamaProvider.normalizeBaseUrl(endpoint);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const res = await fetch(`${baseUrl}/api/show`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model }),
        signal: controller.signal
      });
      if (!res.ok) throw new Error(`Ollama /api/show returned HTTP ${res.status}`);
      return parseShowResponse(await res.json());
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /** The selected model's details, asked once. A daemon too old to answer is remembered as such. */
  public async describeModel(signal?: AbortSignal): Promise<OllamaModelDetails | undefined> {
    if (this.details === undefined) {
      try {
        this.details = await OllamaProvider.showModel(this.baseUrl, this.selectedModel, 3000, signal);
      } catch {
        if (signal?.aborted) return undefined;
        this.details = null;
      }
      const details = this.details ?? undefined;
      // The profile now describes this model, not Ollama in general. The shared constant is not touched.
      this.profile = {
        ...this.profile,
        maxContextTokens: chooseContextWindow(details, this.contextLength),
        ...(details && details.capabilities.length > 0
          ? {
              supportsToolCalling: details.capabilities.includes("tools"),
              supportsVision: details.capabilities.includes("vision"),
              supportsReasoning: details.capabilities.includes("thinking")
            }
          : {})
      };
    }
    return this.details ?? undefined;
  }

  /**
   * Chat through the native `/api/chat`, which, unlike `/v1`, carries the context window.
   */
  async generate(request: ModelRequest, context?: ModelRequestContext): Promise<ModelResponse> {
    const model = request.model ? OllamaProvider.toOllamaModelName(request.model) : this.selectedModel;
    const details = await this.describeModel(context?.signal);
    const wantsTools = !!request.tools && request.tools.length > 0;

    if (wantsTools && details && details.capabilities.length > 0 && !details.capabilities.includes("tools")) {
      throw new ProviderInvalidRequestError(
        `The local model "${model}" does not support tool calling, which agent tasks need to read and change files. Choose a model with tool support (for example qwen3-coder or gpt-oss), or use Ask or Chat mode with this one.`
      );
    }

    const stream = (request as any).stream ?? this.profile.supportsStreaming;
    const options: Record<string, number> = { num_ctx: this.profile.maxContextTokens };
    if (typeof request.temperature === "number") options.temperature = request.temperature;
    if (typeof request.maxTokens === "number") options.num_predict = request.maxTokens;

    const body: Record<string, unknown> = {
      model,
      messages: toNativeMessages(request.systemPrompt, request.messages, request.prompt),
      stream,
      options
    };
    const tools = toNativeTools(request.tools);
    if (tools) body.tools = tools;

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: context?.signal
      });
    } catch (err: any) {
      if (err?.name === "AbortError" || context?.signal?.aborted) throw err;
      throw new ProviderUnavailableError(`Could not reach Ollama at ${this.baseUrl}: ${err?.message || String(err)}`);
    }

    if (!response.ok) {
      const text = (await response.text()).slice(0, 300);
      let detail = text;
      try {
        detail = JSON.parse(text)?.error ?? text;
      } catch {
        // not JSON
      }
      if (response.status === 404) {
        throw new ProviderInvalidRequestError(`The local model "${model}" is not installed. Run \`ollama pull ${model}\`. (${detail})`);
      }
      if (response.status === 400) throw new ProviderInvalidRequestError(`Ollama refused the request: ${detail}`);
      if (response.status >= 500) throw new ProviderUnavailableError(`Ollama error ${response.status}: ${detail}`);
      throw new ProviderError(`Ollama error ${response.status}: ${detail}`);
    }

    if (stream && response.body) return this.readNativeStream(response.body, context);

    const data = (await response.json()) as any;
    if (!data?.message) throw new ProviderProtocolError("Ollama returned a response without a message.");
    return this.toResponse(data.message.content ?? "", data.message.thinking ?? "", data.message.tool_calls, data);
  }

  private async readNativeStream(body: ReadableStream<Uint8Array>, context?: ModelRequestContext): Promise<ModelResponse> {
    const reader = body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let text = "";
    let thinking = "";
    const calls: any[] = [];
    let final: any = {};

    const handle = (line: string) => {
      if (!line.trim()) return;
      let chunk: any;
      try {
        chunk = JSON.parse(line);
      } catch {
        throw new ProviderProtocolError(`Ollama sent a line that is not JSON: ${line.slice(0, 120)}`);
      }
      if (chunk.error) throw new ProviderError(`Ollama: ${chunk.error}`);
      const m = chunk.message ?? {};
      if (m.content) {
        text += m.content;
        OpenAICompatibleProvider.emitDelta(context, "text", m.content);
      }
      if (m.thinking) {
        thinking += m.thinking;
        OpenAICompatibleProvider.emitDelta(context, "reasoning", m.thinking);
      }
      // Native tool calls arrive whole, not as fragments to join.
      if (Array.isArray(m.tool_calls)) calls.push(...m.tool_calls);
      if (chunk.done) final = chunk;
    };

    try {
      for (;;) {
        if (context?.signal?.aborted) throw new Error("Stream aborted by context signal");
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) handle(line);
      }
      handle(buffer + decoder.decode());
    } finally {
      reader.releaseLock();
    }
    return this.toResponse(text, thinking, calls, final);
  }

  private toResponse(content: string, thinking: string, rawCalls: any[] | undefined, final: any): ModelResponse {
    let toolCalls: ToolCall[] | undefined;
    if (Array.isArray(rawCalls) && rawCalls.length > 0) {
      // Native calls carry no id. Each gets one unique across the task, so results and the activity
      // stream can never pair a result with an earlier turn's call.
      const batch = randomUUID().slice(0, 8);
      toolCalls = rawCalls.map((tc, i) => {
        let args = tc?.function?.arguments ?? {};
        if (typeof args === "string") {
          try {
            args = JSON.parse(args);
          } catch {
            // keep the string: the executor reports a malformed call
          }
        }
        return { id: tc?.id || `call_${batch}_${i}`, name: tc?.function?.name ?? "", arguments: args };
      });
    }
    const extracted = OpenAICompatibleProvider.extractThinking(content, thinking || undefined);
    const promptTokens = Number(final?.prompt_eval_count) || 0;
    const completionTokens = Number(final?.eval_count) || 0;
    return {
      text: extracted.text,
      thinking: extracted.thinking,
      toolCalls,
      ...(final?.done_reason === "length" ? { truncated: true } : {}),
      usage: { promptTokens, completionTokens, totalTokens: promptTokens + completionTokens }
    };
  }
}
