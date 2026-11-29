import type { ReportedDiagnostic } from "@comu/protocol";

/**
 * What the editor says about a file just after COMU changed it, in words for the model.
 *
 * Without this the model learnt that an edit broke the build only when verification ran at the end
 * of the task, by which point it had moved on and made five more changes on top. OpenCode's V1 fed
 * language-server errors back after each edit and its V2 dropped it; COMU runs inside the editor,
 * so it can ask the language services the person is already running.
 *
 * Each problem is marked as introduced or already there. A model handed a file's twenty existing
 * warnings as if they were its fault goes and "fixes" code nobody asked it to touch. Problems are
 * matched by what they say, not where: an edit moves line numbers, it does not change messages.
 */

export interface DiagnosticWithOrigin extends ReportedDiagnostic {
  introduced: boolean;
}

/** Listed at most, introduced errors first. The counts always cover all of them. */
export const MAX_LISTED_DIAGNOSTICS = 15;

const keyOf = (d: ReportedDiagnostic) => [d.severity, d.source ?? "", d.code ?? "", d.message.trim()].join("\u0000");

/**
 * The problems after a change, each marked introduced unless an identical one was there before.
 * With nothing known about before, every problem counts as introduced: the cautious reading.
 */
export function compareDiagnostics(before: ReportedDiagnostic[] | undefined, after: ReportedDiagnostic[]): DiagnosticWithOrigin[] {
  const remaining = new Map<string, number>();
  for (const d of before ?? []) remaining.set(keyOf(d), (remaining.get(keyOf(d)) ?? 0) + 1);
  const known = before !== undefined;
  return after.map(d => {
    const key = keyOf(d);
    const left = remaining.get(key) ?? 0;
    if (known && left > 0) {
      remaining.set(key, left - 1);
      return { ...d, introduced: false };
    }
    return { ...d, introduced: true };
  });
}

/** Introduced before existing, errors before warnings, then in file order. */
export function orderForReading(items: DiagnosticWithOrigin[]): DiagnosticWithOrigin[] {
  return [...items].sort(
    (a, b) =>
      Number(b.introduced) - Number(a.introduced) ||
      (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1) ||
      a.line - b.line ||
      a.column - b.column
  );
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** The note appended to the tool result the model reads. */
export function describeDiagnostics(path: string, items: DiagnosticWithOrigin[]): string {
  if (items.length === 0) return `VS Code reports no problems in ${path} after this change.`;

  const introduced = items.filter(d => d.introduced).length;
  const errors = items.filter(d => d.severity === "error").length;
  const warnings = items.length - errors;
  const counts = [errors ? plural(errors, "error") : "", warnings ? plural(warnings, "warning") : ""].filter(Boolean).join(" and ");
  const lines = [
    `VS Code reports ${counts} in ${path} after this change${introduced < items.length ? `, ${introduced} of them new` : ""}:`
  ];
  const listed = orderForReading(items).slice(0, MAX_LISTED_DIAGNOSTICS);
  for (const d of listed) {
    const origin = d.source ? `${d.source}${d.code ? `(${d.code})` : ""}` : d.code ?? "";
    lines.push(`- ${d.severity}, line ${d.line}:${d.column}${origin ? `, ${origin}` : ""}: ${d.message.trim()}${d.introduced ? "" : " (already there before this change)"}`);
  }
  if (items.length > listed.length) lines.push(`- and ${items.length - listed.length} more.`);
  lines.push(
    introduced > 0
      ? "Fix the problems this change introduced before you finish. Leave the ones that were already there unless the task is about them."
      : "None of these is new: they were there before this change."
  );
  return lines.join("\n");
}
