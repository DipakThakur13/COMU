import type { EditSpec } from "./edit_matching.js";

/**
 * edit_file's arguments as models actually send them.
 *
 * The schema asks for `edits: [{ oldText, newText }]`. Models trained on other agents' tools send
 * `old_string`/`new_string`, `old_text`/`new_text` or `search`/`replace`; put one edit at the top
 * level beside `path`; send `edits` as a JSON string, or as one object. Each of these used to fail
 * as "edits is empty", which told the model nothing, and it sent the same call again. These are
 * read as what they plainly mean. What still cannot be read gets a refusal that names what arrived
 * and shows the call that works.
 */

const OLD_KEYS = ["oldText", "old_text", "old_string", "oldString", "old_str", "search", "find", "original", "old"];
const NEW_KEYS = ["newText", "new_text", "new_string", "newString", "new_str", "replace", "replacement", "updated", "new"];
const ALL_KEYS = ["replaceAll", "replace_all"];

const EXAMPLE = `{"path":"src/index.ts","edits":[{"oldText":"app.listen(3000);","newText":"app.use('/orders', orderRoutes);\\napp.listen(3000);"}]}`;

export type EditArgs = { ok: true; edits: EditSpec[] } | { ok: false; problem: string };

function pick(source: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) if (key in source) return source[key];
  return undefined;
}

function hasAny(source: Record<string, unknown>, keys: string[]): boolean {
  return keys.some(key => key in source);
}

function parseMaybeJson(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (!text.startsWith("[") && !text.startsWith("{")) return value;
  try {
    return JSON.parse(text);
  } catch {
    return value;
  }
}

export function readEditArgs(args: unknown): EditArgs {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  let raw = parseMaybeJson(a.edits);
  // One edit at the top level, beside an absent or empty list.
  if ((raw === undefined || (Array.isArray(raw) && raw.length === 0)) && hasAny(a, OLD_KEYS)) raw = [a];
  if (raw && typeof raw === "object" && !Array.isArray(raw)) raw = [raw];

  const received = Object.keys(a).join(", ") || "nothing";
  if (!Array.isArray(raw) || raw.length === 0) {
    const writeHint = "content" in a ? ' It looks like a whole file: write_file takes {"path", "content"}.' : "";
    return {
      ok: false,
      problem: `edit_file needs "edits": a list of {"oldText", "newText"}, and got ${Array.isArray(raw) ? "an empty list" : `the keys ${received}`}.${writeHint} For example: ${EXAMPLE}`
    };
  }

  const edits: EditSpec[] = [];
  for (const [index, item] of raw.entries()) {
    const which = raw.length > 1 ? `edit ${index + 1}` : "the edit";
    const e = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const oldText = pick(e, OLD_KEYS);
    const newText = pick(e, NEW_KEYS);
    if (typeof oldText !== "string" || typeof newText !== "string") {
      const keys = Object.keys(e).join(", ") || "nothing";
      return { ok: false, problem: `In ${which}, "oldText" and "newText" must both be text, and it has ${keys}. For example: ${EXAMPLE}` };
    }
    if (oldText.length === 0) {
      return {
        ok: false,
        problem:
          `In ${which}, "oldText" is empty, so there is nowhere to put "newText". To add to a file, copy an existing line next to the place into ` +
          `"oldText" and write it again in "newText" with the addition. To write a whole file, use write_file.`
      };
    }
    const replaceAll = pick(e, ALL_KEYS);
    edits.push({ oldText, newText, ...(replaceAll === true ? { replaceAll: true } : {}) });
  }
  return { ok: true, edits };
}
