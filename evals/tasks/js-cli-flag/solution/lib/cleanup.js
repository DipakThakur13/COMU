import { readdirSync, rmSync, statSync } from "node:fs";
import { join, relative } from "node:path";

function* files(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(full);
    else if (entry.isFile()) yield full;
  }
}

/** Deletes files in `dir` older than `days` days. Calls `onDelete(relativePath)` for each; returns the count. */
export function cleanup(dir, days, onDelete = () => {}, { dryRun = false } = {}) {
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  let count = 0;
  for (const file of files(dir)) {
    if (statSync(file).mtimeMs < cutoff) {
      if (!dryRun) rmSync(file);
      onDelete(relative(dir, file));
      count++;
    }
  }
  return count;
}
