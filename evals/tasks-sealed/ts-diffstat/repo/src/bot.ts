import { diffstat } from "./diffstat.ts";

/** The comment the bot posts: one line per file. */
export function reviewComment(diff: string): string {
  return diffstat(diff)
    .map(s => `${s.path}: +${s.added} -${s.removed}`)
    .join("\n");
}
