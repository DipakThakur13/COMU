import { readdirSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Custom slash commands: a prompt kept in a Markdown file and run as `/name`.
 *
 * Where they come from, the first of a name winning:
 *   <workspace>/.comu/commands/       the project's, meant for COMU
 *   <workspace>/.claude/commands/     the project's, in the layout Claude Code reads
 *   <config>/comu/commands/           yours (~/.config on Linux and macOS, %APPDATA% on Windows)
 *   ~/.claude/commands/               yours, in Claude Code's layout
 *
 * A file's name is the command's: `review.md` is `/review`, `frontend/component.md` is
 * `/frontend:component`. An optional front matter block gives a `description`, an
 * `argument-hint` and a `mode` (agent, plan, ask or chat). The body is the prompt: `$ARGUMENTS`
 * becomes everything typed after the name, `$1` to `$9` its words. With no placeholder, what was
 * typed is added after the body.
 *
 * A command is text, nothing more: a project's commands are repository content, like AGENTS.md,
 * and a command can ask for no more than its prompt could. No shell runs to build one (no `!cmd`),
 * since a file in a repository would then run code by being typed.
 */

export interface CustomCommand {
  name: string;
  description?: string;
  argumentHint?: string;
  mode?: "AGENT" | "PLAN" | "ASK" | "CHAT";
  body: string;
  /** "project": from the workspace; "user": from your own folders. */
  source: "project" | "user";
  file: string;
}

export interface CommandSet {
  commands: CustomCommand[];
  /** Files left out, and why: a bad name, a built-in's name, too large. */
  problems: string[];
}

/** The surfaces' own commands: a file cannot take one of these names. */
export const BUILT_IN_COMMANDS = new Set(["undo", "clear", "new", "resume", "help", "quit", "exit", "q", "model", "models", "mode", "autonomy", "mcp", "commands"]);

const NAME = /^[a-z0-9][a-z0-9_-]{0,47}$/i;
const MAX_COMMAND_BYTES = 64 * 1024;
const MAX_COMMANDS = 200;
const MAX_DEPTH = 3;

const MODES: Record<string, CustomCommand["mode"]> = { agent: "AGENT", plan: "PLAN", ask: "ASK", chat: "CHAT" };

export interface CommandSources {
  workspaceRoot?: string;
  /** The home folder; tests point it elsewhere. */
  home?: string;
  env?: Record<string, string | undefined>;
}

export function commandFolders(sources: CommandSources): Array<{ dir: string; source: CustomCommand["source"] }> {
  const env = sources.env ?? process.env;
  const home = sources.home ?? env.HOME ?? env.USERPROFILE ?? os.homedir();
  const config = process.platform === "win32" ? env.APPDATA ?? path.join(home, "AppData", "Roaming") : env.XDG_CONFIG_HOME ?? path.join(home, ".config");
  const out: Array<{ dir: string; source: CustomCommand["source"] }> = [];
  if (sources.workspaceRoot) {
    out.push({ dir: path.join(sources.workspaceRoot, ".comu", "commands"), source: "project" });
    out.push({ dir: path.join(sources.workspaceRoot, ".claude", "commands"), source: "project" });
  }
  out.push({ dir: path.join(config, "comu", "commands"), source: "user" });
  out.push({ dir: path.join(home, ".claude", "commands"), source: "user" });
  return out;
}

export function loadCustomCommands(sources: CommandSources): CommandSet {
  const commands: CustomCommand[] = [];
  const problems: string[] = [];
  const taken = new Set<string>();
  for (const { dir, source } of commandFolders(sources)) {
    for (const file of markdownFiles(dir)) {
      if (commands.length >= MAX_COMMANDS) break;
      const parts = path.relative(dir, file).replace(/\.md$/i, "").split(path.sep);
      const name = parts.join(":");
      if (!parts.every(p => NAME.test(p))) {
        problems.push(`${file}: "${name}" is not a command name (letters, digits, - and _ only).`);
        continue;
      }
      const key = name.toLowerCase();
      if (BUILT_IN_COMMANDS.has(key)) {
        problems.push(`${file}: /${name} is one of COMU's own commands, so this file is not used.`);
        continue;
      }
      if (taken.has(key)) continue;
      let text: string;
      try {
        if (statSync(file).size > MAX_COMMAND_BYTES) {
          problems.push(`${file}: larger than ${MAX_COMMAND_BYTES / 1024} KB, so it is not a command.`);
          continue;
        }
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const { meta, body } = frontMatter(text);
      if (!body.trim()) {
        problems.push(`${file}: the file has no prompt.`);
        continue;
      }
      taken.add(key);
      const mode = meta.mode ? MODES[meta.mode.toLowerCase()] : undefined;
      commands.push({
        name,
        ...(meta.description ? { description: meta.description } : {}),
        ...(meta["argument-hint"] ? { argumentHint: meta["argument-hint"] } : {}),
        ...(mode ? { mode } : {}),
        body: body.trim(),
        source,
        file
      });
    }
  }
  return { commands, problems };
}

function markdownFiles(dir: string, depth = 0): string[] {
  let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && /\.md$/i.test(entry.name)) out.push(full);
    else if (entry.isDirectory() && depth < MAX_DEPTH && !entry.name.startsWith(".")) out.push(...markdownFiles(full, depth + 1));
  }
  return out;
}

/** A `---` block of `key: value` lines at the very top, and what follows it. */
function frontMatter(text: string): { meta: Record<string, string>; body: string } {
  const normalised = text.replace(/^﻿/, "").replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(normalised);
  if (!match) return { meta: {}, body: normalised };
  const meta: Record<string, string> = {};
  for (const line of match[1].split("\n")) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line.trim());
    if (kv) meta[kv[1].toLowerCase()] = kv[2].replace(/^["']|["']$/g, "").trim();
  }
  return { meta, body: normalised.slice(match[0].length) };
}

/** `/name rest`, when a message is a command's invocation. */
export function parseInvocation(prompt: string): { name: string; args: string } | undefined {
  const match = /^\/([A-Za-z0-9][\w-]*(?::[A-Za-z0-9][\w-]*)*)(?:\s+([\s\S]*))?$/.exec(prompt.trim());
  return match ? { name: match[1], args: (match[2] ?? "").trim() } : undefined;
}

/** The words of what was typed after the name: spaces separate, quotes keep a phrase whole. */
export function splitArguments(args: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(args))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/**
 * The prompt a command's invocation becomes. Starts with the invocation as typed, so the thread,
 * the session's history and anyone reading it later see which command ran.
 */
export function expandCommand(command: CustomCommand, args: string): string {
  const words = splitArguments(args);
  const hasPlaceholder = /\$ARGUMENTS|\$[1-9]/.test(command.body);
  let body = command.body.replace(/\$ARGUMENTS/g, args).replace(/\$([1-9])/g, (_, n) => words[Number(n) - 1] ?? "");
  if (!hasPlaceholder && args) body = `${body}\n\n${args}`;
  return `/${command.name}${args ? ` ${args}` : ""}\n\n${body}`;
}

/** The command a message invokes, if it invokes one of these. Names match whatever their case. */
export function findCommand(set: CommandSet, prompt: string): { command: CustomCommand; args: string } | undefined {
  const invocation = parseInvocation(prompt);
  if (!invocation) return undefined;
  const command = set.commands.find(c => c.name.toLowerCase() === invocation.name.toLowerCase());
  return command ? { command, args: invocation.args } : undefined;
}
