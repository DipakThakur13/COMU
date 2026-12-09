import type { ProviderConfig } from "@comu/protocol";
import type { SettingKey, SettingState, SettingValue } from "@comu/ui-state";
import type { IconName } from "../primitives/index.js";

/**
 * What the settings view says about each setting and where it lives. The shapes, defaults and
 * bounds are in @comu/ui-state's SETTING_SPECS, which the host also checks; this is only the copy.
 */

export type CategoryId = "models" | "permissions" | "agent" | "sandbox" | "local" | "mcp" | "advanced";

export interface Category {
  id: CategoryId;
  title: string;
  icon: IconName;
  blurb: string;
  /** The settings on its page, in order. */
  keys: SettingKey[];
}

export const CATEGORIES: Category[] = [
  { id: "models", title: "Models & providers", icon: "agent", blurb: "Connect providers and choose the model COMU starts with", keys: ["defaultModel"] },
  { id: "permissions", title: "Permissions", icon: "approval", blurb: "How much COMU may do without asking", keys: ["defaultAutonomy"] },
  { id: "agent", title: "Agent", icon: "plan", blurb: "Budgets, the repository outline and problem reports", keys: ["agent.maxSteps", "agent.maxMinutes", "repoMap.maxTokens", "diagnostics.afterEdits"] },
  { id: "sandbox", title: "Sandbox", icon: "shield", blurb: "How the commands COMU runs are confined", keys: ["sandbox.mode", "sandbox.network"] },
  { id: "local", title: "Local models", icon: "terminal", blurb: "The Ollama daemon and its context window", keys: ["ollama.endpoint", "ollama.contextLength"] },
  { id: "mcp", title: "MCP servers", icon: "worker", blurb: "Tools from Model Context Protocol servers", keys: ["mcp.servers"] },
  { id: "advanced", title: "Advanced", icon: "settings", blurb: "The runtime's address and VS Code's settings files", keys: ["runtime.baseUrl"] }
];

export function categoryOf(key: SettingKey): Category {
  return CATEGORIES.find(c => c.keys.includes(key)) ?? CATEGORIES[CATEGORIES.length - 1];
}

export interface Choice {
  label: string;
  description: string;
}

export interface SettingCopy {
  label: string;
  description: string;
  /** Shown after a number. */
  unit?: string;
  /** Words for an enum's values. */
  choices?: Record<string, Choice>;
  /** What a zero means, where it means something other than none. */
  zero?: string;
}

export const SETTING_COPY: Record<SettingKey, SettingCopy> = {
  defaultModel: {
    label: "Default model",
    description: "The model a new conversation starts with. You can change it in the prompt box at any time."
  },
  defaultAutonomy: {
    label: "Default permission",
    description: "What the prompt box starts with. Shift+Tab changes it for the conversation you are in.",
    choices: {
      ask: { label: "Ask before edits", description: "Every file change and command waits for you, with the diff or the exact command." },
      auto: { label: "Act without asking", description: "Edits and commands run straight away. A git push still asks." },
      readonly: { label: "Read only", description: "COMU reads and answers, and never writes a file or runs a command." }
    }
  },
  "agent.maxSteps": {
    label: "Most steps per message",
    description: "COMU stops and says so after this many model steps. Building from an empty folder takes dozens. Ask it to continue to carry on.",
    unit: "steps"
  },
  "agent.maxMinutes": {
    label: "Most minutes per message",
    description: "Time spent waiting for your approval does not count.",
    unit: "min"
  },
  "repoMap.maxTokens": {
    label: "Repository outline",
    description: "How much of an outline of the repository's definitions, most important first, each task's prompt can carry. Never more than a sixteenth of the model's context window.",
    unit: "tokens",
    zero: "Off"
  },
  "diagnostics.afterEdits": {
    label: "Report problems after edits",
    description: "After COMU changes a file, wait briefly for VS Code's language services and tell the model what they found, so it fixes what it broke."
  },
  "sandbox.mode": {
    label: "Sandbox",
    description: "In the sandbox the workspace is writable, the rest of the disk read-only, and your credentials hidden. A command that needs more asks first.",
    choices: {
      auto: { label: "Automatic", description: "Use the operating system's sandbox where this machine has one, and run unconfined where it does not." },
      required: { label: "Required", description: "Only ever run commands in the sandbox. Without one, each command asks before running outside it." },
      off: { label: "Off", description: "Run commands unconfined." }
    }
  },
  "sandbox.network": {
    label: "Network in the sandbox",
    description: "Let sandboxed commands reach the network, to install packages for example. Loopback always works, so tests can reach their own servers."
  },
  "ollama.endpoint": {
    label: "Ollama address",
    description: "Where the local Ollama daemon listens. OLLAMA_HOST is used while this is left at its default."
  },
  "ollama.contextLength": {
    label: "Context window",
    description: "Requested for local models. Larger windows need more memory; Ollama's own default is too small for agent work.",
    unit: "tokens",
    zero: "Automatic"
  },
  "mcp.servers": {
    label: "Servers",
    description: "Servers in your user settings run as yours. A workspace's servers run only after you approve each one, and never in an untrusted workspace."
  },
  "runtime.baseUrl": {
    label: "Runtime address",
    description: "Where the COMU runtime listens. It binds to this machine only and accepts only this session's token."
  }
};

/** A value in words, as the views and notes show it. */
export function formatSetting(key: SettingKey, value: SettingValue | undefined): string {
  const copy = SETTING_COPY[key];
  if (value === undefined) return "not set";
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (typeof value === "number") {
    if (value === 0 && copy.zero) return copy.zero;
    return `${value.toLocaleString("en-US")}${copy.unit ? ` ${copy.unit}` : ""}`;
  }
  if (typeof value === "string") {
    if (copy.choices?.[value]) return copy.choices[value].label;
    return value === "" ? "None" : value;
  }
  const count = Object.keys(value).length;
  return count === 0 ? "None" : `${count} server${count === 1 ? "" : "s"}`;
}

export function settingOf(config: { settings: SettingState[] } | undefined, key: SettingKey): SettingState | undefined {
  return config?.settings.find(s => s.key === key);
}

/** "http://127.0.0.1:11434" as "127.0.0.1:11434". */
export function hostOf(url: string): string {
  return url.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

export function modelName(providers: ProviderConfig[], id: string): string | undefined {
  for (const p of providers) {
    const m = p.models.find(model => model.id === id);
    if (m) return m.name;
  }
  return undefined;
}

/** One line under each category on the settings home: what it is set to now. */
export function categorySummary(id: CategoryId, config: { settings: SettingState[] } | undefined, providers: ProviderConfig[]): string {
  const value = (key: SettingKey) => settingOf(config, key)?.value;
  switch (id) {
    case "models": {
      const ready = providers.filter(p => (p.isLocal ? p.status === "CONNECTED" : p.hasCredential)).length;
      const model = value("defaultModel");
      const name = typeof model === "string" && model ? modelName(providers, model) ?? model : undefined;
      const connected = providers.length === 0 ? "No providers yet" : ready === 0 ? "None connected" : `${ready} connected`;
      return name ? `${connected} · starts with ${name}` : connected;
    }
    case "permissions":
      return config ? formatSetting("defaultAutonomy", value("defaultAutonomy")) : "";
    case "agent":
      return config ? `${formatSetting("agent.maxSteps", value("agent.maxSteps"))} · ${formatSetting("agent.maxMinutes", value("agent.maxMinutes"))}` : "";
    case "sandbox":
      return config ? `${formatSetting("sandbox.mode", value("sandbox.mode"))} · network ${value("sandbox.network") ? "on" : "off"}` : "";
    case "local": {
      const endpoint = value("ollama.endpoint");
      return typeof endpoint === "string" ? `Ollama at ${hostOf(endpoint)}` : "";
    }
    case "mcp": {
      const setting = settingOf(config, "mcp.servers");
      if (!setting) return "";
      const names = new Set([...Object.keys((setting.user as object) ?? {}), ...Object.keys((setting.workspace as object) ?? {})]);
      return names.size === 0 ? "None in settings" : `${names.size} in settings`;
    }
    case "advanced": {
      const runtime = value("runtime.baseUrl");
      return typeof runtime === "string" ? `Runtime at ${hostOf(runtime)}` : "";
    }
  }
}
