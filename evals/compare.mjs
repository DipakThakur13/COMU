#!/usr/bin/env node
/**
 * Side-by-side table of benchmark runs, as markdown.
 *
 *   node evals/compare.mjs baseline-reference baseline-comu round1-comu
 *
 * Each argument is a label under evals/results/. A cell is the task's outcome, its wall time and
 * the tokens it used; the last row is the total passed.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const labels = process.argv.slice(2);
if (labels.length === 0) {
  console.error("usage: node evals/compare.mjs <label> [<label> ...]");
  process.exit(2);
}

const runs = labels.map(label => {
  const file = path.join(here, "results", label, "summary.json");
  if (!fs.existsSync(file)) {
    console.error(`No summary for ${label} (${file})`);
    process.exit(1);
  }
  const summary = JSON.parse(fs.readFileSync(file, "utf8"));
  return { label, summary, byTask: new Map(summary.results.map(r => [r.task, r])) };
});

const tasks = [...new Set(runs.flatMap(r => [...r.byTask.keys()]))].sort();
const cell = r => (r ? `${r.pass ? "**pass**" : "fail"} · ${r.seconds}s · ${Math.round(r.tokens / 1000)}k` : "–");

const lines = [`| Task | ${labels.join(" | ")} |`, `|---|${labels.map(() => "---").join("|")}|`];
for (const task of tasks) lines.push(`| ${task} | ${runs.map(r => cell(r.byTask.get(task))).join(" | ")} |`);
lines.push(`| **Passed** | ${runs.map(r => `**${r.summary.passed} / ${r.summary.total}**`).join(" | ")} |`);
const tokens = runs.map(r => Math.round(r.summary.results.reduce((a, x) => a + (x.tokens ?? 0), 0) / 1000));
lines.push(`| Tokens, all tasks | ${tokens.map(t => `${t}k`).join(" | ")} |`);
console.log(lines.join("\n"));
