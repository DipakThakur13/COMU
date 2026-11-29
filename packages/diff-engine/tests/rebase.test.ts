import { describe, it, expect } from "vitest";
import { rebaseChange } from "../src/rebase";

const lines = (...l: string[]) => l.join("\n") + "\n";

describe("carrying a worker's change onto the file as it is now", () => {
  const base = lines("a", "b", "c", "d", "e", "f", "g", "h", "i", "j");
  const proposed = lines("a", "B", "c", "d", "e", "f", "g", "h", "i", "j");

  it("is the proposal itself when nothing changed meanwhile", () => {
    expect(rebaseChange(base, proposed, base)).toBe(proposed);
  });

  it("applies cleanly when the other change is elsewhere in the file", () => {
    const current = lines("a", "b", "c", "d", "e", "f", "g", "h", "i", "J");
    expect(rebaseChange(base, proposed, current)).toBe(lines("a", "B", "c", "d", "e", "f", "g", "h", "i", "J"));
  });

  it("refuses when the other change touches the same lines, rather than guess", () => {
    const current = lines("a", "beta", "c", "d", "e", "f", "g", "h", "i", "j");
    expect(rebaseChange(base, proposed, current)).toBeUndefined();
  });

  it("knows a change that is already there", () => {
    expect(rebaseChange(base, proposed, proposed)).toBe(proposed);
  });
});
