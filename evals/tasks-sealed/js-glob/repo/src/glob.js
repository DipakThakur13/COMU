/** A regular expression for a glob pattern. */
export function globToRegExp(pattern) {
  return new RegExp("^" + pattern.replace(/\*/g, ".*").replace(/\?/g, ".") + "$");
}

/** Whether a path matches a glob pattern. */
export function matches(pattern, path) {
  return globToRegExp(pattern).test(path);
}
