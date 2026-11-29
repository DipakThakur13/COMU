import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { LANGUAGES } from "../src/languages";
import { locateGrammars } from "../src/parser";

const require = createRequire(__filename);
const { copyGrammars, GRAMMARS } = require("../scripts/copy_grammars.js");

describe("the grammars a bundle ships", () => {
  it("are exactly the ones the map's languages use", () => {
    expect([...new Set(LANGUAGES.map(l => l.grammar))].sort()).toEqual([...GRAMMARS].sort());
  });

  it("copy to a folder the map can load from, with the licence", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "comu-grammars-"));
    try {
      copyGrammars(dir);
      expect(fs.readdirSync(dir).sort()).toEqual([...GRAMMARS, "tree-sitter.js", "tree-sitter.wasm", "LICENSE", "cgmanifest.json"].sort());
      expect(locateGrammars(dir)).toBe(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
