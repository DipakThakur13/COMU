import { threadEntries, type SessionState } from "@comu/ui-state";
import type { Paint } from "../render.js";
import type { Editor } from "./editor.js";
import { fit, truncate, visibleWidth, wrap } from "./text.js";
import { formatEntry, isStep, message } from "./transcript.js";

/**
 * One screen of the full-screen interface, from what there is to show. Pure: the same view, width
 * and height always give the same lines, exactly `height` of them, none wider than `width`.
 *
 *   comu · gpt-4o · agent · ask before edits · sandboxed · ~/repo       header
 *   ▌ fix the failing test                                              the thread, scrolled
 *   ┌ Read login.ts                                    120 lines          to its end unless the
 *   └ Edited login.ts                                     +3 −1          person scrolled up
 *   ● Thinking… (12s · esc to stop)                                     the live line
 *   ╭──────────────────────────────────────────────────────╮
 *   │ > next message█                                       │           the prompt box, or a
 *   ╰──────────────────────────────────────────────────────╯           choice when the task asks
 *   enter send · shift+tab autonomy · /help                              hints
 */

export interface Choice {
  /** What is being asked, and what it is about (a diff, a command line), already as lines. */
  question: string[];
  options: Array<{ label: string }>;
  selected: number;
  /** The first question line shown, when the question is longer than the room for it. */
  offset?: number;
}

export interface TuiView {
  state: SessionState;
  /** Facts for the header: model, mode, autonomy, sandbox, folder. */
  header: string[];
  editor: Editor;
  /** COMU's own lines, under the thread: help, /mcp, errors. Cleared with the next message. */
  notices: string[];
  /** A question to answer with a choice, instead of the prompt box. */
  choice?: Choice;
  /** Lines scrolled up from the end of the thread; 0 follows it. */
  scroll: number;
  /** Shown in the hints line, such as "Press Ctrl-C again to quit". */
  hint?: string;
  now: number;
}

export interface Rendered {
  lines: string[];
  /** Where the cursor should sit, 0-based, or undefined to hide it. */
  cursor?: { row: number; column: number };
  /** How far up the thread can scroll from its end, for clamping. */
  maxScroll: number;
}

export function renderScreen(view: TuiView, width: number, height: number, paint: Paint): Rendered {
  const w = Math.max(20, width);
  const h = Math.max(8, height);

  const header = [truncate(`${paint.signal("comu")} ${paint.dim(view.header.join(" · "))}`, w), paint.dim("─".repeat(w))];

  // The bottom: the live line, then the choice or the prompt box, then the hints.
  const live = liveLine(view, w, paint);
  const bottom: string[] = [];
  let cursor: { row: number; column: number } | undefined;
  if (view.choice) {
    // Most of the screen: what is asked about (a diff) matters more now than the thread above.
    bottom.push(...choiceLines(view.choice, w, Math.max(4, h - 7), paint));
  } else {
    const box = promptBox(view.editor, w, Math.min(8, Math.max(1, Math.floor(h / 4))), paint);
    cursor = { row: box.cursorRow, column: box.cursorColumn };
    bottom.push(...box.lines);
  }
  // A choice's keys are always shown while it waits; otherwise a passing hint replaces the keys.
  bottom.push(truncate(paint.dim(view.choice ? hints(view) : (view.hint ?? hints(view))), w));

  // The middle: the thread, as much of its end as fits, or further up when scrolled.
  const available = Math.max(1, h - header.length - bottom.length - (live ? 1 : 0));
  const thread = threadLines(view, w, paint);
  const maxScroll = Math.max(0, thread.length - available);
  const scroll = Math.min(view.scroll, maxScroll);
  const end = thread.length - scroll;
  const shown = thread.slice(Math.max(0, end - available), end);
  while (shown.length < available) shown.unshift("");
  if (scroll > 0) shown[0] = truncate(paint.dim(`  ↑ ${scroll} more line${scroll === 1 ? "" : "s"} below · pgdn to go back`), w);

  const lines = [...header, ...shown, ...(live ? [live] : []), ...bottom].map(line => fit(line, w));
  const top = header.length + shown.length + (live ? 1 : 0);
  return {
    lines: lines.slice(0, h),
    ...(cursor ? { cursor: { row: top + cursor.row, column: cursor.column } } : {}),
    maxScroll
  };
}

function threadLines(view: TuiView, width: number, paint: Paint): string[] {
  const lines: string[] = [];
  const entries = threadEntries(view.state);
  entries.forEach((entry, i) => {
    const place = { after: i > 0 && isStep(entries[i - 1]), before: i < entries.length - 1 && isStep(entries[i + 1]) };
    lines.push(...formatEntry(entry, width, paint, place));
  });
  // What the model is writing right now, before it becomes a row.
  const streaming = view.state.streaming?.text?.trim();
  if (streaming) lines.push("", ...message(streaming, Math.max(10, width - 2), paint));
  for (const worker of view.state.workers.filter(w => w.status === "RUNNING" && w.streamText)) {
    lines.push(truncate(paint.dim(`  ${worker.subagentType.toLowerCase()} worker: ${worker.streamText!.trim().split("\n").pop()}`), width));
  }
  if (view.notices.length > 0) {
    lines.push("");
    for (const notice of view.notices) for (const line of wrap(notice, width - 2)) lines.push(`  ${paint.dim(line)}`);
  }
  if (lines.length === 0) {
    lines.push("", `  ${paint.dim("What should COMU do in this folder? Type it below and press Enter. /help lists the commands.")}`);
  }
  return lines;
}

function liveLine(view: TuiView, width: number, paint: Paint): string | undefined {
  const live = view.state.live;
  if (!live || view.state.status !== "running") return undefined;
  const seconds = Math.max(0, Math.floor((view.now - Date.parse(live.startedAt)) / 1000));
  const started = view.state.timing.startedAt;
  const total = started ? Math.max(seconds, Math.floor((view.now - started) / 1000)) : seconds;
  return truncate(`${paint.signal("●")} ${live.label}… ${paint.dim(`(${total}s · esc to stop)`)}`, width);
}

function promptBox(editor: Editor, width: number, maxRows: number, paint: Paint) {
  const inner = width - 4;
  // The text as lines, with where the cursor falls.
  const rows: string[] = [];
  let cursorRow = 0;
  let cursorColumn = 0;
  const chars = [...editor.text];
  let row = "";
  let rowWidth = 0;
  for (let i = 0; i <= chars.length; i++) {
    if (i === editor.cursor) {
      cursorRow = rows.length;
      cursorColumn = rowWidth;
    }
    if (i === chars.length) break;
    const ch = chars[i];
    if (ch === "\n") {
      rows.push(row);
      row = "";
      rowWidth = 0;
      continue;
    }
    const w = visibleWidth(ch);
    if (rowWidth + w > inner - 2) {
      rows.push(row);
      row = "";
      rowWidth = 0;
      if (i === editor.cursor) {
        cursorRow = rows.length;
        cursorColumn = 0;
      }
    }
    row += ch;
    rowWidth += w;
  }
  rows.push(row);
  // Only as many rows as fit, keeping the cursor's row in view.
  const first = Math.max(0, Math.min(cursorRow - maxRows + 1, rows.length - maxRows));
  const visible = rows.slice(first, first + maxRows);
  // The box takes your words, so it carries the signal, as the panel's prompt box does when focused.
  const edge = paint.signal;
  const lines = [
    edge(`╭${"─".repeat(width - 2)}╮`),
    ...visible.map((text, i) => `${edge("│")} ${i + first === 0 ? paint.dim(">") : " "} ${fit(text, inner - 2)} ${edge("│")}`),
    edge(`╰${"─".repeat(width - 2)}╯`)
  ];
  return { lines, cursorRow: 1 + cursorRow - first, cursorColumn: 4 + cursorColumn };
}

function choiceLines(choice: Choice, width: number, maxRows: number, paint: Paint): string[] {
  const options = choice.options.map((o, i) =>
    truncate(i === choice.selected ? `${paint.signal("❯")} ${paint.bold(`${i + 1}. ${o.label}`)}` : `  ${paint.dim(`${i + 1}.`)} ${o.label}`, width)
  );
  const room = Math.max(1, maxRows - options.length - 2);
  const lines = choice.question;
  if (lines.length <= room) return [paint.dim("─".repeat(width)), ...lines.map(line => truncate(line, width)), ...options, ""];
  // Longer than the room: a window onto it, scrolled with PgUp/PgDn, saying what is above and below.
  const shown = Math.max(1, room - 1);
  const offset = Math.max(0, Math.min(choice.offset ?? 0, lines.length - shown));
  const below = lines.length - offset - shown;
  const marker = [offset > 0 ? `↑ ${offset} above` : "", below > 0 ? `↓ ${below} more below` : "", "pgup/pgdn to read it all"].filter(Boolean).join(" · ");
  return [
    paint.dim("─".repeat(width)),
    ...lines.slice(offset, offset + shown).map(line => truncate(line, width)),
    truncate(paint.dim(`  ${marker}`), width),
    ...options,
    ""
  ];
}

function hints(view: TuiView): string {
  if (view.choice) return "↑↓ choose · enter confirm · 1-9 pick · esc says no";
  if (view.state.status === "running" || view.state.status === "waiting_for_user") return "esc stop · pgup/pgdn scroll · ctrl-c twice quit";
  return "enter send · alt+enter new line · shift+tab autonomy · pgup/pgdn scroll · /help";
}
