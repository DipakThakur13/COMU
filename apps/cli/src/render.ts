import type { AgentEvent, ApprovalPayload } from "@comu/protocol";
import { normalizeEvent, type ActivityItem } from "@comu/ui-state";

/**
 * The thread, printed: the same rows the panel shows, one line each.
 *
 * Rows come from @comu/ui-state's normalizer, so a tool call reads the same in a terminal as in
 * the panel ("Edited login.ts  └ +12 −3"), and a new event type gets a line here the day it gets a
 * row there. The assistant's text streams as it arrives; everything else is a line once it has
 * happened. Colour only on a terminal, and never when NO_COLOR is set.
 */

export interface Sink {
  out(text: string): void;
  err(text: string): void;
}

export function useColor(isTTY: boolean, env: Record<string, string | undefined>): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "0") return true;
  return isTTY;
}

export class Paint {
  constructor(private readonly on: boolean) {}
  private wrap = (code: string) => (text: string) => (this.on ? `\u001b[${code}m${text}\u001b[0m` : text);
  bold = this.wrap("1");
  dim = this.wrap("2");
  red = this.wrap("31");
  green = this.wrap("32");
  yellow = this.wrap("33");
  blue = this.wrap("34");
  cyan = this.wrap("36");
  /** COMU's lime, as near as a terminal gets. */
  signal = this.wrap("38;5;149");
}

const DOT = "●"; // a geometric circle, not an emoji

export class HumanRenderer {
  private context: { mode?: string; limit?: string } = {};
  private streaming = false;
  private streamedSinceRow = false;

  constructor(
    private readonly sink: Sink,
    private readonly paint: Paint
  ) {}

  header(facts: string[]) {
    this.sink.out(`${this.paint.signal("comu")} ${this.paint.dim(facts.join(" · "))}\n\n`);
  }

  prompt(text: string) {
    this.sink.out(`${this.paint.dim(">")} ${text}\n\n`);
  }

  event(event: AgentEvent & Record<string, any>) {
    if (event.type === "task.mode_resolved") this.context.mode = event.mode;
    if (event.type === "agent.limit_reached") this.context.limit = event.limit;

    if (event.type === "model.token_delta") {
      if (event.channel && event.channel !== "main") return;
      if (event.kind !== "text" || !event.delta) return;
      this.streaming = true;
      this.streamedSinceRow = true;
      this.sink.out(event.delta);
      return;
    }

    // The answer, when the provider did not stream it.
    if (event.type === "task.completed" && event.finalText && !this.streamedSinceRow) {
      this.endStream();
      this.sink.out(`${event.finalText.trim()}\n\n`);
    }

    const row = normalizeEvent(event, this.context);
    if (!row) return;
    this.endStream();
    this.streamedSinceRow = false;
    this.sink.out(this.formatRow(row));
  }

  private endStream() {
    if (!this.streaming) return;
    this.streaming = false;
    this.sink.out("\n\n");
  }

  formatRow(row: ActivityItem): string {
    const p = this.paint;
    const tone =
      row.status === "failed" ? p.red : row.status === "warning" ? p.yellow : row.status === "active" ? p.signal : row.status === "pending" ? p.blue : p.green;
    if (row.level === "outcome") {
      const reason = row.shortDescription ? ` ${p.dim("·")} ${row.shortDescription}` : "";
      return `\n${tone(DOT)} ${p.bold(row.title)}${reason}\n`;
    }
    const head = row.verb ? `${p.bold(row.verb)}${row.subject ? ` ${row.subject}` : ""}` : row.title;
    const result = row.metric ?? (row.status === "failed" ? row.shortDescription : undefined);
    return `${tone(DOT)} ${head}\n${result ? `  ${p.dim("└")} ${row.status === "failed" ? p.red(result) : p.dim(result)}\n` : ""}`;
  }
}

/** The approval as a question and what it is about, for the terminal. */
export function describeApproval(payload: ApprovalPayload | undefined, title: string, paint: Paint): string {
  const lines: string[] = [];
  if (!payload) return `${paint.blue("?")} ${paint.bold(title)}\n`;
  if (payload.file) {
    const verb = payload.file.operation === "CREATE" ? "Create" : "Make this edit to";
    lines.push(`${paint.blue("?")} ${paint.bold(`${verb} ${payload.file.path}?`)} ${paint.dim(`(+${payload.file.additions} -${payload.file.deletions})`)}`);
    if (payload.file.note) lines.push(`  ${paint.yellow(payload.file.note)}`);
    const diff = (payload.file.diff ?? payload.file.content ?? "").split("\n").filter(l => !l.startsWith("---") && !l.startsWith("+++") && !l.startsWith("Index:") && !l.startsWith("===="));
    for (const line of diff.slice(0, 60)) {
      lines.push(`  ${line.startsWith("+") ? paint.green(line) : line.startsWith("-") ? paint.red(line) : line.startsWith("@@") ? paint.cyan(line) : paint.dim(line)}`);
    }
    if (diff.length > 60) lines.push(paint.dim(`  ... ${diff.length - 60} more lines`));
  } else if (payload.command) {
    lines.push(`${paint.blue("?")} ${paint.bold("Run this command?")} ${[payload.command.executable, ...payload.command.args].join(" ")}`);
    lines.push(paint.dim(`  in ${payload.command.cwd}, with no shell`));
  } else {
    lines.push(`${paint.blue("?")} ${paint.bold(payload.kind === "git_push" ? "Push these commits to the remote?" : `${payload.summary}?`)}`);
    if (payload.details) {
      for (const line of JSON.stringify(payload.details, null, 2).split("\n").slice(0, 30)) lines.push(paint.dim(`  ${line}`));
    }
  }
  return `${lines.join("\n")}\n`;
}

/** The answer a scope key gives, as the panel words it. */
export function scopeAnswer(key: string): string {
  if (key === "writes:*" || key === "dir:/") return "Yes, and allow every write";
  if (key.startsWith("file:")) return "Yes, and don't ask again for this file";
  if (key.startsWith("dir:")) return `Yes, and don't ask again for everything in ${key.slice(4)}`;
  if (key.startsWith("cmd:")) return "Yes, and don't ask again for this exact command";
  if (key.startsWith("tool:")) return "Yes, and don't ask again for this tool";
  return `Yes, and don't ask again for ${key}`;
}
