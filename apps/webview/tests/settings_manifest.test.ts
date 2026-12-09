import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CATEGORIES } from "../src/components/settings/catalog";

/**
 * VS Code's own settings editor shows COMU's settings in the sections the extension declares, one
 * level each under COMU. They are the panel's categories, in the panel's order, holding the same
 * settings in the same order, so a setting is found in the same place from either side.
 */
const manifest = JSON.parse(readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../vscode-extension/package.json"), "utf8")) as {
  contributes: { configuration: Array<{ title: string; order: number; properties: Record<string, { order?: number }> }> };
};

describe("VS Code's settings editor", () => {
  it("groups COMU's settings as the panel does", () => {
    const sections = [...manifest.contributes.configuration].sort((a, b) => a.order - b.order);
    expect(sections.map(s => s.title)).toEqual(CATEGORIES.map(c => c.title));
    for (const [i, section] of sections.entries()) {
      const keys = Object.entries(section.properties)
        .sort(([, a], [, b]) => (a.order ?? 0) - (b.order ?? 0))
        .map(([key]) => key);
      expect(keys, section.title).toEqual(CATEGORIES[i].keys.map(k => `comu.${k}`));
    }
  });
});
