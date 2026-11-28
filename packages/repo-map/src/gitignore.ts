/**
 * The subset of .gitignore that decides what a repository considers its own source.
 *
 *   build/        a directory anywhere below the file (trailing "/": directories only)
 *   *.gen.ts      a name anywhere below the file
 *   /out          anchored: only directly beside the .gitignore (any "/" but a trailing one anchors)
 *   src/**\/tmp   "**" spans directories
 *   !keep.ts      a later negation re-includes
 *
 * Rules apply below the directory of the file that holds them, and a deeper file's rules come after
 * its parents', so they win. As in git, nothing inside an ignored directory can be re-included: the
 * walk never enters it. Escapes and the rarer forms are not supported; a pattern that cannot be read
 * is skipped rather than guessed at.
 */

export interface IgnoreRule {
  /** Directory of the .gitignore, relative to the root, "" for the root. */
  base: string;
  regex: RegExp;
  anchored: boolean;
  negate: boolean;
  dirOnly: boolean;
}

export function parseGitignore(text: string, base: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.replace(/\s+$/, "");
    if (!line || line.startsWith("#")) continue;
    let negate = false;
    if (line.startsWith("!")) {
      negate = true;
      line = line.slice(1);
    }
    let dirOnly = false;
    if (line.endsWith("/")) {
      dirOnly = true;
      line = line.slice(0, -1);
    }
    if (!line || line.includes("\\")) continue;
    const anchored = line.includes("/");
    line = line.replace(/^\//, "");
    try {
      rules.push({ base, regex: new RegExp(`^${toRegExp(line)}$`), anchored, negate, dirOnly });
    } catch {
      // unreadable pattern: skipped
    }
  }
  return rules;
}

/** Whether a path (relative to the root, forward slashes) is ignored by the rules in force. */
export function isIgnored(rules: readonly IgnoreRule[], relativePath: string, isDirectory: boolean): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDirectory) continue;
    let subject: string;
    if (rule.base) {
      if (!relativePath.startsWith(`${rule.base}/`)) continue;
      subject = relativePath.slice(rule.base.length + 1);
    } else {
      subject = relativePath;
    }
    if (!rule.anchored) subject = subject.slice(subject.lastIndexOf("/") + 1);
    if (rule.regex.test(subject)) ignored = !rule.negate;
  }
  return ignored;
}

function toRegExp(glob: string): string {
  let out = "";
  let i = 0;
  while (i < glob.length) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const atStart = i === 0 || glob[i - 1] === "/";
        if (atStart && glob[i + 2] === "/") {
          out += "(?:[^/]+/)*";
          i += 3;
        } else if (atStart && i + 2 === glob.length) {
          out += ".*";
          i += 2;
        } else {
          out += "[^/]*";
          i += 2;
        }
      } else {
        out += "[^/]*";
        i++;
      }
    } else if (c === "?") {
      out += "[^/]";
      i++;
    } else if (c === "[") {
      const close = glob.indexOf("]", i + 2);
      if (close < 0) {
        out += "\\[";
        i++;
      } else {
        let cls = glob.slice(i + 1, close);
        if (cls.startsWith("!")) cls = `^${cls.slice(1)}`;
        out += `[${cls.replace(/\\/g, "\\\\")}]`;
        i = close + 1;
      }
    } else {
      out += c.replace(/[.+^${}()|\\]/g, "\\$&");
      i++;
    }
  }
  return out;
}
