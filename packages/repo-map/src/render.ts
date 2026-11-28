import { estimateTokens } from "@comu/context-engine";
import type { FileTags } from "./parser.js";
import type { Ranking } from "./rank.js";

/**
 * The map as the model reads it: files in path order, each definition on its own line with the
 * line number it starts at, methods indented under their class.
 *
 *   src/auth/session.ts:
 *     12: export class SessionStore
 *     30:   async refresh(token: string): Promise<Session>
 *   src/auth/token.ts
 *
 * The line numbers are there to be used: read_file with a range lands on the definition. A method
 * is never shown without the class it belongs to. The most important definitions that fit the
 * budget are shown, then, if room is left, the names of other important files.
 */

export interface RenderedMap {
  text: string;
  tokens: number;
  filesShown: number;
  symbolsShown: number;
}

/** Bare file names listed after the definitions, at most. */
const MAX_BARE_FILES = 100;

export function renderMap(ranking: Ranking, tags: ReadonlyMap<string, FileTags>, maxTokens: number): RenderedMap {
  const empty = { text: "", tokens: 0, filesShown: 0, symbolsShown: 0 };
  if (maxTokens <= 0 || ranking.files.length === 0) return empty;

  // The largest number of top-ranked definitions whose map fits. A line costs at least a few
  // tokens, so no more than maxTokens definitions can ever fit.
  let lo = 0;
  let hi = Math.min(ranking.definitions.length, maxTokens);
  let best = renderSelection(ranking, tags, 0, []);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const attempt = renderSelection(ranking, tags, mid, []);
    if (attempt.tokens <= maxTokens) {
      lo = mid;
      best = attempt;
    } else {
      hi = mid - 1;
    }
  }

  // Room left: the names of the most important files not already shown.
  const shown = new Set(best.files);
  const bare: string[] = [];
  let estimate = best.tokens;
  for (const file of ranking.files) {
    if (bare.length >= MAX_BARE_FILES) break;
    if (shown.has(file)) continue;
    const cost = estimateTokens(`${file}\n`);
    if (estimate + cost > maxTokens) break;
    bare.push(file);
    estimate += cost;
  }
  let final = bare.length > 0 ? renderSelection(ranking, tags, lo, bare) : best;
  while (final.tokens > maxTokens && bare.length > 0) {
    bare.pop();
    final = renderSelection(ranking, tags, lo, bare);
  }
  if (!final.text) return empty;
  return { text: final.text, tokens: final.tokens, filesShown: final.files.length, symbolsShown: final.symbols };
}

function renderSelection(ranking: Ranking, tags: ReadonlyMap<string, FileTags>, count: number, bare: string[]) {
  const chosen = new Map<string, Set<number>>();
  for (const r of ranking.definitions.slice(0, count)) {
    const defs = tags.get(r.file)!.definitions;
    let set = chosen.get(r.file);
    if (!set) chosen.set(r.file, (set = new Set()));
    // The definition and everything it sits inside.
    for (let i: number | undefined = r.index; i !== undefined; i = defs[i].parent) set.add(i);
  }
  for (const file of bare) if (!chosen.has(file)) chosen.set(file, new Set());

  const lines: string[] = [];
  let symbols = 0;
  const files = [...chosen.keys()].sort();
  for (const file of files) {
    const indices = [...chosen.get(file)!].sort((a, b) => a - b);
    if (indices.length === 0) {
      lines.push(file);
      continue;
    }
    lines.push(`${file}:`);
    const defs = tags.get(file)!.definitions;
    for (const i of indices) {
      let depth = 0;
      for (let p = defs[i].parent; p !== undefined; p = defs[p].parent) depth++;
      lines.push(`  ${"  ".repeat(depth)}${defs[i].line}: ${defs[i].signature}`);
      symbols++;
    }
  }
  const text = lines.join("\n");
  return { text, tokens: text ? estimateTokens(text) : 0, files, symbols };
}
