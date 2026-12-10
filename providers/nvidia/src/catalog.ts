import { ModelProfile } from "@comu/model-core";
import { UnsupportedModelError } from "@comu/shared";

export const NVIDIA_MODELS: ModelProfile[] = [
  {
    id: "deepseek-ai/deepseek-v4-pro-0813",
    providerId: "nvidia",
    name: "DeepSeek V4 Pro 0813",
    displayName: "DeepSeek V4 Pro 0813",
    capabilities: {
      toolCalling: true,
      streaming: false,
      reasoning: true,
      vision: false,
      structuredOutput: true,
      maxContextTokens: 128000,
      chat: true,
      coding: true
    },
    performanceTier: "deep",
    defaults: {
      temperature: 1,
      topP: 0.95,
      maxTokens: 16384,
      seed: 42,
      stream: false
    },
    modelSpecificOptions: {
      chatTemplateKwargs: { thinking: false }
    }
  },
  {
    id: "nvidia/nemotron-3.5-lightning-30b-a3b",
    providerId: "nvidia",
    name: "Nemotron 3.5 Lightning 30B-A3B",
    displayName: "Nemotron 3.5 Lightning 30B-A3B",
    capabilities: {
      toolCalling: true,
      streaming: true,
      reasoning: true,
      vision: false,
      structuredOutput: true,
      maxContextTokens: 128000,
      chat: true,
      coding: true
    },
    performanceTier: "fast",
    // 0.6, the vendor's setting for tool calling on this family (1.0 is for single-answer
    // reasoning). At 1.0 on the benchmark, replies of 7,000 to 14,600 tokens took up to three and a
    // half minutes and js-lru ran out of time; B0 recorded repetition collapse at 1.0 too. Thinking
    // stays on: with it off the model answers a multi-step question in a third of a second, wrongly.
    // The reasoning budget does not cut thinking short on this API: past it, the model goes on
    // reasoning in its answer.
    // 8,192 output tokens, as the reference loop on the benchmark uses. Over seven runs of COMU at
    // 16,384, 32 answers went past 8,192: 13 reasoned to the limit and came back with nothing, 15
    // reasoned 8,000 to 16,000 tokens before a call of a few lines, and 4 wrote a large file. The
    // tokens past 8,192 came to about 2,000 seconds at this endpoint's 90 a second, most of it in the
    // tasks that ran out of time. Cut off, an answer is asked again for its step with short
    // reasoning (TRUNCATED_NOTE), and a file too big for one call is written in parts.
    defaults: {
      temperature: 0.6,
      topP: 0.95,
      maxTokens: 8192,
      stream: true
    },
    modelSpecificOptions: {
      reasoningBudget: 8192,
      chatTemplateKwargs: { enable_thinking: true }
    }
  },
  {
    id: "moonshotai/kimi-k3",
    providerId: "nvidia",
    name: "Kimi K3",
    displayName: "Kimi K3",
    capabilities: {
      toolCalling: true,
      streaming: true,
      reasoning: true,
      vision: true,
      structuredOutput: true,
      maxContextTokens: 128000,
      chat: true,
      coding: true,
      multimodal: true
    },
    performanceTier: "deep",
    defaults: {
      temperature: 1,
      maxTokens: 16384,
      seed: 0,
      stream: true
    },
    modelSpecificOptions: {
      reasoningEffort: "max"
    }
  },
  {
    id: "deepseek-ai/deepseek-v4-flash-0731",
    providerId: "nvidia",
    name: "DeepSeek V4 Flash 0731",
    displayName: "DeepSeek V4 Flash 0731",
    capabilities: {
      toolCalling: true,
      streaming: false,
      reasoning: true,
      vision: false,
      structuredOutput: true,
      maxContextTokens: 128000,
      chat: true,
      coding: true
    },
    performanceTier: "fast",
    defaults: {
      temperature: 1,
      topP: 0.95,
      maxTokens: 16384,
      stream: false
    },
    modelSpecificOptions: {
      chatTemplateKwargs: { thinking: true, reasoning_effort: "high" }
    }
  },
  {
    id: "poolside/laguna-xs-2.1",
    providerId: "nvidia",
    name: "Laguna XS 2.1",
    displayName: "Laguna XS 2.1",
    capabilities: {
      toolCalling: true,
      streaming: false,
      reasoning: true,
      vision: false,
      structuredOutput: true,
      maxContextTokens: 32768,
      chat: true,
      coding: true
    },
    performanceTier: "balanced",
    defaults: {
      temperature: 1,
      topP: 0.95,
      maxTokens: 8192,
      stream: false
    }
  },
  {
    id: "meta/muse-glimmer-30b",
    providerId: "nvidia",
    name: "Muse Glimmer 30B",
    displayName: "Muse Glimmer 30B",
    capabilities: {
      toolCalling: false,
      streaming: false,
      reasoning: true,
      vision: true,
      structuredOutput: false,
      maxContextTokens: 128000,
      chat: true,
      coding: false,
      multimodal: true
    },
    performanceTier: "balanced",
    defaults: {
      temperature: 1,
      topP: 0.95,
      maxTokens: 8192,
      stream: false
    }
  },
  // Legacy models
  {
    id: "nvidia/nemotron-3-ultra-550b-a55b",
    providerId: "nvidia",
    name: "Nemotron 3 Ultra",
    displayName: "Nemotron 3 Ultra",
    capabilities: {
      toolCalling: true,
      streaming: true,
      reasoning: true,
      vision: false,
      structuredOutput: true,
      maxContextTokens: 128000,
      chat: true,
      coding: true
    },
    performanceTier: "deep",
    defaults: {
      temperature: 0.1,
      maxTokens: 1024,
      stream: true
    },
    modelSpecificOptions: {
      chatTemplateKwargs: { enable_thinking: true }
    }
  },
  {
    id: "nvidia/nemotron-4-340b-instruct",
    providerId: "nvidia",
    name: "Nemotron 4 340B Instruct",
    displayName: "Nemotron 4 340B Instruct",
    capabilities: {
      toolCalling: true,
      streaming: true,
      reasoning: true,
      vision: false,
      structuredOutput: true,
      maxContextTokens: 128000,
      chat: true,
      coding: true
    },
    performanceTier: "balanced",
    defaults: {
      temperature: 0.1,
      maxTokens: 1024,
      stream: true
    },
    modelSpecificOptions: {
      chatTemplateKwargs: { enable_thinking: true }
    }
  }
];

export class NvidiaModelCatalog {
  private static models = new Map<string, ModelProfile>(
    NVIDIA_MODELS.map(m => [m.id, m])
  );

  public static get(modelId: string): ModelProfile {
    const profile = this.models.get(modelId);
    if (!profile) {
      throw new UnsupportedModelError(`Model ${modelId} is not supported by the NVIDIA provider.`);
    }
    return profile;
  }

  public static list(): ModelProfile[] {
    return Array.from(this.models.values());
  }

  public static has(modelId: string): boolean {
    return this.models.has(modelId);
  }

  public static getDefault(): ModelProfile {
    return this.get("nvidia/nemotron-3.5-lightning-30b-a3b");
  }
}
