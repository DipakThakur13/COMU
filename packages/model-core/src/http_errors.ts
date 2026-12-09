import {
  ModelUnavailableError,
  ProviderAuthenticationError,
  ProviderError,
  ProviderInvalidRequestError,
  ProviderRateLimitError,
  ProviderUnavailableError
} from "@comu/shared";

/**
 * A provider's refusal as a person reads it.
 *
 * Providers answer errors with JSON: a problem document (`{"title":"Gone","detail":"The model …"}`),
 * an OpenAI-style `{"error":{"message":…}}`, or plain text. Showing the first hundred characters of
 * that cut the sentence off mid-JSON. This takes the sentence out of it.
 */
export function providerErrorText(body: string): { title?: string; detail: string } {
  const text = (body ?? "").trim();
  try {
    const parsed = JSON.parse(text);
    const error = parsed?.error;
    const detail =
      (typeof parsed?.detail === "string" && parsed.detail) ||
      (typeof error?.message === "string" && error.message) ||
      (typeof error === "string" && error) ||
      (typeof parsed?.message === "string" && parsed.message) ||
      (typeof parsed?.title === "string" && parsed.title) ||
      "";
    const title = typeof parsed?.title === "string" && parsed.title !== detail ? parsed.title : undefined;
    if (detail) return { ...(title ? { title } : {}), detail: oneLine(detail) };
  } catch {
    // not JSON: the text itself
  }
  return { detail: oneLine(text) || "no reason given" };
}

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 300 ? `${flat.slice(0, 297)}…` : flat;
}

/** Models a provider has said it no longer serves, for the rest of this process. */
const retired = new Map<string, Set<string>>();

export function markModelUnavailable(providerId: string, modelId: string): void {
  if (!retired.has(providerId)) retired.set(providerId, new Set());
  retired.get(providerId)!.add(modelId);
}

export function isModelUnavailable(providerId: string, modelId: string): boolean {
  return retired.get(providerId)?.has(modelId) ?? false;
}

/** For tests. */
export function clearUnavailableModels(): void {
  retired.clear();
}

/**
 * The error for an HTTP refusal, typed by what can be done about it, worded with what the provider
 * said. `redact` removes the key from anything echoed back.
 */
export function providerHttpError(options: {
  providerName: string;
  providerId: string;
  status: number;
  body: string;
  modelId?: string;
  redact?: (text: string) => string;
  /** The Retry-After header, when the provider sent one. */
  retryAfter?: string | null;
}): Error {
  const { providerName, providerId, status, modelId } = options;
  const redact = options.redact ?? ((t: string) => t);
  const { title, detail } = providerErrorText(redact(options.body));
  const said = `${detail}${/[.!?…]$/.test(detail) ? "" : "."}`;
  const code = `${status}${title ? ` ${title}` : ""}`;

  // Gone, or not found and the provider says it is the model: the model, not the request, is the problem.
  if (modelId && (status === 410 || (status === 404 && /model/i.test(detail)))) {
    markModelUnavailable(providerId, modelId);
    return new ModelUnavailableError(
      `${providerName} no longer serves ${modelId} (${code}): ${said} Choose another model.`,
      providerId,
      modelId,
      status
    );
  }
  const message = `${providerName} refused the request (${code}): ${said}`;
  if (status === 401 || status === 403) return new ProviderAuthenticationError(`${message} Check the API key.`);
  if (status === 429) return new ProviderRateLimitError(message, retryAfterMs(options.retryAfter));
  if (status === 400 || status === 422) return new ProviderInvalidRequestError(message);
  // The provider's front door gave up rather than the model refusing. Worth one retry, and worth
  // counting separately: these correlate with large requests.
  if (status === 502 || status === 503 || status === 504) return new ProviderUnavailableError(message);
  return new ProviderError(message);
}

/** Retry-After as milliseconds: seconds, or an HTTP date. Undefined when absent or unreadable. */
export function retryAfterMs(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}
