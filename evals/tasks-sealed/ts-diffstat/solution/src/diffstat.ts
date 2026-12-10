export interface FileStat {
  path: string;
  added: number;
  removed: number;
  oldPath?: string;
  binary?: boolean;
}

const strip = (p: string) => p.replace(/^[ab]\//, "");

/** Lines added and removed in each file of a unified diff. */
export function diffstat(text: string): FileStat[] {
  const stats: FileStat[] = [];
  let current: FileStat | undefined;
  let oldName: string | undefined;
  let oldLeft = 0;
  let newLeft = 0;
  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (current && (oldLeft > 0 || newLeft > 0)) {
      if (line.startsWith("\\")) continue;
      const c = line[0];
      if (c === "-") {
        current.removed++;
        oldLeft--;
      } else if (c === "+") {
        current.added++;
        newLeft--;
      } else {
        oldLeft--;
        newLeft--;
      }
      continue;
    }
    if (line.startsWith("diff --git ")) {
      const m = line.match(/^diff --git (\S+) (\S+)$/);
      current = { path: m ? strip(m[2]) : "", added: 0, removed: 0 };
      oldName = m ? strip(m[1]) : undefined;
      stats.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("--- ")) {
      const p = line.slice(4).trim();
      if (p !== "/dev/null") oldName = strip(p);
    } else if (line.startsWith("+++ ")) {
      const p = line.slice(4).trim();
      current.path = p === "/dev/null" ? (oldName ?? current.path) : strip(p);
    } else if (line.startsWith("rename from ")) {
      current.oldPath = line.slice("rename from ".length);
    } else if (line.startsWith("rename to ")) {
      current.path = line.slice("rename to ".length);
    } else if (/^Binary files .* differ$/.test(line)) {
      current.binary = true;
    } else if (line.startsWith("@@")) {
      const m = line.match(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/);
      if (m) {
        oldLeft = m[1] === undefined ? 1 : Number(m[1]);
        newLeft = m[2] === undefined ? 1 : Number(m[2]);
      }
    }
  }
  return stats;
}

/** The last line of `git diff --stat`. */
export function summary(stats: FileStat[]): string {
  const files = stats.length;
  const ins = stats.reduce((n, s) => n + s.added, 0);
  const del = stats.reduce((n, s) => n + s.removed, 0);
  const parts = [`${files} file${files === 1 ? "" : "s"} changed`];
  if (ins > 0) parts.push(`${ins} insertion${ins === 1 ? "" : "s"}(+)`);
  if (del > 0) parts.push(`${del} deletion${del === 1 ? "" : "s"}(-)`);
  return parts.join(", ");
}
