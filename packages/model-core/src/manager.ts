import { ModelProvider, ModelRequest, ModelResponse, ModelRequestContext, ModelStreamDelta } from "./index.js";
import { 
  ProviderError, 
  ProviderTimeoutError,
  ProviderUnavailableError,
  ProviderCancelledError, 
  ProviderUnknownError,
  ProviderAuthenticationError,
  ProviderAuthorizationError,
  ProviderInvalidRequestError,
  ProviderRateLimitError
} from "@comu/shared";
import { 
  ModelRequestCreatedEvent, 
  ModelRequestStartedEvent, 
  ModelRequestSucceededEvent, 
  ModelRequestFailedEvent, 
  ModelRequestTimedOutEvent, 
  ModelRequestCancelledEvent, 
  ModelRequestRetryingEvent,
  ModelTokenDeltaEvent,
  ModelStreamChannel,
  AgentEvent
} from "@comu/protocol";

export interface RequestManagerConfig {
  modelRequestTimeoutMs?: number;
  maxAttempts?: number;
  maxRetryTimeMs?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  /**
   * Stream channel for the token deltas this manager emits. "main" is the assistant's own turn;
   * a subagent's manager tags its channel so the interface never interleaves the two.
   */
  streamChannel?: ModelStreamChannel;
  subagentId?: string;
  /** Price per million tokens for cost reporting. Absent means token counts only. */
  pricePerMillionTokens?: { input: number; output: number };
}

/**
 * Attempts a 429 earns, and how it backs off: the provider's Retry-After, else 2s doubling to 30s.
 * In practice the time budget below is the stop, not the count: six attempts gave up after under a
 * minute, while a free tier that counts requests per minute was still inside the same window.
 */
export const RATE_LIMIT_ATTEMPTS = 10;
const RATE_LIMIT_BASE_DELAY_MS = 2_000;
const RATE_LIMIT_MAX_DELAY_MS = 30_000;
/** How long a request may spend waiting out rate limits in all. */
const RATE_LIMIT_RETRY_TIME_MS = 150_000;

export class ModelRequestManager {
  private config: Required<RequestManagerConfig>;

  constructor(
    private provider: ModelProvider,
    private onEvent: (event: AgentEvent) => void,
    config?: RequestManagerConfig
  ) {
    this.config = {
      modelRequestTimeoutMs: config?.modelRequestTimeoutMs ?? 120_000,
      maxAttempts: config?.maxAttempts ?? 3,
      maxRetryTimeMs: config?.maxRetryTimeMs ?? 60_000,
      retryBaseDelayMs: config?.retryBaseDelayMs ?? 500,
      retryMaxDelayMs: config?.retryMaxDelayMs ?? 8_000,
      streamChannel: config?.streamChannel ?? "main",
      subagentId: config?.subagentId ?? "",
      pricePerMillionTokens: config?.pricePerMillionTokens ?? undefined as any
    };
  }

  /** Cost for a usage report, or undefined when this model has no known price. */
  private computeCost(usage?: { promptTokens: number; completionTokens: number }): number | undefined {
    const price = this.config.pricePerMillionTokens;
    if (!price || !usage) return undefined;
    return (usage.promptTokens * price.input + usage.completionTokens * price.output) / 1_000_000;
  }

  /**
   * Builds the per-attempt delta emitter. Indices are monotonic per (requestId, kind) so a
   * consumer can detect a dropped delta; a retry starts a fresh request context but keeps the
   * requestId, so the index continues rather than restarting.
   */
  private makeDeltaEmitter(taskId: string, runId: string, requestId: string, counters: Map<string, number>) {
    return (delta: ModelStreamDelta) => {
      if (!delta || !delta.text) return;
      const kind = delta.kind === "reasoning" ? "reasoning" : "text";
      const index = counters.get(kind) ?? 0;
      counters.set(kind, index + 1);
      this.onEvent({
        type: "model.token_delta",
        eventId: `evt-${Date.now()}-${requestId}-${kind}-${index}`,
        taskId,
        timestamp: new Date().toISOString(),
        requestId,
        runId,
        channel: this.config.streamChannel,
        subagentId: this.config.subagentId || undefined,
        kind,
        delta: delta.text,
        index
      } as ModelTokenDeltaEvent);
    };
  }

  private isRetryable(error: any): boolean {
    if (error instanceof ProviderAuthenticationError) return false;
    if (error instanceof ProviderAuthorizationError) return false;
    if (error instanceof ProviderInvalidRequestError) return false;
    if (error instanceof ProviderCancelledError) return false;
    if (error?.name === "AbortError") return false;
    // Everything else is retryable, but not all of it is worth the same number of attempts.
    return true;
  }

  /**
   * How many attempts a particular failure deserves.
   *
   * A blanket retry count spends the same budget on every failure, and two of them do not earn it.
   *
   * A timeout gets two attempts. It used to get one, when the window ran from the start of the
   * request: a request that had not finished in one window would not finish in the next, and three
   * windows did not fit a five-minute task. The window now measures silence (see execute), so a
   * timeout means the provider went quiet, usually a busy shared endpoint holding the request in a
   * queue, which a second attempt often gets past; and a task has thirty minutes.
   *
   * A gateway error gets two. 502, 503 and 504 are the provider's front door giving up rather than
   * the model refusing, so one retry is worth having; but they correlate with large requests, so a
   * request that provoked one tends to provoke it again and a third attempt is usually just more
   * waiting. The rate is worth watching on its own: it should fall once prompts get smaller.
   */
  private maxAttemptsFor(error: unknown): number {
    if (error instanceof ProviderTimeoutError) return Math.min(2, this.config.maxAttempts);
    // A rate limit is the provider saying "not yet", not "no": it earns patience (decision 0011).
    if (error instanceof ProviderRateLimitError) return Math.max(this.config.maxAttempts, RATE_LIMIT_ATTEMPTS);
    if (error instanceof ProviderUnavailableError) return Math.min(2, this.config.maxAttempts);
    return this.config.maxAttempts;
  }

  private async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        return reject(new ProviderCancelledError("Request cancelled during backoff"));
      }
      const timer = setTimeout(resolve, ms);
      if (signal) {
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new ProviderCancelledError("Request cancelled during backoff"));
        }, { once: true });
      }
    });
  }

  private sanitizeError(error: any): string {
    const message = error?.message || String(error);
    // Best-effort sanitization of common credential patterns
    return message
      .replace(/Bearer\s+[A-Za-z0-9\-\._~+\/]+=*/g, "Bearer [REDACTED]")
      .replace(/key=[A-Za-z0-9\-\._~+\/]+=*/gi, "key=[REDACTED]")
      .replace(/token=[A-Za-z0-9\-\._~+\/]+=*/gi, "token=[REDACTED]");
  }

  public async execute(
    taskId: string, 
    runId: string, 
    request: ModelRequest, 
    parentSignal?: AbortSignal
  ): Promise<ModelResponse> {
    const requestId = `req-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    const startTime = Date.now();
    // Time spent receiving answers, across attempts: not counted against the retry budget.
    let receivingMs = 0;
    const deltaCounters = new Map<string, number>();
    const emitDelta = this.makeDeltaEmitter(taskId, runId, requestId, deltaCounters);
    let attempt = 1;

    this.onEvent({
      type: "model_request.created",
      eventId: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      taskId,
      timestamp: new Date().toISOString(),
      requestId,
      runId,
      attempt
    } as ModelRequestCreatedEvent);

    // Bounded by what each failure earns (maxAttemptsFor), which can exceed the default for a rate limit.
    while (attempt <= Math.max(this.config.maxAttempts, RATE_LIMIT_ATTEMPTS)) {
      if (parentSignal?.aborted) {
        const err = new ProviderCancelledError("Request cancelled before start");
        this.emitCancelled(taskId, runId, requestId, attempt);
        throw err;
      }

      this.onEvent({
        type: "model_request.started",
        eventId: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        taskId,
        timestamp: new Date().toISOString(),
        requestId,
        runId,
        attempt
      } as ModelRequestStartedEvent);

      const attemptStartTime = Date.now();
      // When this attempt last received something: time spent receiving an answer is not waiting.
      let lastReceivedAt: number | undefined;
      const controller = new AbortController();
      let timer: NodeJS.Timeout | undefined;

      const onParentAbort = () => controller.abort();
      if (parentSignal) {
        parentSignal.addEventListener("abort", onParentAbort);
      }

      /*
       * The timeout measures silence, not length: every streamed delta starts it again. A model that
       * thinks for three minutes while streaming is working; one that has sent nothing for the whole
       * window is stuck, or still queued at a busy provider. Measured from the start, a long healthy
       * answer was cut off exactly like a dead connection.
       */
      let failTimeout: (error: Error) => void = () => {};
      const timeoutPromise = new Promise<never>((_, reject) => {
        failTimeout = reject;
      });
      const armTimeout = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          controller.abort();
          failTimeout(new ProviderTimeoutError(`Provider request timed out after ${this.config.modelRequestTimeoutMs}ms with nothing received`));
        }, this.config.modelRequestTimeoutMs);
      };

      const context: ModelRequestContext = {
        requestId,
        taskId,
        runId,
        timeoutMs: this.config.modelRequestTimeoutMs,
        signal: controller.signal,
        attempt,
        maxAttempts: this.config.maxAttempts,
        startedAt: attemptStartTime,
        onDelta: delta => {
          lastReceivedAt = Date.now();
          armTimeout();
          emitDelta(delta);
        }
      };

      try {
        armTimeout();

        const generatePromise = this.provider.generate(request, context);
        const response = await Promise.race([generatePromise, timeoutPromise]);

        const latencyMs = Date.now() - attemptStartTime;
        // What did not stream is carried here instead, once, so a reply is shown however it came.
        const unstreamed = {
          text: !deltaCounters.get("text") && typeof response.text === "string" && response.text.trim() ? response.text : undefined,
          reasoning: !deltaCounters.get("reasoning") && typeof response.thinking === "string" && response.thinking.trim() ? response.thinking : undefined
        };
        this.onEvent({
          ...(unstreamed.text || unstreamed.reasoning
            ? {
                ...(unstreamed.text ? { text: unstreamed.text } : {}),
                ...(unstreamed.reasoning ? { reasoning: unstreamed.reasoning } : {}),
                channel: this.config.streamChannel,
                ...(this.config.subagentId ? { subagentId: this.config.subagentId } : {})
              }
            : {}),
          type: "model_request.succeeded",
          eventId: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          taskId,
          timestamp: new Date().toISOString(),
          requestId,
          runId,
          attempt,
          latencyMs,
          usage: response.usage,
          costUsd: this.computeCost(response.usage),
          model: (this.provider as { selectedModel?: string }).selectedModel
        } as ModelRequestSucceededEvent);

        return response;

      } catch (error: any) {
        const isTimeout = error instanceof ProviderTimeoutError;
        const isAbort = error.name === "AbortError" || parentSignal?.aborted;
        /*
         * The retry budget counts waiting, not answering. A stream cut off ("terminated") after two
         * minutes of a healthy answer used to have spent the whole 60-second budget, so it was never
         * tried again and the task failed (the blind py-args, round 2). The time an attempt spent
         * receiving is taken off, as the timeout already measures silence and not length.
         */
        if (lastReceivedAt !== undefined) receivingMs += lastReceivedAt - attemptStartTime;
        const elapsedTotal = Date.now() - startTime - receivingMs;
        
        let sanitizedMessage = this.sanitizeError(error);

        if (isAbort) {
          this.emitCancelled(taskId, runId, requestId, attempt);
          throw new ProviderCancelledError(sanitizedMessage);
        }

        if (isTimeout) {
          this.onEvent({
            type: "model_request.timed_out",
            eventId: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            taskId,
            timestamp: new Date().toISOString(),
            requestId,
            runId,
            attempt,
            timeoutMs: this.config.modelRequestTimeoutMs
          } as ModelRequestTimedOutEvent);
        } else {
          this.onEvent({
            type: "model_request.failed",
            eventId: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            taskId,
            timestamp: new Date().toISOString(),
            requestId,
            runId,
            attempt,
            error: sanitizedMessage
          } as ModelRequestFailedEvent);
        }

        const retryable = this.isRetryable(error);
        if (!retryable || attempt >= this.maxAttemptsFor(error)) {
          if (!retryable && !isTimeout && !(error instanceof ProviderError)) {
            throw new ProviderUnknownError(sanitizedMessage);
          }
          throw error;
        }

        // Calculate backoff. A rate limit waits as long as the provider asked, or backs off from 2s to
        // 30s; free tiers limit per minute, and half a second then one second used to give up inside
        // the same window.
        const rateLimited = error instanceof ProviderRateLimitError;
        const delay = rateLimited
          ? Math.min(RATE_LIMIT_MAX_DELAY_MS, error.retryAfterMs ?? RATE_LIMIT_BASE_DELAY_MS * Math.pow(2, attempt - 1))
          : Math.min(this.config.retryMaxDelayMs, this.config.retryBaseDelayMs * Math.pow(2, attempt - 1));
        // Add jitter +/- 10%
        const jitter = delay * 0.1 * (Math.random() * 2 - 1);
        const finalDelay = Math.round(delay + jitter);

        if (elapsedTotal + finalDelay > (rateLimited ? Math.max(this.config.maxRetryTimeMs, RATE_LIMIT_RETRY_TIME_MS) : this.config.maxRetryTimeMs)) {
          throw error; // Exceeded retry budget
        }

        this.onEvent({
          type: "model_request.retrying",
          eventId: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
          taskId,
          timestamp: new Date().toISOString(),
          requestId,
          runId,
          attempt,
          delayMs: finalDelay,
          nextAttempt: attempt + 1
        } as ModelRequestRetryingEvent);

        try {
          await this.sleep(finalDelay, parentSignal);
        } catch (sleepErr) {
          if (sleepErr instanceof ProviderCancelledError) {
            this.emitCancelled(taskId, runId, requestId, attempt);
            throw sleepErr;
          }
          throw sleepErr;
        }

        attempt++;
      } finally {
        if (timer) clearTimeout(timer);
        if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort);
      }
    }

    throw new ProviderUnknownError("Max attempts reached unexpectedly");
  }

  private emitCancelled(taskId: string, runId: string, requestId: string, attempt: number) {
    this.onEvent({
      type: "model_request.cancelled",
      eventId: `evt-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      taskId,
      timestamp: new Date().toISOString(),
      requestId,
      runId,
      attempt
    } as ModelRequestCancelledEvent);
  }
}
