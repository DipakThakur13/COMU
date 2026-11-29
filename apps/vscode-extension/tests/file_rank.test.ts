import { describe, expect, it } from "vitest";
import { bestMatches, rankMatch } from "../src/workspace/file_rank.js";

const FILES = ["src/auth/login.ts", "src/auth/logout.ts", "tests/auth/login.test.ts", "src/api/orders.ts", "docs/login-flow.md", "package.json"];

describe("@ file mentions", () => {
  it("puts a file whose name is what was typed first, then names that start with it", () => {
    expect(bestMatches(FILES, "login.ts")[0]).toBe("src/auth/login.ts");
    expect(bestMatches(FILES, "log")).toEqual(["src/auth/login.ts", "docs/login-flow.md", "src/auth/logout.ts", "tests/auth/login.test.ts"]);
  });

  it("matches a folder in the path, and letters in order as a fuzzy finder does", () => {
    expect(bestMatches(FILES, "api/")).toEqual(["src/api/orders.ts"]);
    expect(rankMatch("src/auth/login.ts", "authlg")).toBe(4);
    expect(rankMatch("src/auth/login.ts", "zzz")).toBeUndefined();
  });

  it("accepts a Windows separator in what was typed", () => {
    expect(bestMatches(FILES, "auth\\login")).toContain("src/auth/login.ts");
  });

  it("offers the shallowest files when nothing has been typed, and never more than ten", () => {
    const many = Array.from({ length: 30 }, (_, i) => `src/f${i}.ts`);
    expect(bestMatches([...many, "README.md"], "")[0]).toBe("README.md");
    expect(bestMatches(many, "f")).toHaveLength(10);
  });
});
