import * as diff from "diff";

/**
 * The content a unified diff was made from, rebuilt from the content it produced.
 *
 * Used to undo a turn: the session keeps each file's diff, not its earlier content, and reversing
 * the diff against the file as the turn left it gives the content back. Returns undefined when the
 * patch is not a single-file unified diff or no longer applies to `content`. The caller must still
 * prove the result (by hash): a patch that applies is not the same as a patch that applies to the
 * text it was made against.
 */
export function reverseUnifiedDiff(patch: string, content: string): string | undefined {
  let parsed: diff.StructuredPatch[];
  try {
    parsed = diff.parsePatch(patch);
  } catch {
    return undefined;
  }
  // Text that is not a diff parses as one patch with no hunks, which would "apply" as a no-op.
  if (parsed.length !== 1 || parsed[0].hunks.length === 0) return undefined;
  const reversed = diff.reversePatch(parsed[0]);
  // No fuzz: a reverse that needs to guess is not a restore.
  const result = diff.applyPatch(content, reversed, { fuzzFactor: 0 });
  return result === false ? undefined : result;
}

/**
 * The content a unified diff produces from `content`, or undefined when it is not a single-file
 * unified diff or does not apply exactly. The forward counterpart of reverseUnifiedDiff: used to
 * show a proposed edit as the file before and after, for an editor that draws its own diff.
 */
export function applyUnifiedDiff(patch: string, content: string): string | undefined {
  let parsed: diff.StructuredPatch[];
  try {
    parsed = diff.parsePatch(patch);
  } catch {
    return undefined;
  }
  if (parsed.length !== 1 || parsed[0].hunks.length === 0) return undefined;
  const result = diff.applyPatch(content, parsed[0], { fuzzFactor: 0 });
  return result === false ? undefined : result;
}
