import { isActivityGroup, type ActivityEntry, type ActivityItem } from "@comu/ui-state";
import type { Paint } from "../render.js";
import { truncate, wrap } from "./text.js";

/**
 * The thread's rows as terminal lines, in the panel's vocabulary.
 *
 * What the user said opens each turn behind a ">"; the agent's words follow, led by a dot; each
 * tool call is a dot-led line with its result beneath an elbow; an outcome closes the turn. Rows
 * come from @comu/ui-state exactly as the panel gets them, so a group of reads is one line here as
 * it is there, and a new kind of row appears in both at once.
 */

const DOT = "●";

export function formatEntry(entry: ActivityEntry, width: number, paint: Paint): string[] {
  const inner = Math.max(10, width - 2);
  if (!isActivityGroup(entry) && entry.category === "USER_MESSAGE") {
    const undone = (entry.details as { undone?: unknown } | undefined)?.undone;
    const lines = wrap(entry.title, inner);
    return [
      "",
      ...lines.map((line, i) => `${i === 0 ? paint.dim(">") : " "} ${paint.bold(line)}`),
      ...(undone ? [`  ${paint.dim("(its changes were undone)")}`] : [])
    ];
  }
  if (!isActivityGroup(entry) && entry.category === "AGENT_MESSAGE") {
    return ["", ...message(String((entry.details as { text?: string } | undefined)?.text ?? entry.shortDescription ?? ""), inner, paint)];
  }

  const tone = toneOf(entry.status, paint);
  if (entry.level === "outcome") {
    const reason = entry.shortDescription ? ` ${paint.dim("·")} ${entry.shortDescription}` : "";
    return ["", truncate(`${tone(DOT)} ${paint.bold(entry.title)}${reason}`, width)];
  }

  const item = isActivityGroup(entry) ? undefined : (entry as ActivityItem);
  const head = item?.verb ? `${paint.bold(item.verb)}${item.subject ? ` ${item.subject}` : ""}` : paint.bold(entry.title);
  const lines = [truncate(`${tone(DOT)} ${head}`, width)];
  const failed = entry.status === "failed" || entry.status === "warning";
  const result = entry.metric ?? (failed ? entry.shortDescription : undefined) ?? (entry.toolCategory === "Worker" && entry.status === "active" ? entry.shortDescription : undefined);
  if (result) {
    const [first, ...rest] = wrap(firstLines(result, 3), inner - 2);
    lines.push(`  ${paint.dim("└")} ${failed ? paint.red(first) : paint.dim(first)}`);
    for (const line of rest) lines.push(`    ${failed ? paint.red(line) : paint.dim(line)}`);
  }
  return lines;
}

/** The agent's words: wrapped, code blocks dimmed and left unwrapped, the first line led by a dot. */
export function message(text: string, width: number, paint: Paint): string[] {
  const out: string[] = [];
  let inCode = false;
  for (const raw of text.trim().split("\n")) {
    if (/^\s*```/.test(raw)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      out.push(paint.cyan(truncate(raw, width)));
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(raw);
    if (heading) {
      for (const line of wrap(heading[1], width)) out.push(paint.bold(line));
      continue;
    }
    for (const line of wrap(raw, width)) out.push(line);
  }
  return out.map((line, i) => `${i === 0 ? paint.signal(DOT) : " "} ${line}`);
}

function firstLines(text: string, count: number): string {
  const lines = text.split("\n");
  return lines.length > count ? `${lines.slice(0, count).join("\n")}\n…` : text;
}

function toneOf(status: string, paint: Paint): (s: string) => string {
  switch (status) {
    case "failed":
      return paint.red;
    case "warning":
      return paint.yellow;
    case "active":
      return paint.signal;
    case "pending":
      return paint.blue;
    default:
      return paint.green;
  }
}
