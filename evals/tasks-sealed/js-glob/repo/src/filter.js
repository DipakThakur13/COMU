import { matches } from "./glob.js";

/** The files to copy: those matching an include pattern (all, when there are none) and no exclude pattern. */
export function filterFiles(files, { include = [], exclude = [] } = {}) {
  return files.filter(
    f => (include.length === 0 || include.some(p => matches(p, f))) && !exclude.some(p => matches(p, f))
  );
}
