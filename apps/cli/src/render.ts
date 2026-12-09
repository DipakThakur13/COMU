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
  /** Text is mid-stream: the next row needs a blank line before it. */
  private streaming = false;
  private streamRequest?: string;
  /** What the last model request said, to print the final answer once, as the panel does. */
  private lastMessage = "";
  /** The last two characters written, so a blank line is never doubled. */
  private tail = "\n\n";

  constructor(
    private readonly sink: Sink,
    private readonly paint: Paint
  ) {}

  header(facts: string[]) {
    this.write(`${this.paint.signal("comu")} ${this.paint.dim(facts.join(" · "))}\n\n`);
  }

  prompt(text: string) {
    this.write(`${this.paint.dim(">")} ${text}\n\n`);
  }

  event(event: AgentEvent & Record<string, any>) {
    if (event.type === "task.mode_resolved") this.context.mode = event.mode;
    if (event.type === "agent.limit_reached") this.context.limit = event.limit;

    if (event.type === "model.token_delta") {
      if (event.channel && event.channel !== "main") return;
      if (event.kind !== "text" || !event.delta) return;
      // Each model request is its own message, as in the panel: a new one starts a new paragraph.
      if (event.requestId !== this.streamRequest) {
        this.streamRequest = event.requestId;
        this.lastMessage = "";
        this.blankLine();
      }
      this.streaming = true;
      this.lastMessage += event.delta;
      this.write(event.delta);
      return;
    }

    // A reply that did not stream arrives whole when its request succeeds: printed as its own
    // paragraph, as a streamed one would have been. A worker's is not the thread's.
    if (event.type === "model_request.succeeded" && typeof event.text === "string" && event.text.trim() && (event.channel ?? "main") === "main" && !event.subagentId) {
      this.endStream();
      this.blankLine();
      this.streamRequest = event.requestId;
      this.lastMessage = event.text.trim();
      this.write(`${this.lastMessage}\n`);
      this.streaming = true;
      return;
    }

    if (event.type === "task.completed" && event.finalText) this.finalAnswer(String(event.finalText));

    const row = normalizeEvent(event, this.context);
    if (!row) return;
    this.endStream();
    if (row.level === "outcome") this.blankLine();
    this.write(this.formatRow(row));
  }

  /**
   * `task.completed` carries the whole answer, which has usually just streamed. Printed once: not
   * at all when it streamed, only the rest when the stream was cut short, in full when it never
   * streamed or was something else.
   */
  private finalAnswer(finalText: string) {
    const text = finalText.trim();
    const streamed = this.lastMessage.trim();
    if (streamed && streamed.startsWith(text)) return;
    if (streamed && text.startsWith(streamed) && this.streaming) {
      this.write(text.slice(streamed.length));
      return;
    }
    this.endStream();
    this.blankLine();
    this.write(`${text}\n`);
    this.lastMessage = text;
    this.streaming = true;
  }

  private endStream() {
    if (!this.streaming) return;
    this.streaming = false;
    this.blankLine();
  }

  private write(text: string) {
    if (!text) return;
    this.sink.out(text);
    this.tail = (this.tail + text).slice(-2);
  }

  private blankLine() {
    if (this.tail === "\n\n") return;
    this.write(this.tail.endsWith("\n") ? "\n" : "\n\n");
  }

  formatRow(row: ActivityItem): string {
    const p = this.paint;
    const tone =
      row.status === "failed" ? p.red : row.status === "warning" ? p.yellow : row.status === "active" ? p.signal : row.status === "pending" ? p.blue : p.green;
    if (row.level === "outcome") {
      const reason = row.shortDescription ? ` ${p.dim("·")} ${row.shortDescription}` : "";
      return `${tone(DOT)} ${p.bold(row.title)}${reason}\n`;
    }
    // The panel updates a worker's row in place; a terminal cannot, so the start says what the worker
    // was asked and the end how it ended.
    if (row.toolCategory === "Worker") {
      const firstLine = (text?: string) => {
        const line = (text ?? "").split("\n")[0].trim();
        return line.length > 100 ? `${line.slice(0, 99)}…` : line;
      };
      if (row.status === "active") return `${tone(DOT)} ${p.bold(row.title)} ${p.dim(firstLine(row.shortDescription))}\n`;
      const ended = row.status === "failed" ? "failed" : row.status === "warning" ? "stopped" : "finished";
      const detail = row.metric ?? firstLine(row.shortDescription);
      return `${tone(DOT)} ${p.bold(row.title)} ${ended}\n${detail ? `  ${p.dim("└")} ${row.status === "failed" ? p.red(detail) : p.dim(detail)}\n` : ""}`;
    }
    const head = row.verb ? `${p.bold(row.verb)}${row.subject ? ` ${row.subject}` : ""}` : row.title;
    // A failure or a warning says why beneath it: "Not verified" alone does not say what to do.
    const result = row.metric ?? (row.status === "failed" || row.status === "warning" ? row.shortDescription : undefined);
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
    const outside = payload.command.outsideSandbox === true;
    const shell = payload.command.shell;
    lines.push(`${paint.blue("?")} ${paint.bold(outside ? "Run this command outside the sandbox?" : "Run this command?")} ${shell ?? [payload.command.executable, ...payload.command.args].join(" ")}`);
    lines.push(paint.dim(`  in ${payload.command.cwd}, ${shell !== undefined ? "in a shell" : "with no shell"}${payload.command.sandbox ? ", in the sandbox (only the workspace is writable)" : ""}`));
    if (outside) lines.push(`  ${paint.yellow("Outside the sandbox: it can read and change anything your account can, and reach the network.")}`);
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
  if (key.startsWith("cmd-outside:")) return "Yes, and don't ask again for this exact command outside the sandbox";
  if (key.startsWith("tool:")) return `Yes, and don't ask again for this tool (${key.slice(5)})`;
  return `Yes, and don't ask again for ${key}`;
}
