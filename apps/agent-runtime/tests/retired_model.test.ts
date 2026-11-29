import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { Server } from "http";
import { createRuntimeApp } from "../src/server";
import { clearUnavailableModels, markModelUnavailable } from "@comu/model-core";

/** A model its provider said it no longer serves is neither offered nor accepted. */
describe("a retired model", () => {
  let server: Server;
  let base: string;
  const saved = process.env.NVIDIA_API_KEY;

  beforeAll(async () => {
    delete process.env.NVIDIA_API_KEY;
    const app = createRuntimeApp();
    await new Promise<void>(resolve => {
      server = app.listen(0, "127.0.0.1", () => {
        base = `http://127.0.0.1:${(server.address() as any).port}`;
        resolve();
      });
    });
  });

  afterEach(() => clearUnavailableModels());

  afterAll(async () => {
    if (saved) process.env.NVIDIA_API_KEY = saved;
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  const nvidiaModels = async () => {
    const res = await fetch(`${base}/v1/config/providers`);
    const body = (await res.json()) as any;
    return body.providers.find((p: any) => p.providerId === "nvidia").models.map((m: any) => m.id) as string[];
  };

  it("drops out of the models offered, and a task naming it is refused with the reason", async () => {
    expect(await nvidiaModels()).toContain("moonshotai/kimi-k3");
    markModelUnavailable("nvidia", "moonshotai/kimi-k3");
    const offered = await nvidiaModels();
    expect(offered).not.toContain("moonshotai/kimi-k3");
    expect(offered).toContain("deepseek-ai/deepseek-v4-flash-0731");

    const res = await fetch(`${base}/v1/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "hi", modelId: "moonshotai/kimi-k3", workspace: { rootPath: process.cwd() } })
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "MODEL_UNAVAILABLE", message: "moonshotai/kimi-k3 is no longer served by its provider. Choose another model." });
  });
});
