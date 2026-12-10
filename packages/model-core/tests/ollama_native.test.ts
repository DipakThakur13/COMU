import { describe, it, expect, vi, afterEach } from "vitest";
import { OllamaProvider } from "../src/ollama_provider.js";
import { OLLAMA_CAPABILITY_PROFILE } from "../src/profiles/ollama.js";
import { chooseContextWindow, parseShowResponse, toNativeMessages, DEFAULT_OLLAMA_CONTEXT } from "../src/ollama_native.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  delete process.env.COMU_OLLAMA_CONTEXT_LENGTH;
});

function ndjson(lines: object[]): Response {
  const body = lines.map(l => JSON.stringify(l)).join("\n") + "\n";
  return new Response(body, { status: 200, headers: { "Content-Type": "application/x-ndjson" } });
}

function daemon(show: object | number, chat: (body: any) => Response) {
  const bodies: any[] = [];
  globalThis.fetch = vi.fn(async (url: any, init: any) => {
    if (String(url).endsWith("/api/show")) {
      return typeof show === "number" ? new Response("not found", { status: show }) : new Response(JSON.stringify(show), { status: 200 });
    }
    const body = JSON.parse(init.body);
    bodies.push(body);
    return chat(body);
  }) as any;
  return bodies;
}

describe("/api/show", () => {
  it("reads capabilities and the trained context length", () => {
    const d = parseShowResponse({
      capabilities: ["completion", "tools", "thinking"],
      model_info: { "general.architecture": "qwen3", "qwen3.context_length": 262144 },
      details: { family: "qwen3", parameter_size: "30.5B" }
    });
    expect(d).toEqual({ capabilities: ["completion", "tools", "thinking"], contextLength: 262144, family: "qwen3", parameterSize: "30.5B", remote: false });
  });

  it("recognises a cloud model", () => {
    expect(parseShowResponse({ remote_model: "qwen3-coder:480b", model_info: {} }).remote).toBe(true);
  });
});

describe("choosing the context window", () => {
  const local = (contextLength?: number) => ({ capabilities: ["tools"], contextLength, remote: false });

  it("asks for the default, capped at what the model was trained for", () => {
    expect(chooseContextWindow(local(131072))).toBe(DEFAULT_OLLAMA_CONTEXT);
    expect(chooseContextWindow(local(8192))).toBe(8192);
  });

  it("honours a configured window, still capped", () => {
    expect(chooseContextWindow(local(131072), 65536)).toBe(65536);
    expect(chooseContextWindow(local(16384), 65536)).toBe(16384);
  });

  it("gives a cloud model its full window", () => {
    expect(chooseContextWindow({ capabilities: [], contextLength: 262144, remote: true })).toBe(262144);
  });

  it("is conservative when the daemon could not describe the model", () => {
    expect(chooseContextWindow(undefined)).toBe(8192);
  });
});

describe("native messages", () => {
  it("names each tool result after the call it answers, and sends arguments as objects", () => {
    const out = toNativeMessages("sys", [
      { role: "user", content: "fix it" },
      { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", arguments: '{"path":"a.ts"}' }] },
      { role: "tool", content: "contents", toolCallId: "c1" }
    ], "fix it");
    expect(out).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "fix it" },
      { role: "assistant", content: "", tool_calls: [{ function: { name: "read_file", arguments: { path: "a.ts" } } }] },
      { role: "tool", content: "contents", tool_name: "read_file" }
    ]);
  });
});

describe("OllamaProvider over /api/chat", () => {
  it("streams text and thinking, collects whole tool calls, and gives each a unique id", async () => {
    daemon({ capabilities: ["completion", "tools", "thinking"], model_info: { "x.context_length": 40960 } }, () =>
      ndjson([
        { message: { role: "assistant", thinking: "look first" }, done: false },
        { message: { role: "assistant", content: "Reading" }, done: false },
        { message: { role: "assistant", content: "", tool_calls: [{ function: { name: "read_file", arguments: { path: "a.ts" } } }] }, done: false },
        { message: { role: "assistant", content: "" }, done: true, prompt_eval_count: 100, eval_count: 20 }
      ])
    );
    const deltas: string[] = [];
    const provider = new OllamaProvider(undefined, "ollama:qwen3");
    const res = await provider.generate(
      { prompt: "x", tools: [{ name: "read_file", description: "read", inputSchema: {} }] },
      { onDelta: (d: any) => deltas.push(`${d.kind}:${d.text}`) } as any
    );
    expect(res.text).toBe("Reading");
    expect(res.thinking).toBe("look first");
    expect(res.toolCalls).toHaveLength(1);
    expect(res.toolCalls![0]).toMatchObject({ name: "read_file", arguments: { path: "a.ts" } });
    expect(res.toolCalls![0].id).toMatch(/^call_[0-9a-f]{8}_0$/);
    expect(res.usage).toEqual({ promptTokens: 100, completionTokens: 20, totalTokens: 120 });
    expect(deltas).toEqual(["reasoning:look first", "text:Reading"]);
  });

  it("says when the answer stopped at the output limit", async () => {
    daemon({ capabilities: ["completion", "thinking"], model_info: {} }, () =>
      ndjson([{ message: { role: "assistant", thinking: "still weighing it" }, done: false }, { message: { content: "" }, done: true, done_reason: "length" }])
    );
    expect((await new OllamaProvider(undefined, "ollama:qwen3").generate({ prompt: "x" })).truncated).toBe(true);
    daemon({ capabilities: ["completion"], model_info: {} }, () => ndjson([{ message: { content: "hi" }, done: true, done_reason: "stop" }]));
    expect((await new OllamaProvider(undefined, "ollama:gemma2").generate({ prompt: "x" })).truncated).toBeUndefined();
  });

  it("refuses an agent request to a model without tool support, in words a person can act on", async () => {
    const bodies = daemon({ capabilities: ["completion"], model_info: {} }, () => ndjson([]));
    const provider = new OllamaProvider(undefined, "ollama:gemma2");
    await expect(
      provider.generate({ prompt: "x", tools: [{ name: "read_file", description: "", inputSchema: {} }] })
    ).rejects.toThrow(/does not support tool calling.*qwen3-coder/);
    expect(bodies).toHaveLength(0);
  });

  it("still chats with that model when no tools are asked for", async () => {
    daemon({ capabilities: ["completion"], model_info: {} }, () => ndjson([{ message: { content: "hi" }, done: true }]));
    const res = await new OllamaProvider(undefined, "ollama:gemma2").generate({ prompt: "x" });
    expect(res.text).toBe("hi");
  });

  it("asks /api/show once per provider, and keeps the shared profile untouched", async () => {
    let shows = 0;
    globalThis.fetch = vi.fn(async (url: any) => {
      if (String(url).endsWith("/api/show")) {
        shows++;
        return new Response(JSON.stringify({ capabilities: ["tools", "vision"], model_info: { "a.context_length": 16384 } }), { status: 200 });
      }
      return ndjson([{ message: { content: "ok" }, done: true }]);
    }) as any;
    const provider = new OllamaProvider(undefined, "ollama:llava");
    await provider.generate({ prompt: "1" });
    await provider.generate({ prompt: "2" });
    expect(shows).toBe(1);
    expect(provider.getCapabilities()).toMatchObject({ maxContextTokens: 16384, vision: true, toolCalling: true });
    expect(OLLAMA_CAPABILITY_PROFILE.maxContextTokens).toBe(8192);
  });

  it("works with a daemon too old to answer /api/show, at a conservative window", async () => {
    const bodies = daemon(404, () => ndjson([{ message: { content: "ok" }, done: true }]));
    await new OllamaProvider(undefined, "ollama:old").generate({ prompt: "x" });
    expect(bodies[0].options.num_ctx).toBe(8192);
  });

  it("takes the window from COMU_OLLAMA_CONTEXT_LENGTH or the constructor", async () => {
    process.env.COMU_OLLAMA_CONTEXT_LENGTH = "65536";
    const show = { capabilities: ["tools"], model_info: { "a.context_length": 131072 } };
    let bodies = daemon(show, () => ndjson([{ message: { content: "ok" }, done: true }]));
    await new OllamaProvider(undefined, "ollama:m").generate({ prompt: "x" });
    expect(bodies[0].options.num_ctx).toBe(65536);

    bodies = daemon(show, () => ndjson([{ message: { content: "ok" }, done: true }]));
    await new OllamaProvider(undefined, "ollama:m", { contextLength: 24576 }).generate({ prompt: "x" });
    expect(bodies[0].options.num_ctx).toBe(24576);
  });

  it("tells the person to pull a model that is not installed", async () => {
    globalThis.fetch = vi.fn(async (url: any) =>
      String(url).endsWith("/api/show")
        ? new Response("{}", { status: 200 })
        : new Response(JSON.stringify({ error: "model 'nope' not found" }), { status: 404 })
    ) as any;
    await expect(new OllamaProvider(undefined, "ollama:nope").generate({ prompt: "x" })).rejects.toThrow(/Run `ollama pull nope`/);
  });

  it("surfaces an error the daemon reports mid-stream", async () => {
    daemon({ capabilities: ["tools"], model_info: {} }, () => ndjson([{ message: { content: "par" }, done: false }, { error: "out of memory" }]));
    await expect(new OllamaProvider(undefined, "ollama:m").generate({ prompt: "x" })).rejects.toThrow(/Ollama: out of memory/);
  });
});
