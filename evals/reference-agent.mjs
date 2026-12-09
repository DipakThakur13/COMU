#!/usr/bin/env node
// A deliberately minimal coding agent, built the way OpenCode and Codex build theirs, to measure
// COMU's harness against on the same model: one system prompt, six tools (read, edit, write, bash,
// grep, glob), and a loop that runs until the model stops calling tools. Tool errors go back to
// the model as text. Used only by the benchmark (evals/agents.mjs, agent "reference").
//
//   node evals/reference-agent.mjs --model nvidia/nemotron-3.5-lightning-30b-a3b --cwd <dir> "<task>"

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";

const args = process.argv.slice(2);
const opt = name => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const model = opt("--model");
const cwd = resolve(opt("--cwd") ?? process.cwd());
const maxSteps = Number(opt("--max-steps") ?? 100);
const task = args.join(" ");
const BASE = process.env.REFERENCE_BASE_URL ?? "https://integrate.api.nvidia.com/v1";
const KEY = process.env.NVIDIA_API_KEY ?? "proxy-injected";

const SYSTEM = `You are a coding agent working in a repository on the user's machine. You make the change the user asks for, end to end.

Working directory: ${cwd}
Platform: ${process.platform}

How to work:
- Keep going until the task is completely solved before you end your turn. Only stop when you are sure the problem is solved and verified.
- Explore first: list and search the code (glob, grep) and read the relevant files before changing them. Never edit a file you have not read.
- Follow the code's existing conventions, libraries and style. Make the smallest correct change; fix the root cause, not the symptom.
- To change a file use edit with an exact, unique oldString copied from your latest read of it (without the line-number prefixes). Use write only for new files or full rewrites.
- After changing code, run the project's tests (or the command the user gave) with bash, read the failures, fix them, and run again until they pass. If there are no tests, write a quick check yourself.
- If a tool returns an error, read it and adjust; do not repeat the same failing call.
- When done, reply with a short summary of what you changed. Do not ask the user questions; make reasonable assumptions.`;

const TOOLS = [
  {
    name: "read",
    description: "Read a file. Returns its lines prefixed with line numbers ('12: text'). Use offset/limit for long files.",
    parameters: { type: "object", properties: { path: { type: "string" }, offset: { type: "integer", description: "1-based first line" }, limit: { type: "integer" } }, required: ["path"] }
  },
  {
    name: "edit",
    description: "Replace oldString with newString in a file. oldString must match the file exactly (whitespace included) and be unique unless replaceAll is true.",
    parameters: { type: "object", properties: { path: { type: "string" }, oldString: { type: "string" }, newString: { type: "string" }, replaceAll: { type: "boolean" } }, required: ["path", "oldString", "newString"] }
  },
  {
    name: "write",
    description: "Create or overwrite a file with the given content.",
    parameters: { type: "object", properties: { path: { type: "string" }, content: { type: "string" } }, required: ["path", "content"] }
  },
  {
    name: "bash",
    description: "Run a shell command in the working directory (bash -c). Returns the exit code and the output (the end of it when long). Default timeout 120 seconds.",
    parameters: { type: "object", properties: { command: { type: "string" }, timeout: { type: "integer", description: "seconds" } }, required: ["command"] }
  },
  {
    name: "grep",
    description: "Search file contents with a regular expression (ripgrep). Returns matching lines as path:line: text.",
    parameters: { type: "object", properties: { pattern: { type: "string" }, path: { type: "string" }, include: { type: "string", description: "glob, e.g. *.py" } }, required: ["pattern"] }
  },
  {
    name: "glob",
    description: "List files matching a glob pattern (e.g. **/*.ts), respecting .gitignore.",
    parameters: { type: "object", properties: { pattern: { type: "string" } }, required: ["pattern"] }
  }
];

const inside = p => {
  const full = isAbsolute(p) ? p : resolve(cwd, p);
  const rel = relative(cwd, full);
  if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`path ${p} is outside the working directory`);
  return full;
};
const tail = (text, max = 30000) => (text.length > max ? `...[${text.length - max} characters cut]...\n${text.slice(-max)}` : text);

const run = {
  read({ path, offset = 1, limit = 2000 }) {
    const full = inside(path);
    if (!existsSync(full)) throw new Error(`no such file: ${path}`);
    if (statSync(full).isDirectory()) throw new Error(`${path} is a directory; use glob`);
    const lines = readFileSync(full, "utf8").split("\n");
    const from = Math.max(1, offset);
    const shown = lines.slice(from - 1, from - 1 + limit).map((l, i) => `${from + i}: ${l.length > 2000 ? l.slice(0, 2000) + "…" : l}`);
    const end = from - 1 + shown.length;
    return shown.join("\n") + (end < lines.length ? `\n(lines ${from}-${end} of ${lines.length}; use offset=${end + 1} to continue)` : `\n(end of file, ${lines.length} lines)`);
  },
  edit({ path, oldString, newString, replaceAll = false }) {
    const full = inside(path);
    if (!existsSync(full)) throw new Error(`no such file: ${path}`);
    if (oldString === newString) throw new Error("oldString and newString are identical");
    const text = readFileSync(full, "utf8");
    const count = oldString ? text.split(oldString).length - 1 : 0;
    if (count === 0) throw new Error("oldString was not found in the file. Read the file again and copy the exact text, without line-number prefixes.");
    if (count > 1 && !replaceAll) throw new Error(`oldString matches ${count} places; add surrounding lines to make it unique, or set replaceAll`);
    writeFileSync(full, replaceAll ? text.split(oldString).join(newString) : text.replace(oldString, () => newString));
    return "Edit applied.";
  },
  write({ path, content }) {
    const full = inside(path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
    return `Wrote ${path} (${content.split("\n").length} lines).`;
  },
  bash({ command, timeout = 120 }) {
    const r = spawnSync("bash", ["-c", command], { cwd, encoding: "utf8", timeout: timeout * 1000, maxBuffer: 50 * 1024 * 1024 });
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const status = r.error?.code === "ETIMEDOUT" ? `timed out after ${timeout}s` : `exit code ${r.status}`;
    return `${status}\n${tail(out) || "(no output)"}`;
  },
  grep({ pattern, path = ".", include }) {
    const a = ["-n", "--no-heading", "--color", "never", "-e", pattern];
    if (include) a.push("-g", include);
    a.push(inside(path));
    const r = spawnSync("rg", a, { cwd, encoding: "utf8" });
    const lines = (r.stdout ?? "").split("\n").filter(Boolean).map(l => (l.startsWith(cwd) ? l.slice(cwd.length + 1) : l));
    return lines.length ? tail(lines.slice(0, 200).join("\n")) + (lines.length > 200 ? `\n(${lines.length - 200} more matches)` : "") : "No matches.";
  },
  glob({ pattern }) {
    const r = spawnSync("rg", ["--files", "-g", pattern], { cwd, encoding: "utf8" });
    const files = (r.stdout ?? "").split("\n").filter(Boolean).sort();
    return files.length ? files.slice(0, 500).join("\n") : "No files.";
  }
};

// The same patience COMU has (decision 0011): up to ten attempts, 2s doubling to 30s, and no more
// than 150s of waiting in all, so a run is compared on its coding, not on the provider's quota.
async function complete(messages) {
  let waited = 0;
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetch(`${BASE}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${KEY}` },
        body: JSON.stringify({ model, messages, tools: TOOLS.map(t => ({ type: "function", function: t })), temperature: 0.2, max_tokens: 8192 })
      });
    } catch (err) {
      res = { ok: false, status: 0, text: async () => String(err) };
    }
    if (res.ok) return res.json();
    const body = await res.text();
    const delay = Math.min(30000, 2000 * 2 ** (attempt - 1));
    if (attempt >= 10 || waited + delay > 150000 || ![0, 408, 429, 500, 502, 503, 504].includes(res.status)) {
      throw new Error(`model error ${res.status}: ${body.slice(0, 300)}`);
    }
    waited += delay;
    await new Promise(r => setTimeout(r, delay));
  }
}

const log = obj => process.stdout.write(JSON.stringify(obj) + "\n");
const messages = [{ role: "system", content: SYSTEM }, { role: "user", content: task }];
let tokens = 0;
let toolCalls = 0;
for (let step = 1; step <= maxSteps; step++) {
  const data = await complete(messages);
  tokens += data.usage?.total_tokens ?? 0;
  const msg = data.choices?.[0]?.message ?? { role: "assistant", content: "" };
  const calls = msg.tool_calls ?? [];
  messages.push({ role: "assistant", content: msg.content ?? "", ...(calls.length ? { tool_calls: calls } : {}) });
  log({ type: "step", step, text: (msg.content ?? "").slice(0, 500), calls: calls.map(c => c.function?.name) });
  if (calls.length === 0) break;
  for (const call of calls) {
    toolCalls++;
    let output;
    try {
      const fn = run[call.function?.name];
      if (!fn) throw new Error(`unknown tool ${call.function?.name}; tools are ${Object.keys(run).join(", ")}`);
      output = fn(JSON.parse(call.function.arguments || "{}"));
    } catch (err) {
      output = `Error: ${err.message}`;
    }
    log({ type: "tool", name: call.function?.name, args: String(call.function?.arguments).slice(0, 300), output: String(output).slice(0, 300) });
    messages.push({ role: "tool", tool_call_id: call.id, content: String(output) });
  }
}
log({ type: "result", toolCalls, tokens });
