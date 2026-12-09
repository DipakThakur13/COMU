import { isActivityGroup, type ActivityEntry, type ActivityItem } from "@comu/ui-state";
import type { Paint } from "../render.js";
import { truncate, visibleWidth, wrap } from "./text.js";

/**
 * The thread's rows as terminal lines, in the panel's vocabulary.
 *
 * What the user said opens each turn behind a bar; COMU's words follow as plain prose. Its steps
 * are a timeline: a run of consecutive steps is joined by a rail (┌ ├ └), each step's count or size
 * at the right edge, and what went wrong beneath it. A turn ends with a glyph that says how
 * (✓ done, ✗ failed, ! unverified). Rows come from @comu/ui-state exactly as the panel gets them,
 * so a group of reads is one line here as it is there, and a new kind of row appears in both at once.
 */

/** Where a row sits in a run of steps: whether a step comes before it and after it. */
export interface Place {
  after: boolean;
  before: boolean;
}

export function isStep(entry: ActivityEntry): boolean {
  if (entry.level === "outcome") return false;
  if (isActivityGroup(entry)) return true;
  return entry.category !== "USER_MESSAGE" && entry.category !== "AGENT_MESSAGE";
}

export function formatEntry(entry: ActivityEntry, width: number, paint: Paint, place: Place = { after: false, before: false }): string[] {
  const inner = Math.max(10, width - 2);
  if (!isActivityGroup(entry) && entry.category === "USER_MESSAGE") {
    const undone = (entry.details as { undone?: unknown } | undefined)?.undone;
    const lines = wrap(entry.title, inner);
    return [
      "",
      ...lines.map(line => `${paint.dim("▌")} ${paint.bold(line)}`),
      ...(undone ? [`${paint.dim("▌")} ${paint.dim("(its changes were undone)")}`] : [])
    ];
  }
  if (!isActivityGroup(entry) && entry.category === "AGENT_MESSAGE") {
    return ["", ...message(String((entry.details as { text?: string } | undefined)?.text ?? entry.shortDescription ?? ""), inner, paint)];
  }

  const tone = toneOf(entry.status, paint);
  if (entry.level === "outcome") {
    const reason = entry.shortDescription ? ` ${paint.dim("·")} ${paint.dim(entry.shortDescription)}` : "";
    return ["", truncate(`${tone(OUTCOME[entry.status] ?? "✓")} ${paint.bold(entry.title)}${reason}`, width)];
  }

  const item = isActivityGroup(entry) ? undefined : (entry as ActivityItem);
  const head = item?.verb ? `${paint.bold(item.verb)}${item.subject ? ` ${item.subject}` : ""}` : paint.bold(entry.title);
  const rail = !place.after && !place.before ? "─" : !place.after ? "┌" : place.before ? "├" : "└";
  const quiet = entry.status === "completed";
  const node = quiet ? paint.dim(rail) : tone(rail);
  const failed = entry.status === "failed" || entry.status === "warning";
  const metric = entry.metric ? firstLines(entry.metric, 1).split("\n")[0] : undefined;
  const lines = [aligned(`${node} ${head}${entry.status === "active" ? paint.dim("…") : ""}`, metric ? (failed ? paint.red(metric) : paint.dim(metric)) : "", width)];
  const note =
    failed || entry.status === "pending" || (entry.toolCategory === "Worker" && entry.status === "active")
      ? entry.shortDescription && entry.shortDescription !== entry.metric
        ? entry.shortDescription
        : undefined
      : undefined;
  if (note) {
    const continues = place.before ? paint.dim("│") : " ";
    const colour = failed ? (entry.status === "failed" ? paint.red : paint.yellow) : entry.status === "pending" ? paint.blue : paint.dim;
    for (const line of wrap(firstLines(note, 3), inner - 2)) lines.push(`${continues}   ${colour(line)}`);
  }
  return lines;
}

const OUTCOME: Record<string, string> = { completed: "✓", failed: "✗", warning: "!", pending: "?", active: "●" };

/** `left` and `right` on one line of `width`, the right flush with the edge; the left gives way. */
function aligned(left: string, right: string, width: number): string {
  if (!right) return truncate(left, width);
  const room = width - visibleWidth(right) - 2;
  if (room < Math.min(16, width / 2)) return truncate(left, width);
  const cut = truncate(left, room);
  return `${cut}${" ".repeat(Math.max(2, width - visibleWidth(cut) - visibleWidth(right)))}${right}`;
}

/** The agent's words: plain prose, wrapped and indented to the steps' text; code blocks left unwrapped. */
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
  return out.map(line => `  ${line}`);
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
