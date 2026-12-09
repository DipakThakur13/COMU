import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SETTING_KEYS, SETTING_SPECS, isSettingKey, settingValueProblem } from "../src/settings.js";

type Declared = Record<string, { type: string; default: unknown; enum?: string[]; minimum?: number; maximum?: number }>;
const manifest = JSON.parse(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../apps/vscode-extension/package.json"), "utf8")
) as { contributes: { configuration: { properties: Declared } | Array<{ properties: Declared }> } };
// One section or several (VS Code shows each section as a level of COMU's settings): all of them.
const sections = [manifest.contributes.configuration].flat();
const declared: Declared = Object.assign({}, ...sections.map(section => section.properties));

describe("settings table", () => {
  it("covers exactly the settings the extension declares", () => {
    expect(SETTING_KEYS.map(k => `comu.${k}`).sort()).toEqual(Object.keys(declared).sort());
  });

  it("agrees with the manifest on every default, choice and bound", () => {
    for (const key of SETTING_KEYS) {
      const spec = SETTING_SPECS[key];
      const entry = declared[`comu.${key}`];
      expect(spec.default, key).toEqual(entry.default);
      if (spec.type === "enum") expect([...spec.values], key).toEqual(entry.enum);
      if (spec.type === "integer") {
        expect(spec.min, key).toBe(entry.minimum ?? spec.min);
        if (entry.maximum !== undefined) expect(spec.max, key).toBe(entry.maximum);
      }
    }
  });

  it("recognises only its own keys", () => {
    expect(isSettingKey("agent.maxSteps")).toBe(true);
    expect(isSettingKey("comu.agent.maxSteps")).toBe(false);
    expect(isSettingKey("toString")).toBe(false);
    expect(isSettingKey(42)).toBe(false);
  });

  it("refuses values of the wrong shape or out of range, and says why", () => {
    expect(settingValueProblem("agent.maxSteps", 50)).toBeUndefined();
    expect(settingValueProblem("agent.maxSteps", 4)).toMatch(/from 5 to 1,000/);
    expect(settingValueProblem("agent.maxSteps", 10.5)).toMatch(/whole number/);
    expect(settingValueProblem("agent.maxSteps", "50")).toMatch(/whole number/);
    expect(settingValueProblem("sandbox.mode", "off")).toBeUndefined();
    expect(settingValueProblem("sandbox.mode", "none")).toMatch(/one of/);
    expect(settingValueProblem("sandbox.network", 1)).toMatch(/on or off/);
    expect(settingValueProblem("ollama.endpoint", "http://localhost:11434")).toBeUndefined();
    expect(settingValueProblem("ollama.endpoint", "file:///etc/passwd")).toMatch(/http/);
    expect(settingValueProblem("defaultModel", "nvidia/a model")).toMatch(/no spaces/);
    expect(settingValueProblem("defaultModel", "")).toBeUndefined();
  });

  it("keeps the runtime address and MCP servers out of the panel's reach", () => {
    expect(SETTING_SPECS["runtime.baseUrl"].panelEditable).toBe(false);
    expect(SETTING_SPECS["mcp.servers"].panelEditable).toBe(false);
  });
});
