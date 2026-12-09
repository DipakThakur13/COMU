// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import type { ProviderConfig } from "@comu/protocol";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SETTING_KEYS, SETTING_SPECS, type SettingKey, type SettingValue } from "@comu/ui-state";
import { SettingsView } from "../src/components/settings/SettingsView.js";
import { ProviderCard, formatCheckedAt } from "../src/components/settings/ProviderCard.js";

afterEach(() => cleanup());

const cloud: ProviderConfig = {
  providerId: "experiential",
  displayName: "GPT-6 Astra (Experiential Labs)",
  description: "Frontier reasoning and coding with a 1.05M token context window.",
  endpoint: "https://api.experientiallabs.ai/v1",
  enabled: true,
  hasCredential: false,
  isLocal: false,
  status: "NOT_CONFIGURED",
  models: [{ id: "gpt-6-astra", name: "GPT-6 Astra", contextTokens: 1_050_000 }]
};

const local: ProviderConfig = {
  providerId: "ollama",
  displayName: "Ollama (Local)",
  endpoint: "http://127.0.0.1:11434",
  enabled: true,
  hasCredential: true,
  isLocal: true,
  status: "CONNECTED",
  models: [{ id: "ollama:qwen2.5-coder", name: "Qwen 2.5 Coder (Local)", contextTokens: 8192 }]
};

function card(provider: ProviderConfig, over: Partial<React.ComponentProps<typeof ProviderCard>> = {}) {
  return render(
    <ProviderCard
      provider={provider}
      testing={false}
      onSave={() => {}}
      onRemove={() => {}}
      onTest={() => {}}
      {...over}
    />
  );
}

describe("ProviderCard", () => {
  it("names the provider and states its connection status in words", () => {
    card(cloud);
    expect(screen.getByRole("heading", { name: "GPT-6 Astra (Experiential Labs)" })).toBeTruthy();
    expect(screen.getByText("No key yet")).toBeTruthy();
    expect(screen.getByText("Cloud")).toBeTruthy();
  });

  it("distinguishes a rejected key from an unreachable endpoint", () => {
    const { rerender } = card({ ...cloud, status: "INVALID_CREDENTIAL" });
    expect(screen.getByText("Key rejected")).toBeTruthy();
    rerender(
      <ProviderCard
        provider={{ ...cloud, status: "CONNECTION_ERROR" }}
        testing={false}
        onSave={() => {}}
        onRemove={() => {}}
        onTest={() => {}}
      />
    );
    expect(screen.getByText("Unreachable")).toBeTruthy();
  });

  it("offers a key and endpoint for a cloud provider, and no key field for a local one", () => {
    const { unmount } = card(cloud);
    expect(screen.getByLabelText("API key")).toBeTruthy();
    expect(screen.getByLabelText("Endpoint")).toBeTruthy();
    unmount();

    card(local);
    expect(screen.queryByLabelText("API key")).toBeNull();
    expect(screen.getByText("No key needed")).toBeTruthy();
    const address = screen.getByLabelText("Daemon address") as HTMLInputElement;
    expect(address.value).toBe("http://127.0.0.1:11434");
    expect(address.readOnly).toBe(true);
  });

  it("masks the key and never echoes it as text anywhere in the card", () => {
    const { container } = card(cloud);
    const input = screen.getByLabelText("API key") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "sk-secret-value" } });

    // The field itself necessarily holds what was typed; what must never happen is the key
    // appearing as rendered text, in a status line, a label or the model list.
    expect(input.type).toBe("password");
    expect(container.textContent).not.toContain("sk-secret-value");
    expect(screen.queryByText(/sk-secret-value/)).toBeNull();
  });

  it("never renders a stored key back to the panel", () => {
    // The host reports only whether a credential exists, never its value.
    const { container } = card({ ...cloud, hasCredential: true, status: "CONNECTED" });
    const input = screen.getByLabelText("API key") as HTMLInputElement;
    expect(input.value).toBe("");
    expect(input.placeholder).toMatch(/A key is saved/);
    expect(container.textContent).not.toMatch(/sk-/);
  });

  it("cannot save an empty key, and saves the key with the endpoint", () => {
    const onSave = vi.fn();
    card(cloud, { onSave });
    const save = screen.getByRole("button", { name: /Save/ });
    expect(save.hasAttribute("disabled")).toBe(true);

    fireEvent.change(screen.getByLabelText("API key"), { target: { value: " sk-abc " } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));
    expect(onSave).toHaveBeenCalledWith("sk-abc", "https://api.experientiallabs.ai/v1");
  });

  it("offers Remove only when a key is actually stored", () => {
    const { unmount } = card(cloud);
    expect(screen.queryByRole("button", { name: /Remove key/ })).toBeNull();
    unmount();
    card({ ...cloud, hasCredential: true, status: "CONNECTED" });
    expect(screen.getByRole("button", { name: /Remove key/ })).toBeTruthy();
  });

  it("reports a test result, including why it failed", () => {
    const { unmount } = card(cloud, { testResult: { provider: "experiential", status: "CONNECTED", latencyMs: 240, model: "gpt-6-astra" } });
    expect(screen.getByRole("status").textContent).toContain("Reachable in 240ms");
    unmount();

    card(cloud, { testResult: { provider: "experiential", status: "CONNECTION_ERROR", message: "Could not reach the endpoint." } });
    expect(screen.getByRole("status").textContent).toContain("Could not reach the endpoint.");
  });

  it("never shows a saved key that nothing has probed as connected", () => {
    card({ ...cloud, hasCredential: true, status: "UNCHECKED" });
    expect(screen.getByText("Not checked")).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
  });

  it("derives the badge and the result from the same probe, and says when it ran", () => {
    const checkedAt = new Date().toISOString();
    const { container } = card({
      ...cloud,
      hasCredential: true,
      status: "TIMEOUT",
      lastCheck: { provider: "experiential", status: "TIMEOUT", message: "Connection timed out after 15 seconds.", checkedAt }
    });
    // The reported defect: a green badge above "timed out". Both now read from one record.
    expect(screen.getByText("Timed out")).toBeTruthy();
    expect(screen.queryByText("Connected")).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("timed out after 15 seconds");
    const time = container.querySelector("time");
    expect(time?.getAttribute("dateTime")).toBe(checkedAt);
    expect(time?.textContent).toMatch(/^Checked /);
  });

  it("prefers whichever of the reply and the recorded probe finished later", () => {
    card(
      {
        ...cloud,
        hasCredential: true,
        status: "CONNECTED",
        lastCheck: { provider: "experiential", status: "CONNECTED", latencyMs: 300, checkedAt: "2026-09-23T10:05:00.000Z" }
      },
      { testResult: { provider: "experiential", status: "TIMEOUT", message: "Older failure.", checkedAt: "2026-09-23T10:00:00.000Z" } }
    );
    expect(screen.getByRole("status").textContent).toContain("Reachable in 300ms");
  });

  it("dates a check from an earlier day, not only the time", () => {
    const now = new Date(2026, 8, 23, 12, 0);
    expect(formatCheckedAt(new Date(2026, 8, 23, 9, 30).toISOString(), now)).not.toMatch(/Sep|23/);
    expect(formatCheckedAt(new Date(2026, 8, 21, 9, 30).toISOString(), now)).toMatch(/21/);
  });

  it("expands the rest of the model list instead of labelling it", () => {
    const models = Array.from({ length: 7 }, (_, i) => ({ id: `m${i}`, name: `Model ${i}` }));
    card({ ...cloud, models });
    expect(screen.queryByText("Model 6")).toBeNull();
    const more = screen.getByRole("button", { name: "Show 3 more" });
    expect(more.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(more);
    expect(screen.getByText("Model 6")).toBeTruthy();
    const fewer = screen.getByRole("button", { name: "Show fewer" });
    expect(fewer.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(fewer);
    expect(screen.queryByText("Model 6")).toBeNull();
  });

  it("keeps Remove key out of the row that holds Save", () => {
    card({ ...cloud, hasCredential: true, status: "UNCHECKED" });
    const save = screen.getByRole("button", { name: /Save/ });
    const remove = screen.getByRole("button", { name: /Remove key/ });
    expect(save.parentElement).not.toBe(remove.parentElement);
    expect(save.parentElement?.contains(remove)).toBe(false);
  });

  it("shows testing in progress rather than leaving the button silent", () => {
    card(cloud, { testing: true });
    const button = screen.getByRole("button", { name: /Testing/ });
    expect(button.hasAttribute("disabled")).toBe(true);
  });
});

describe("SettingsView", () => {
  const providers = [cloud, local, { ...cloud, providerId: "openai", displayName: "OpenAI-Compatible", hasCredential: true, status: "CONNECTED" as const }];
  const noop = () => {};

  function settingsConfig(over: Partial<Record<SettingKey, { user?: SettingValue; workspace?: SettingValue }>> = {}) {
    return {
      hasWorkspace: true,
      settings: SETTING_KEYS.map(key => {
        const defaultValue = SETTING_SPECS[key].default as SettingValue;
        const { user, workspace } = over[key] ?? {};
        return { key, defaultValue, value: workspace ?? user ?? defaultValue, ...(user !== undefined ? { user } : {}), ...(workspace !== undefined ? { workspace } : {}) };
      })
    };
  }

  function view(over: Partial<React.ComponentProps<typeof SettingsView>> = {}) {
    return render(<SettingsView providers={providers} testResults={{}} testing={undefined} onClose={noop} onSave={noop} onRemove={noop} onTest={noop} {...over} />);
  }

  it("opens on a home with every category and what it is set to now", () => {
    view({ config: settingsConfig({ "agent.maxSteps": { user: 150 }, "sandbox.network": { workspace: true } }) });
    expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy();
    const categories = screen.getAllByRole("button").map(b => b.textContent ?? "");
    for (const title of ["Models & providers", "Permissions", "Agent", "Sandbox", "Local models", "MCP servers", "Advanced"]) {
      expect(categories.some(text => text.startsWith(title))).toBe(true);
    }
    expect(screen.getByRole("button", { name: /Agent 150 steps · 30 min/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Sandbox Automatic · network on/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Models & providers 2 connected/ })).toBeTruthy();
  });

  it("goes down a level to a category and a provider, and back up with Back, the breadcrumb and Esc", () => {
    const onClose = vi.fn();
    view({ onClose, config: settingsConfig() });
    fireEvent.click(screen.getByRole("button", { name: /^Models & providers/ }));
    expect(screen.getByRole("heading", { name: "Models & providers" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^OpenAI-Compatible/ }));
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getAllByRole("button").map(b => b.textContent)).toEqual(["Settings", "Models & providers"]);
    expect(screen.getByLabelText("API key")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("heading", { name: "Models & providers" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("lists usable providers first, because that is the common question", () => {
    view({ route: "models", onRoute: noop, config: settingsConfig() });
    const names = within(screen.getByRole("region", { name: "Providers" }))
      .getAllByRole("button")
      .map(b => b.getAttribute("aria-label")?.split(":")[0]);
    expect(names).toEqual(["Ollama (Local)", "OpenAI-Compatible", "GPT-6 Astra (Experiential Labs)"]);
  });

  it("closes on request", () => {
    const onClose = vi.fn();
    view({ onClose });
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    expect(onClose).toHaveBeenCalled();
  });

  it("says so rather than rendering nothing when no catalogue has arrived", () => {
    view({ providers: [], route: "models", onRoute: noop });
    expect(screen.getByText("No providers available")).toBeTruthy();
  });

  it("opens on the provider the host deep-linked to, and routes save, remove and test to it", () => {
    const onSave = vi.fn();
    const onTest = vi.fn();
    const { container } = view({ providers: [cloud], target: "experiential", onSave, onTest });
    const section = container.querySelector("section")!;
    fireEvent.change(within(section).getByLabelText("API key"), { target: { value: "k" } });
    fireEvent.click(within(section).getByRole("button", { name: /Save/ }));
    expect(onSave).toHaveBeenCalledWith("experiential", "k", "https://api.experientiallabs.ai/v1");
    fireEvent.click(within(section).getByRole("button", { name: /Test connection/ }));
    expect(onTest).toHaveBeenCalledWith("experiential", "k", "https://api.experientiallabs.ai/v1");
  });

  it("saves a change at the scope chosen at the top, and says when the workspace decides instead", () => {
    const onUpdateSetting = vi.fn();
    const onScope = vi.fn();
    const config = settingsConfig({ "agent.maxSteps": { user: 150, workspace: 60 } });
    const { rerender } = view({ route: "agent", onRoute: noop, config, scope: "user", onScope, onUpdateSetting });
    expect(screen.getByText(/This workspace sets 60 steps, which applies here/)).toBeTruthy();

    const steps = screen.getByRole("textbox", { name: "Most steps per message" }) as HTMLInputElement;
    expect(steps.value).toBe("150");
    fireEvent.change(steps, { target: { value: "200" } });
    fireEvent.keyDown(steps, { key: "Enter" });
    expect(onUpdateSetting).toHaveBeenCalledWith("agent.maxSteps", "user", 200);

    fireEvent.click(screen.getByRole("switch", { name: "Report problems after edits" }));
    expect(onUpdateSetting).toHaveBeenCalledWith("diagnostics.afterEdits", "user", false);

    fireEvent.click(screen.getByRole("radio", { name: "Workspace" }));
    expect(onScope).toHaveBeenCalledWith("workspace");
    rerender(<SettingsView providers={providers} testResults={{}} testing={undefined} onClose={noop} onSave={noop} onRemove={noop} onTest={noop} route="agent" onRoute={noop} config={config} scope="workspace" onScope={onScope} onUpdateSetting={onUpdateSetting} />);
    expect((screen.getByRole("textbox", { name: "Most steps per message" }) as HTMLInputElement).value).toBe("60");
    fireEvent.click(screen.getByRole("button", { name: "Stop setting it for this workspace" }));
    expect(onUpdateSetting).toHaveBeenCalledWith("agent.maxSteps", "workspace", undefined);
  });

  it("refuses an out-of-range number before asking the host, and says why", () => {
    const onUpdateSetting = vi.fn();
    view({ route: "agent", onRoute: noop, config: settingsConfig(), onUpdateSetting });
    const minutes = screen.getByRole("textbox", { name: "Most minutes per message" });
    fireEvent.change(minutes, { target: { value: "500" } });
    fireEvent.blur(minutes);
    expect(screen.getByRole("alert").textContent).toMatch(/from 1 to 120/);
    expect(onUpdateSetting).not.toHaveBeenCalled();
  });

  it("offers a workspace scope only when a folder is open", () => {
    view({ route: "sandbox", onRoute: noop, config: { ...settingsConfig(), hasWorkspace: false } });
    expect((screen.getByRole("radio", { name: "Workspace" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("picks a choice as a radio, and shows the runtime address without letting the panel change it", () => {
    const onUpdateSetting = vi.fn();
    const onOpenSettingsFile = vi.fn();
    const { unmount } = view({ route: "sandbox", onRoute: noop, config: settingsConfig(), onUpdateSetting });
    const group = screen.getByRole("radiogroup", { name: "Sandbox" });
    expect(within(group).getByRole("radio", { name: /Automatic/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(group).getByRole("radio", { name: /Required/ }));
    expect(onUpdateSetting).toHaveBeenCalledWith("sandbox.mode", "user", "required");
    unmount();

    view({ route: "advanced", onRoute: noop, config: settingsConfig(), onUpdateSetting, onOpenSettingsFile });
    expect(screen.queryByRole("textbox", { name: "Runtime address" })).toBeNull();
    expect(screen.getByText("http://127.0.0.1:3456")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Edit in user settings file/ }));
    expect(onOpenSettingsFile).toHaveBeenCalledWith("user");
  });

  it("finds a setting from the home by what it is called or does, and changes it there", () => {
    const onUpdateSetting = vi.fn();
    view({ config: settingsConfig(), onUpdateSetting });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search settings" }), { target: { value: "network" } });
    fireEvent.click(screen.getByRole("switch", { name: "Network in the sandbox" }));
    expect(onUpdateSetting).toHaveBeenCalledWith("sandbox.network", "user", true);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search settings" }), { target: { value: "zzzz" } });
    expect(screen.getByText(/No setting matches/)).toBeTruthy();
  });

  it("lists the MCP servers in settings with where each comes from", () => {
    const onHostCommand = vi.fn();
    view({
      route: "mcp",
      onRoute: noop,
      onHostCommand,
      config: settingsConfig({ "mcp.servers": { user: { github: { command: "npx", args: ["-y", "github-mcp"] } }, workspace: { tracker: { type: "http", url: "https://t.example/mcp" } } } })
    });
    expect(screen.getByText("npx -y github-mcp")).toBeTruthy();
    expect(screen.getByText("https://t.example/mcp")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Servers and status/ }));
    expect(onHostCommand).toHaveBeenCalledWith("comu.mcp.showServers");
  });
});

describe("GPT-6 Astra catalogue entry", () => {
  // Read from source rather than importing model-core, which this package does not depend on.
  const profileSource = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "../../../packages/model-core/src/profiles/astra.ts"),
    "utf8"
  );

  it("points at the endpoint that actually exists", () => {
    expect(profileSource).toContain('defaultEndpoint: "https://api.experientiallabs.ai/v1"');
    // api.experiential.com does not resolve at all; a key would never have worked against it.
    expect(profileSource).not.toContain("api.experiential.com");
  });

  it("claims no price, because the listed one is promotional", () => {
    expect(profileSource).not.toMatch(/pricePerMillionTokens:\s*\{/);
    expect(profileSource).toContain("promotional");
  });
});
