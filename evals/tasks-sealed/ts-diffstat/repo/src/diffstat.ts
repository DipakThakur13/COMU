export interface FileStat {
  path: string;
  added: number;
  removed: number;
  oldPath?: string;
  binary?: boolean;
}

/** Lines added and removed in each file of a unified diff. */
export function diffstat(text: string): FileStat[] {
  const stats: FileStat[] = [];
  let current: FileStat | undefined;
  for (const line of text.split("\n")) {
    if (line.startsWith("+++ ")) {
      current = { path: line.slice(4).replace(/^b\//, ""), added: 0, removed: 0 };
      stats.push(current);
    } else if (line.startsWith("--- ") || line.startsWith("diff ") || line.startsWith("@@")) {
      continue;
    } else if (current && line.startsWith("+")) {
      current.added++;
    } else if (current && (line.startsWith("-") || line.startsWith("\\"))) {
      current.removed++;
    }
  }
  return stats;
}
