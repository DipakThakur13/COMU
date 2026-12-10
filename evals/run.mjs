#!/usr/bin/env node
// COMU's coding benchmark: run an agent on each task in a fresh copy, then grade it with tests the
// agent never saw. See evals/README.md.
//
//   node evals/run.mjs --agent comu --model nvidia/nemotron-3.5-lightning-30b-a3b
//   node evals/run.mjs --agent opencode --model nvidia/nemotron-3.5-lightning-30b-a3b --tasks js-lru,py-perf
//   node evals/run.mjs --self-check        # prove every grader fails the untouched repo and passes the reference

import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENTS } from "./agents.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
/**
 * Task sets: `core` is the 13 tasks COMU has been tuned against. `holdout` was kept out of that
 * tuning until its first two runs, whose failures then shaped checks; `fresh` was written after
 * that and has never been used to tune COMU.
 */
const SETS = { core: join(HERE, "tasks"), holdout: join(HERE, "tasks-holdout"), fresh: join(HERE, "tasks-fresh"), blind: join(HERE, "tasks-blind"), sealed: join(HERE, "tasks-sealed") };

function parseArgs(argv) {
  const out = { agent: "comu", model: process.env.EVAL_MODEL, set: "core", tasks: undefined, timeout: 900, concurrency: 3, label: undefined, selfCheck: false, repeat: 1, providerRetries: 2, coolDown: 90 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--agent") out.agent = next();
    else if (a === "--model" || a === "-m") out.model = next();
    else if (a === "--tasks") out.tasks = next().split(",").filter(Boolean);
    else if (a === "--set") out.set = next();
    else if (a === "--timeout") out.timeout = Number(next());
    else if (a === "--concurrency" || a === "-j") out.concurrency = Number(next());
    else if (a === "--label") out.label = next();
    else if (a === "--repeat") out.repeat = Number(next());
    else if (a === "--self-check") out.selfCheck = true;
    else if (a === "--provider-retries") out.providerRetries = Number(next());
    else if (a === "--cool-down") out.coolDown = Number(next());
    else throw new Error(`unknown argument ${a}`);
  }
  return out;
}

export function loadTasks(only, set = "core") {
  if (set !== "all" && !SETS[set]) throw new Error(`no such task set ${set}; one of ${[...Object.keys(SETS), "all"].join(", ")}`);
  const dirs = set === "all" ? Object.values(SETS) : [SETS[set]];
  const tasks = [];
  for (const dir of dirs) {
    for (const id of readdirSync(dir).filter(id => existsSync(join(dir, id, "task.json"))).sort()) {
      tasks.push({ ...JSON.parse(readFileSync(join(dir, id, "task.json"), "utf8")), dir: join(dir, id) });
    }
  }
  const ids = tasks.map(t => t.id);
  if (!only) return tasks;
  const missing = only.filter(id => !ids.includes(id));
  if (missing.length) throw new Error(`no such task: ${missing.join(", ")}`);
  return tasks.filter(t => only.includes(t.id));
}

/** A fresh working copy of a task's repository, committed, so an agent can use git and we can diff. */
export function prepareWorkspace(task, root) {
  const ws = join(root, task.id);
  rmSync(ws, { recursive: true, force: true });
  cpSync(join(task.dir, "repo"), ws, { recursive: true });
  const git = args => spawnSync("git", args, { cwd: ws, encoding: "utf8" });
  git(["init", "-q", "-b", "main"]);
  git(["-c", "user.email=eval@comu.local", "-c", "user.name=eval", "add", "-A"]);
  git(["-c", "user.email=eval@comu.local", "-c", "user.name=eval", "commit", "-qm", "task"]);
  return ws;
}

/** Copies the hidden tests in and runs the task's check. Passing means exit status 0. */
export function grade(task, ws) {
  const hidden = join(ws, "eval_hidden");
  rmSync(hidden, { recursive: true, force: true });
  cpSync(join(task.dir, "hidden"), hidden, { recursive: true });
  const r = spawnSync("bash", ["-c", task.check], { cwd: ws, encoding: "utf8", timeout: 180_000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  return { pass: r.status === 0, output: `${r.stdout ?? ""}${r.stderr ?? ""}`.slice(-4000) };
}

function selfCheck(tasks) {
  const root = mkdtempSync(join(tmpdir(), "comu-eval-check-"));
  let ok = true;
  for (const task of tasks) {
    const ws = prepareWorkspace(task, root);
    const before = grade(task, ws);
    rmSync(join(ws, "eval_hidden"), { recursive: true, force: true });
    cpSync(join(task.dir, "solution"), ws, { recursive: true });
    const after = grade(task, ws);
    const good = !before.pass && after.pass;
    ok &&= good;
    console.log(`${good ? "ok  " : "BAD "} ${task.id.padEnd(18)} untouched: ${before.pass ? "PASSES (grader too weak)" : "fails"}   reference: ${after.pass ? "passes" : "FAILS"}`);
    if (!after.pass) console.log(after.output.split("\n").slice(-25).join("\n"));
  }
  rmSync(root, { recursive: true, force: true });
  process.exit(ok ? 0 : 1);
}

/** Runs a command with a time limit, killing its whole process group when the limit passes. */
function runAgent(cmd, args, { cwd, env, timeoutMs, logFile }) {
  return new Promise(resolvePromise => {
    const started = Date.now();
    const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", d => (stdout += d));
    child.stderr.on("data", d => (stderr += d));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutMs);
    child.on("close", code => {
      clearTimeout(timer);
      writeFileSync(logFile, `$ ${cmd} ${args.map(a => JSON.stringify(a)).join(" ")}\n\n--- stdout ---\n${stdout}\n--- stderr ---\n${stderr}\n`);
      resolvePromise({ code, timedOut, ms: Date.now() - started, stdout, stderr });
    });
  });
}

async function pool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await fn(items[i], i);
      }
    })
  );
  return results;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tasks = loadTasks(opts.tasks, opts.set);
  if (opts.selfCheck) return selfCheck(tasks);

  const agent = AGENTS[opts.agent];
  if (!agent) throw new Error(`unknown agent ${opts.agent}; one of ${Object.keys(AGENTS).join(", ")}`);
  if (!opts.model) throw new Error("--model is required (or set EVAL_MODEL)");
  const label = opts.label ?? `${opts.agent}-${opts.model.split("/").pop()}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "")}`;
  const outDir = join(HERE, "results", label);
  mkdirSync(join(outDir, "logs"), { recursive: true });
  const root = mkdtempSync(join(tmpdir(), `comu-eval-${opts.agent}-`));
  console.log(`agent ${opts.agent}, model ${opts.model}, ${tasks.length} tasks x ${opts.repeat}, workspaces in ${root}`);

  const jobs = [];
  for (let r = 0; r < opts.repeat; r++) for (const task of tasks) jobs.push({ task, run: r });

  /*
   * A run the provider ended (a rate limit or an outage outlasting the agent's own retries) without
   * the work passing says nothing about the agent, so it is run again from a fresh workspace after a
   * pause, up to --provider-retries times. The same rule for every agent; the row records how many
   * attempts it took.
   */
  const attemptJob = async ({ task, run }, attempt) => {
    const runRoot = join(root, attempt > 1 ? `run${run}-attempt${attempt}` : `run${run}`);
    const ws = prepareWorkspace(task, runRoot);
    const home = mkdtempSync(join(tmpdir(), "comu-eval-home-"));
    const { cmd, args, env } = agent.command({ task, ws, model: opts.model, home, repo: REPO, timeoutSeconds: opts.timeout });
    const name = opts.repeat > 1 ? `${task.id}.${run}` : task.id;
    const res = await runAgent(cmd, args, {
      cwd: ws,
      env: { ...process.env, HOME: home, ...env },
      timeoutMs: opts.timeout * 1000,
      logFile: join(outDir, "logs", `${name}.log`)
    });
    spawnSync("git", ["add", "-A"], { cwd: ws });
    // Bytecode caches are a side effect of running Python, not part of the change.
    const notCaches = ["--", ".", ":(exclude,glob)**/__pycache__/**", ":(exclude,glob)**/*.pyc", ":(exclude,glob)**/.pytest_cache/**"];
    const diff = spawnSync("git", ["diff", "--cached", "--stat", "HEAD", ...notCaches], { cwd: ws, encoding: "utf8" }).stdout;
    const fullDiff = spawnSync("git", ["diff", "--cached", "HEAD", ...notCaches], { cwd: ws, encoding: "utf8" }).stdout;
    writeFileSync(join(outDir, "logs", `${name}.diff`), fullDiff);
    const g = grade(task, ws);
    writeFileSync(join(outDir, "logs", `${name}.grade.txt`), g.output);
    const metrics = agent.metrics ? agent.metrics(res) : {};
    const row = {
      task: task.id,
      run,
      kind: task.kind,
      pass: g.pass,
      seconds: Math.round(res.ms / 1000),
      timedOut: res.timedOut,
      exitCode: res.code,
      filesChanged: diff.trim().split("\n").filter(l => l.includes("|")).length,
      ...metrics
    };
    rmSync(home, { recursive: true, force: true });
    return row;
  };

  const results = await pool(jobs, opts.concurrency, async job => {
    const name = opts.repeat > 1 ? `${job.task.id}.${job.run}` : job.task.id;
    let row;
    for (let attempt = 1; ; attempt++) {
      row = { ...(await attemptJob(job, attempt)), attempts: attempt };
      const retry = row.providerError && !row.pass && attempt <= opts.providerRetries;
      console.log(
        `${row.pass ? "PASS" : "fail"} ${name.padEnd(20)} ${String(row.seconds).padStart(4)}s ${row.timedOut ? "TIMEOUT " : ""}${row.toolCalls !== undefined ? `${row.toolCalls} tools ` : ""}${row.tokens ? `${row.tokens} tok` : ""}${row.providerError ? " PROVIDER-ERROR" : ""}${retry ? ` (attempt ${attempt}; running it again)` : ""}`
      );
      if (!retry) break;
      await new Promise(r => setTimeout(r, opts.coolDown * 1000));
    }
    return row;
  });

  const passed = results.filter(r => r.pass).length;
  const summary = { agent: opts.agent, model: opts.model, set: opts.set, label, date: new Date().toISOString(), passed, total: results.length, results };
  writeFileSync(join(outDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  const md = [
    `# ${opts.agent} on ${opts.model}${opts.set === "core" ? "" : ` (${opts.set} tasks)`}`,
    "",
    `${passed} of ${results.length} tasks passed (${Math.round((100 * passed) / results.length)}%). ${summary.date.slice(0, 10)}.`,
    "",
    "| Task | Kind | Result | Time | Tool calls | Tokens | Files changed |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...results.map(r => `| ${r.task}${opts.repeat > 1 ? ` #${r.run}` : ""} | ${r.kind} | ${r.pass ? "pass" : r.timedOut ? "timed out" : "fail"} | ${r.seconds}s | ${r.toolCalls ?? ""} | ${r.tokens ?? ""} | ${r.filesChanged} |`),
    ""
  ].join("\n");
  writeFileSync(join(outDir, "summary.md"), md);
  console.log(`\n${passed}/${results.length} passed. Report: ${join(outDir, "summary.md")}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err.message);
    process.exit(2);
  });
}
