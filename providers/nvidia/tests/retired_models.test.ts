import { describe, it, expect, vi, afterEach } from "vitest";
import { NvidiaProvider } from "../src/index";
import { ModelUnavailableError, ProviderAuthenticationError, ProviderUnavailableError } from "@comu/shared";
import { clearUnavailableModels, isModelUnavailable, providerErrorText } from "@comu/model-core";

/**
 * NVIDIA retires models on its own schedule. A retired one answers 410 Gone with a problem
 * document; the person must read why and choose another, and COMU must stop offering it.
 */
const fail = (status: number, body: string) =>
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status, text: async () => body }));

afterEach(() => {
  vi.unstubAllGlobals();
  clearUnavailableModels();
});

describe("a model NVIDIA no longer serves", () => {
  it("fails with what NVIDIA said, in a sentence, and is remembered as unavailable", async () => {
    fail(410, JSON.stringify({ type: "about:blank", title: "Gone", status: 410, detail: "The model 'moonshotai/kimi-k3' has reached its end of life." }));
    const provider = new NvidiaProvider("nvapi-secret", undefined, "moonshotai/kimi-k3");
    const error = await provider.generate({ prompt: "hi", model: "moonshotai/kimi-k3" }).catch(e => e);
    expect(error).toBeInstanceOf(ModelUnavailableError);
    expect(error.message).toBe(
      "NVIDIA no longer serves moonshotai/kimi-k3 (410 Gone): The model 'moonshotai/kimi-k3' has reached its end of life. Choose another model."
    );
    expect(error.message).not.toContain("{");
    expect(isModelUnavailable("nvidia", "moonshotai/kimi-k3")).toBe(true);
    expect(isModelUnavailable("nvidia", "deepseek-ai/deepseek-v4-flash-0731")).toBe(false);
  });

  it("words other refusals the same way, keeps their kind, and never echoes the key", async () => {
    fail(401, JSON.stringify({ error: { message: "Invalid key nvapi-secret" } }));
    const provider = new NvidiaProvider("nvapi-secret", undefined, "deepseek-ai/deepseek-v4-flash-0731");
    const auth = await provider.generate({ prompt: "hi", model: "deepseek-ai/deepseek-v4-flash-0731" }).catch(e => e);
    expect(auth).toBeInstanceOf(ProviderAuthenticationError);
    expect(auth.message).toBe("NVIDIA refused the request (401): Invalid key [REDACTED]. Check the API key.");

    fail(503, "upstream connect error");
    const busy = await provider.generate({ prompt: "hi", model: "deepseek-ai/deepseek-v4-flash-0731" }).catch(e => e);
    expect(busy).toBeInstanceOf(ProviderUnavailableError);
    expect(isModelUnavailable("nvidia", "deepseek-ai/deepseek-v4-flash-0731")).toBe(false);
  });

  it("reads the sentence out of the error shapes providers use", () => {
    expect(providerErrorText('{"title":"Gone","detail":"Retired."}')).toEqual({ title: "Gone", detail: "Retired." });
    expect(providerErrorText('{"error":{"message":"model not found"}}')).toEqual({ detail: "model not found" });
    expect(providerErrorText('{"error":"bad"}')).toEqual({ detail: "bad" });
    expect(providerErrorText("<html>502</html>\n")).toEqual({ detail: "<html>502</html>" });
    expect(providerErrorText("")).toEqual({ detail: "no reason given" });
  });
});

describe("the models NVIDIA serves", () => {
  it("are read from its model list, with the key, next to the chat endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [{ id: "deepseek-ai/deepseek-v4-flash-0731" }, { id: "x/y" }] }) });
    vi.stubGlobal("fetch", fetchMock);
    const served = await NvidiaProvider.listServedModels("nvapi-k");
    expect([...served!]).toEqual(["deepseek-ai/deepseek-v4-flash-0731", "x/y"]);
    expect(fetchMock.mock.calls[0][0]).toBe("https://integrate.api.nvidia.com/v1/models");
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer nvapi-k");
  });

  it("are unknown, not empty, when the list cannot be had", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await NvidiaProvider.listServedModels("k")).toBeUndefined();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404 }));
    expect(await NvidiaProvider.listServedModels("k")).toBeUndefined();
  });
});
