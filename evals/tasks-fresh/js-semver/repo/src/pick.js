import { compare } from "./semver.js";

// The highest of the versions given.
export function latest(versions) {
  return [...versions].sort(compare).at(-1);
}
