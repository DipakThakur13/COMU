import { beforeEach, describe, expect, it } from "vitest";
import { SETTING_KEYS, SETTING_SPECS, type SettingValue, type WebviewToHostMessage } from "@comu/ui-state";
import { setVsCodeApi, useStore } from "../src/store/store.js";

let sent: WebviewToHostMessage[] = [];

const config = (hasWorkspace = true) => ({
  type: "config_update" as const,
  hasWorkspace,
  settings: SETTING_KEYS.map(key => {
    const defaultValue = SETTING_SPECS[key].default as SettingValue;
    return key === "agent.maxSteps" ? { key, defaultValue, user: 150, value: 150 } : { key, defaultValue, value: defaultValue };
  })
});

beforeEach(() => {
  sent = [];
  setVsCodeApi({ postMessage: m => sent.push(m), getState: () => undefined, setState: () => undefined });
  useStore.setState({ config: undefined, settingsRoute: "home", settingsScope: "user", ui: { ...useStore.getState().ui, settingsOpen: false } });
});

describe("settings in the store", () => {
  it("asks for the configuration as settings open, and keeps what the host reports", () => {
    useStore.getState().setSettingsOpen(true);
    expect(sent.map(m => m.type)).toEqual(["request_providers", "request_config"]);
    useStore.getState().applyHostMessage(config());
    expect(useStore.getState().config?.settings.find(s => s.key === "agent.maxSteps")?.value).toBe(150);
  });

  it("shows a change at once, sends it, and recomputes what applies", () => {
    useStore.getState().applyHostMessage(config());
    useStore.getState().updateSetting("agent.maxSteps", "workspace", 40);
    let steps = useStore.getState().config!.settings.find(s => s.key === "agent.maxSteps")!;
    expect(steps).toMatchObject({ user: 150, workspace: 40, value: 40 });
    expect(sent.at(-1)).toEqual({ type: "update_setting", key: "agent.maxSteps", scope: "workspace", value: 40 });

    useStore.getState().updateSetting("agent.maxSteps", "workspace");
    steps = useStore.getState().config!.settings.find(s => s.key === "agent.maxSteps")!;
    expect(steps.workspace).toBeUndefined();
    expect(steps.value).toBe(150);
    expect(sent.at(-1)).toEqual({ type: "update_setting", key: "agent.maxSteps", scope: "workspace" });
  });

  it("opens on the provider a deep link names, and on the home otherwise", () => {
    useStore.getState().applyHostMessage({ type: "open_settings", targetProviderId: "nvidia" });
    expect(useStore.getState().settingsRoute).toBe("provider:nvidia");
    expect(sent.map(m => m.type)).toContain("request_config");
    useStore.getState().setSettingsOpen(false);
    useStore.getState().setSettingsOpen(true);
    expect(useStore.getState().settingsRoute).toBe("home");
  });

  it("falls back to the user scope when the workspace closes", () => {
    useStore.getState().setSettingsScope("workspace");
    useStore.getState().applyHostMessage(config(false));
    expect(useStore.getState().settingsScope).toBe("user");
  });
});
