export class BaseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = this.constructor.name;
    Error.captureStackTrace(this, this.constructor);
  }
}

export class ModelError extends BaseError {}
export class ProviderError extends BaseError {}

// Batch 5 Canonical Provider Errors
export class ProviderConnectionError extends ProviderError {}
export class ProviderTimeoutError extends ProviderError {}
/** 429. `retryAfterMs`: how long the provider asked to wait, when it said (Retry-After). */
export class ProviderRateLimitError extends ProviderError {
  constructor(message: string, public readonly retryAfterMs?: number) {
    super(message);
  }
}
export class ProviderAuthenticationError extends ProviderError {}
export class ProviderAuthorizationError extends ProviderError {}
export class ProviderInvalidRequestError extends ProviderError {}
export class ProviderUnavailableError extends ProviderError {}
export class ProviderProtocolError extends ProviderError {}
export class ProviderCancelledError extends ProviderError {}
export class ProviderUnknownError extends ProviderError {}
export class UnsupportedModelError extends ProviderError {}

/**
 * The provider no longer serves the model (HTTP 410 Gone, or a 404 that names the model). Not
 * worth retrying: no attempt brings a retired model back, and the person has to choose another.
 */
export class ModelUnavailableError extends ProviderInvalidRequestError {
  constructor(
    message: string,
    readonly providerId: string,
    readonly modelId: string,
    readonly status: number
  ) {
    super(message);
  }
}

export class ToolError extends BaseError {}
export class PermissionError extends BaseError {}
export class WorkspaceError extends BaseError {}
export class ProtocolError extends BaseError {}
export class TimeoutError extends BaseError {}
export class TaskCancelledError extends BaseError {}
