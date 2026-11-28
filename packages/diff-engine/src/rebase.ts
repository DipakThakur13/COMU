import * as diff from "diff";

/**
 * A change made against one version of a file, carried onto the version there is now.
 *
 * An implementation worker edits a private copy taken when it started; by the time its change is
 * applied, the lead agent (or the user) may have changed the same file. If the worker's edits touch
 * only lines that are still as they were, they apply to the new version exactly; if they overlap
 * anything that changed, there is no safe answer and none is guessed: undefined, and the caller
 * reports a conflict. No fuzz, for the same reason undo uses none.
 */
export function rebaseChange(base: string, proposed: string, current: string): string | undefined {
  if (current === base) return proposed;
  if (current === proposed) return proposed;
  const patch = diff.structuredPatch("file", "file", base, proposed, "", "", { context: 3 });
  if (patch.hunks.length === 0) return current;
  const result = diff.applyPatch(current, patch, { fuzzFactor: 0 });
  return result === false ? undefined : result;
}
