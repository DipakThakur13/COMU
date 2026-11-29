import { MENTIONED_WEIGHT, type ResolvedFocus } from "./focus.js";
import { isTestFile } from "./paths.js";

export { isTestFile } from "./paths.js";
import type { FileTags } from "./parser.js";

/**
 * Which definitions matter most, from who uses what.
 *
 * Files are nodes; a file that uses a name another file defines has an edge to it, weighted by how
 * often (square-rooted, so one file repeating a name a hundred times does not dominate) and by the
 * name: names the request mentions count ten times, long distinctive names (`parseConfig`,
 * `session_store`) ten times, private names (`_cache`) and names defined in many files (`get`,
 * `init`) a tenth, names of one or two characters a tenth, and a name reached through another (`items.push`) a tenth, since it says little
 * about which definition is meant. Definitions in test files count a tenth unless the task is about
 * them. PageRank over that graph, restarting at the files the task is about, ranks the
 * files; each file's rank flows along its edges to the definitions it uses, which ranks the
 * definitions. With nothing to focus on, every file is a starting point.
 *
 * This is Aider's repository map, the best idea in the field for orienting a model in a codebase,
 * kept deterministic: the same files and focus always give the same ranking, ties broken by path
 * and line.
 */

export interface RankedDefinition {
  file: string;
  /** Index into that file's definitions. */
  index: number;
  score: number;
}

export interface Ranking {
  definitions: RankedDefinition[];
  /** Every indexed file, most important first. */
  files: string[];
}

const DAMPING = 0.85;
const ITERATIONS = 100;
const TOLERANCE = 1e-12;
/** What a name reached through another counts for, against the same name used bare. */
const MEMBER_FACTOR = 0.1;
/**
 * Every file also "uses nothing in particular" with this weight. Without it a file whose only use
 * is one weak edge (`items.push`) would hand its whole rank along that edge; with it, it hands on
 * only its share, and the rest returns to where walks restart.
 */
const BASELINE = 1;
/** What a definition in a test file counts for, unless the task is about that file. */
const TEST_FACTOR = 0.1;
/** A focus this strong (the active file, a file the request names) puts the file's outline first. */
const STRONG_FOCUS = MENTIONED_WEIGHT;


export function nameWeight(name: string, definers: number, mentioned: boolean): number {
  let weight = 1;
  if (mentioned) weight *= 10;
  const snake = name.includes("_") && /[A-Za-z]/.test(name);
  const camel = /[A-Z]/.test(name) && /[a-z]/.test(name);
  if ((snake || camel) && name.length >= 8) weight *= 10;
  if (name.startsWith("_")) weight *= 0.1;
  // `e`, `id`, `fs`: as often a local or a parameter as anything defined.
  if (name.length <= 2) weight *= 0.1;
  if (definers > 5) weight *= 0.1;
  return weight;
}

export function rankDefinitions(tags: ReadonlyMap<string, FileTags>, focus: ResolvedFocus): Ranking {
  const files = [...tags.keys()].sort();
  const position = new Map(files.map((f, i) => [f, i]));

  // Who defines each name: at the top level, and as a member of something. An impl block holds
  // definitions; it does not define its type.
  const topLevel = new Map<string, number[]>();
  const nested = new Map<string, number[]>();
  const all = new Map<string, number>();
  const note = (map: Map<string, number[]>, name: string, file: number) => {
    const list = map.get(name);
    if (!list) map.set(name, [file]);
    else if (list[list.length - 1] !== file) list.push(file);
  };
  for (let i = 0; i < files.length; i++) {
    const seen = new Set<string>();
    for (const d of tags.get(files[i])!.definitions) {
      if (d.kind === "impl") continue;
      note(d.parent === undefined ? topLevel : nested, d.name, i);
      if (!seen.has(d.name)) {
        seen.add(d.name);
        all.set(d.name, (all.get(d.name) ?? 0) + 1);
      }
    }
  }

  /*
   * Edges: from the file that uses a name to each file that defines it.
   *
   * A bare name (an import, a call, a type) reaches top-level definitions: a local called `event` is
   * not a use of some class's `event` method. A name reached through another (`a.b`) reaches
   * top-level definitions too, at a tenth of the weight (Go's `pkg.Func`, Python's `mod.func`), and
   * reaches a method only in a file this one already uses something from: `q.push()` counts for
   * Queue's push in a file that imports Queue, and `items.push` in a file that does not, not at all.
   */
  const edges: Array<Array<{ to: number; name: string; weight: number }>> = files.map(() => []);
  const out = new Float64Array(files.length);
  const link = (from: number, name: string, count: unknown, defs: number[] | undefined, factor: number, only?: Set<number>) => {
    // Counts are checked: tags can come from a cache file on disk.
    if (!defs || typeof count !== "number" || !(count > 0)) return;
    const weight = nameWeight(name, all.get(name) ?? 1, focus.identifiers.has(name)) * factor * Math.sqrt(count);
    for (const to of defs) {
      if (to === from || (only && !only.has(to))) continue;
      edges[from].push({ to, name, weight });
      out[from] += weight;
    }
  };
  const byName = (a: [string, unknown], b: [string, unknown]) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  for (let from = 0; from < files.length; from++) {
    const t = tags.get(files[from])!;
    const members = Object.entries(t.members ?? {}).sort(byName);
    for (const [name, count] of Object.entries(t.references ?? {}).sort(byName)) link(from, name, count, topLevel.get(name), 1);
    for (const [name, count] of members) link(from, name, count, topLevel.get(name), MEMBER_FACTOR);
    const uses = new Set(edges[from].map(e => e.to));
    for (const [name, count] of members) link(from, name, count, nested.get(name), MEMBER_FACTOR, uses);
  }

  // Where a random walk restarts: the focus, or everywhere.
  const restart = new Float64Array(files.length);
  let focusTotal = 0;
  for (const [file, weight] of focus.files) {
    const i = position.get(file);
    if (i === undefined || weight <= 0) continue;
    restart[i] += weight;
    focusTotal += weight;
  }
  if (focusTotal > 0) for (let i = 0; i < restart.length; i++) restart[i] /= focusTotal;
  else restart.fill(files.length > 0 ? 1 / files.length : 0);

  let rank = Float64Array.from(restart);
  for (let iteration = 0; iteration < ITERATIONS; iteration++) {
    const next = new Float64Array(files.length);
    let dangling = 0;
    for (let from = 0; from < files.length; from++) {
      const total = out[from] + BASELINE;
      dangling += (rank[from] * BASELINE) / total;
      for (const e of edges[from]) next[e.to] += (DAMPING * rank[from] * e.weight) / total;
    }
    let delta = 0;
    for (let i = 0; i < files.length; i++) {
      next[i] += (1 - DAMPING) * restart[i] + DAMPING * dangling * restart[i];
      delta += Math.abs(next[i] - rank[i]);
    }
    rank = next;
    if (delta < TOLERANCE) break;
  }

  // Each file's rank, shared out along its edges, scores the (file, name) pairs it points at.
  const pairScore = new Map<string, number>();
  for (let from = 0; from < files.length; from++) {
    for (const e of edges[from]) {
      const key = `${e.to}\u0000${e.name}`;
      pairScore.set(key, (pairScore.get(key) ?? 0) + (rank[from] * e.weight) / (out[from] + BASELINE));
    }
  }
  let top = 0;
  for (const v of pairScore.values()) top = Math.max(top, v);

  const ranked: RankedDefinition[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const defs = tags.get(file)!.definitions;
    const inFocus = focus.files.has(file);
    const testFile = isTestFile(file);
    defs.forEach((d, index) => {
      let score = pairScore.get(`${i}\u0000${d.name}`) ?? 0;
      // A name the request spells as code is shown wherever it is defined, first.
      if (focus.distinctive.has(d.name) && d.kind !== "impl") score += top + rank[i];
      // Everything else in a file still has a place, behind what is used: earlier in important
      // files, top-level before nested. The file the request names or the editor shows is not in
      // the model's context, so its own outline ranks with the most used definitions; other
      // focused files (open, or read earlier) come next.
      const depth = d.parent === undefined ? 1 : 2;
      const weight = focus.files.get(file) ?? 0;
      score += (rank[i] * (weight >= STRONG_FOCUS ? 1 : inFocus ? 1e-2 : 1e-5)) / depth;
      if (testFile && !inFocus) score *= TEST_FACTOR;
      ranked.push({ file, index, score });
    });
  }
  ranked.sort((a, b) => b.score - a.score || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || a.index - b.index);

  const order = files.map((f, i) => ({ f, r: rank[i] })).sort((a, b) => b.r - a.r || (a.f < b.f ? -1 : 1));
  return { definitions: ranked, files: order.map(o => o.f) };
}
