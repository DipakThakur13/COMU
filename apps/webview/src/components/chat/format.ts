import type { SessionState } from "@comu/ui-state";

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? `${minutes}m ${String(seconds).padStart(2, "0")}s` : `${seconds}s`;
}

export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 100_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

/**
 * What the latest turn took, for the end of its closing line: how long, how many tokens, and what
 * it cost when every model in it has a published price. Nothing is shown that is not known.
 */
export function turnFacts(session: Pick<SessionState, "status" | "usage" | "timing">): string | undefined {
  if (session.status === "running" || session.status === "cancelling" || session.status === "idle") return undefined;
  const facts: string[] = [];
  const { startedAt, endedAt, waitingMs } = session.timing;
  if (startedAt && endedAt && endedAt >= startedAt) facts.push(formatElapsed(endedAt - startedAt - (waitingMs || 0)));
  if (session.usage.totalTokens > 0) facts.push(`${formatTokens(session.usage.totalTokens)} tokens`);
  if (session.usage.costKnown && typeof session.usage.costUsd === "number" && session.usage.costUsd > 0) facts.push(`$${session.usage.costUsd.toFixed(4)}`);
  return facts.length > 0 ? facts.join(" · ") : undefined;
}
