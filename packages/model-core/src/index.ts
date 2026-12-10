export interface ModelCapabilities {
  toolCalling: boolean;
  streaming: boolean;
  reasoning: boolean;
  vision: boolean;
  structuredOutput: boolean;
  maxContextTokens: number;
  chat?: boolean;
  coding?: boolean;
  multimodal?: boolean;
  longContext?: boolean;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: any;
}

export interface ModelMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ModelContentPart[];
  toolCalls?: ToolCall[];
  toolCallId?: string; // For tool results
}

export type ModelContentPart = 
  | { type: "text"; text: string }
  | { type: "image_url"; imageUrl: string };

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: any;
}

export interface ModelRequest {
  prompt: string; // Legacy fallback or single-turn prompt
  systemPrompt?: string;
  messages?: ModelMessage[];
  temperature?: number;
  maxTokens?: number;
  tools?: ToolDefinition[];
  model?: string;
  /**
   * false asks a reasoning model to answer without thinking first, where the provider can switch
   * it off; providers that cannot ignore it. For a request whose answer needs no working out, where
   * a small model's reasoning runs to the output limit and leaves no answer.
   */
  thinking?: boolean;
}

export interface ModelResponse {
  text: string;
  thinking?: string;
  toolCalls?: ToolCall[];
  /** The provider stopped it at the output limit (finish_reason "length"), not the model. */
  truncated?: boolean;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
}

/** A chunk of generated text handed to the caller as the provider reads it off the wire. */
export interface ModelStreamDelta {
  kind: "text" | "reasoning";
  text: string;
}

export interface ModelRequestContext {
  requestId: string;
  taskId: string;
  runId: string;
  timeoutMs: number;
  signal: AbortSignal;
  attempt: number;
  maxAttempts: number;
  startedAt: number;
  /**
   * Called by streaming providers for each chunk. Must never throw into the read loop: providers
   * wrap the call, so a failing consumer cannot corrupt the response being accumulated.
   */
  onDelta?: (delta: ModelStreamDelta) => void;
}

export interface ModelProvider {
  id: string;
  name: string;
  getCapabilities(): ModelCapabilities;
  generate(request: ModelRequest, context?: ModelRequestContext): Promise<ModelResponse>;
}

export interface ModelDefaults {
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  seed?: number;
  stream?: boolean;
}

export interface ModelSpecificOptions {
  reasoningBudget?: number;
  reasoningEffort?: string;
  chatTemplateKwargs?: Record<string, unknown>;
}

export interface ModelProfile {
  id: string;
  providerId: string;
  name: string;
  displayName: string;
  description?: string;
  capabilities: ModelCapabilities;
  performanceTier: "fast" | "balanced" | "deep";
  defaults: ModelDefaults;
  modelSpecificOptions?: ModelSpecificOptions;
}

export interface ModelRouter {
  selectModel(task: any, availableModels: ModelProfile[]): Promise<ModelProfile>;
}

export * from "./manager.js";
export * from "./http_errors.js";
export * from "./capabilities.js";
export * from "./profiles/astra.js";
export * from "./profiles/ollama.js";
export * from "./sanitizer.js";
export * from "./openai_provider.js";
export * from "./ollama_provider.js";
export * from "./ollama_native.js";
