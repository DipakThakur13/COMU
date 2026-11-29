/**
 * Glob patterns, as people type them.
 *
 *   *.ts               a name at any depth (a pattern without "/" matches the file name)
 *   src/**\/*.test.ts   a path from the search root; ** spans any number of directories
 *   *.{ts,tsx}         alternatives
 *   file?.[jt]s        one character, a character class
 *
 * Matching is against forward-slash paths relative to the search root, case-sensitive, as git and
 * ripgrep do. No negation and no escaping: a pattern is a question about file names, not a policy.
 */

/** Directories never walked: generated, vendored, or version-control internals. */
export const IGNORED_DIRS: ReadonlySet<string> = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  "target"
]);

export interface CompiledGlob {
  test(relativePath: string): boolean;
}

export function compileGlob(pattern: string): CompiledGlob {
  const trimmed = pattern.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!trimmed) throw new Error("Empty glob pattern");
  const nameOnly = !trimmed.includes("/");
  const re = new RegExp(`^${toRegExp(trimmed)}$`);
  return {
    test(relativePath: string) {
      const p = relativePath.replace(/\\/g, "/");
      return re.test(nameOnly ? p.slice(p.lastIndexOf("/") + 1) : p);
    }
  };
}

function toRegExp(glob: string): string {
  let out = "";
  let i = 0;
  let inGroup = 0;
  while (i < glob.length) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        // "**/" matches zero or more directories; a trailing "**" matches everything below.
        if (glob[i + 2] === "/") {
          out += "(?:[^/]+/)*";
          i += 3;
        } else {
          out += ".*";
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
      const close = glob.indexOf("]", i + 1);
      if (close < 0) {
        out += "\\[";
        i++;
      } else {
        let cls = glob.slice(i + 1, close).replace(/\\/g, "\\\\");
        if (cls.startsWith("!")) cls = `^${cls.slice(1)}`;
        out += `[${cls}]`;
        i = close + 1;
      }
    } else if (c === "{") {
      out += "(?:";
      inGroup++;
      i++;
    } else if (c === "}" && inGroup > 0) {
      out += ")";
      inGroup--;
      i++;
    } else if (c === "," && inGroup > 0) {
      out += "|";
      i++;
    } else {
      out += c.replace(/[.+^$()|\\/]/g, m => `\\${m}`);
      i++;
    }
  }
  if (inGroup > 0) throw new Error(`Unclosed "{" in glob pattern: ${glob}`);
  return out;
}
