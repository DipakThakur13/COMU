/**
 * COMU's settings, as the panel's settings view and the extension host both know them.
 *
 * The host owns the values (they live in VS Code's configuration, at user and workspace scope);
 * the panel shows them and asks for changes. Both sides import this one table, so the panel can
 * only ask for a setting the host will accept, and the host checks every value against the same
 * shape before writing it. Keys are relative to the `comu.` section.
 */

export type SettingScope = "user" | "workspace";
export type SettingValue = string | number | boolean | Record<string, unknown>;

type Spec =
  | { type: "boolean"; default: boolean }
  | { type: "integer"; default: number; min: number; max: number }
  | { type: "enum"; default: string; values: readonly string[] }
  | { type: "string"; default: string; format?: "url" | "model" }
  | { type: "object"; default: Record<string, unknown> };

export type SettingSpec = Spec & {
  /**
   * Whether the panel may write it. Some are shown and edited in VS Code's own settings file only:
   * the runtime's address (the panel talks through it) and MCP servers (structured, and a
   * workspace's are approved one by one).
   */
  panelEditable: boolean;
};

export const SETTING_SPECS = {
  defaultModel: { type: "string", default: "", format: "model", panelEditable: true },
  defaultAutonomy: { type: "enum", default: "ask", values: ["ask", "auto", "readonly"], panelEditable: true },
  "agent.maxSteps": { type: "integer", default: 100, min: 5, max: 1000, panelEditable: true },
  "agent.maxMinutes": { type: "integer", default: 30, min: 1, max: 120, panelEditable: true },
  "repoMap.maxTokens": { type: "integer", default: 2048, min: 0, max: 16384, panelEditable: true },
  "diagnostics.afterEdits": { type: "boolean", default: true, panelEditable: true },
  "sandbox.mode": { type: "enum", default: "auto", values: ["auto", "required", "off"], panelEditable: true },
  "sandbox.network": { type: "boolean", default: false, panelEditable: true },
  "ollama.endpoint": { type: "string", default: "http://127.0.0.1:11434", format: "url", panelEditable: true },
  "ollama.contextLength": { type: "integer", default: 0, min: 0, max: 1048576, panelEditable: true },
  "mcp.servers": { type: "object", default: {}, panelEditable: false },
  "runtime.baseUrl": { type: "string", default: "http://127.0.0.1:3456", format: "url", panelEditable: false }
} as const satisfies Record<string, SettingSpec>;

export type SettingKey = keyof typeof SETTING_SPECS;
export const SETTING_KEYS = Object.keys(SETTING_SPECS) as SettingKey[];

export function isSettingKey(key: unknown): key is SettingKey {
  return typeof key === "string" && Object.prototype.hasOwnProperty.call(SETTING_SPECS, key);
}

/** One setting as it stands: what applies, its default, and what each scope sets, if anything. */
export interface SettingState {
  key: SettingKey;
  /** What applies now: the workspace's value, else the user's, else the default. */
  value: SettingValue;
  defaultValue: SettingValue;
  user?: SettingValue;
  workspace?: SettingValue;
}

/**
 * Why a value cannot be written to a setting, or undefined when it can. The host refuses anything
 * this rejects; the panel uses it to say what is wrong before asking.
 */
export function settingValueProblem(key: SettingKey, value: unknown): string | undefined {
  const spec: SettingSpec = SETTING_SPECS[key];
  switch (spec.type) {
    case "boolean":
      return typeof value === "boolean" ? undefined : "Must be on or off.";
    case "integer":
      if (typeof value !== "number" || !Number.isInteger(value)) return "Must be a whole number.";
      if (value < spec.min || value > spec.max) return `Must be from ${spec.min.toLocaleString("en-US")} to ${spec.max.toLocaleString("en-US")}.`;
      return undefined;
    case "enum":
      return typeof value === "string" && spec.values.includes(value) ? undefined : `Must be one of ${spec.values.join(", ")}.`;
    case "string":
      if (typeof value !== "string") return "Must be text.";
      if (value.length > 2048) return "Too long.";
      if (spec.format === "url") {
        if (!/^https?:\/\/[^\s]+$/i.test(value.trim())) return "Must be an http:// or https:// address.";
        try {
          new URL(value.trim());
        } catch {
          return "Not a valid address.";
        }
      }
      if (spec.format === "model" && /\s/.test(value)) return "A model id has no spaces.";
      return undefined;
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value) ? undefined : "Must be an object.";
  }
}

/** Whether a setting has a value of its own at this scope. */
export function setAt(setting: SettingState, scope: SettingScope): boolean {
  return (scope === "user" ? setting.user : setting.workspace) !== undefined;
}
