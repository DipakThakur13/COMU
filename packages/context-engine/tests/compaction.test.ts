import { describe, it, expect } from "vitest";
import {
  compactMessages,
  conversationBudget,
  estimateConversationTokens,
  estimateTokens,
  pruneSuperseded,
  pruneToWorkingSize,
  CompactableMessage
} from "../src/compaction.js";

const big = (n: number, ch = "x") => ch.repeat(n);

/** A task: earlier session turns, the current request, then tool rounds. */
function conversation(): CompactableMessage[] {
  return [
    { role: "user", content: `earlier request ${big(3000, "a")}` },
    { role: "assistant", content: `earlier reply ${big(3000, "b")}` },
    { role: "user", content: "Rename getUser to fetchUser everywhere." }, // 2: the current request
    { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", arguments: { path: "src/user.ts" } }] },
    { role: "tool", content: big(8000, "r"), toolCallId: "c1" },
    { role: "assistant", content: "", toolCalls: [{ id: "c2", name: "write_file", arguments: { path: "src/user.ts", content: big(6000, "w") } }] },
    { role: "tool", content: '{"success":true}', toolCallId: "c2" },
    { role: "assistant", content: "", toolCalls: [{ id: "c3", name: "search_text", arguments: { query: "getUser" } }] },
    { role: "tool", content: big(4000, "s"), toolCallId: "c3" },
    { role: "assistant", content: "Now updating the callers." }
  ];
}

describe("compaction", () => {
  it("leaves a conversation that fits untouched", () => {
    const msgs = conversation();
    const r = compactMessages(msgs, { budgetTokens: 1_000_000, protectIndex: 2 });
    expect(r.compacted).toBe(false);
    expect(r.messages).toEqual(msgs);
  });

  it("elides old tool results first, saying what they were and how to get them back", () => {
    const msgs = conversation();
    const before = estimateConversationTokens(msgs);
    const r = compactMessages(msgs, { budgetTokens: before - 1500, protectIndex: 2, keepRecent: 3 });
    expect(r.compacted).toBe(true);
    expect(r.overBudget).toBe(false);
    const note = r.messages[4].content as string;
    expect(note).toMatch(/^\[COMU: elided the result of read_file "src\/user\.ts" \(8000 characters\)/);
    expect(note).toMatch(/Run the tool again/);
    // Only as much as needed: the earlier session turns were not reached.
    expect(r.messages[0]).toEqual(msgs[0]);
    expect(r.tokensAfter).toBeLessThanOrEqual(before - 1500);
  });

  it("never touches the current request or the most recent messages", () => {
    const msgs = conversation();
    const r = compactMessages(msgs, { budgetTokens: 10, protectIndex: 2, keepRecent: 3 });
    expect(r.messages.find(m => m.content === "Rename getUser to fetchUser everywhere.")).toBeDefined();
    const tail = r.messages.slice(-3);
    expect(tail).toEqual(msgs.slice(-3));
  });

  it("keeps every tool call paired with its result", () => {
    const r = compactMessages(conversation(), { budgetTokens: 10, protectIndex: 2, keepRecent: 2 });
    const callIds = r.messages.flatMap(m => m.toolCalls?.map(c => c.id) ?? []);
    const resultIds = r.messages.filter(m => m.role === "tool").map(m => m.toolCallId);
    expect(resultIds).toEqual(callIds);
  });

  it("shortens the large arguments of an old call but keeps its path", () => {
    const r = compactMessages(conversation(), { budgetTokens: 10, protectIndex: 2, keepRecent: 2 });
    const write = r.messages.find(m => m.toolCalls?.[0]?.name === "write_file")!;
    expect(write.toolCalls![0].arguments.path).toBe("src/user.ts");
    expect(write.toolCalls![0].arguments.content).toBe("[COMU: elided 6000 characters]");
  });

  it("drops whole earlier turns last, in pairs, and says how far the request moved", () => {
    const r = compactMessages(conversation(), { budgetTokens: 10, protectIndex: 2, keepRecent: 2 });
    expect(r.dropped).toBe(2);
    expect(r.messages[0].content).toBe("Rename getUser to fetchUser everywhere.");
    expect(r.overBudget).toBe(true); // 10 tokens is not reachable; it says so
  });

  it("does not mutate the input", () => {
    const msgs = conversation();
    const copy = JSON.parse(JSON.stringify(msgs));
    compactMessages(msgs, { budgetTokens: 10, protectIndex: 2 });
    expect(msgs).toEqual(copy);
  });

  it("is idempotent on what it already elided", () => {
    const first = compactMessages(conversation(), { budgetTokens: 3000, protectIndex: 2, keepRecent: 3 });
    const second = compactMessages(first.messages, { budgetTokens: 3000, protectIndex: 2 - first.dropped, keepRecent: 3 });
    expect(second.messages).toEqual(first.messages);
  });
});

describe("the conversation's budget", () => {
  it("is the window less the system prompt, the tools and room for a reply", () => {
    const system = big(3500);
    const tools = [{ name: "read_file", description: big(700), inputSchema: {} }];
    const budget = conversationBudget(32_768, system, tools);
    const expected = 32_768 - Math.floor(32_768 * 0.2) - 1000 - estimateTokens(JSON.stringify(tools));
    expect(budget).toBe(expected);
  });

  it("never goes negative on a tiny window", () => {
    expect(conversationBudget(2048, big(20_000), [])).toBe(0);
  });
});

describe("pruneSuperseded", () => {
  const big = (label: string) => `${label}\n${"x".repeat(400)}`;
  const call = (id: string, name: string, args: Record<string, unknown>) => ({ role: "assistant" as const, content: "", toolCalls: [{ id, name, arguments: args }] });
  const result = (id: string, content: string) => ({ role: "tool" as const, content, toolCallId: id });

  it("replaces a command's output when the same command runs again, keeping the latest", () => {
    const messages = [
      { role: "user" as const, content: "fix it" },
      call("a", "execute_command", { command: "npm", args: ["test"] }),
      result("a", big("first run: 2 failing")),
      call("b", "execute_command", { args: ["test"], command: "npm" }),
      result("b", big("second run: all passing"))
    ];
    const { messages: out, pruned } = pruneSuperseded(messages);
    expect(pruned).toBe(1);
    expect(out[2].content).toMatch(/^\[COMU: elided the result of execute_command.*made again later/);
    expect(out[4].content).toContain("second run: all passing");
    // The call itself, and the pairing of call and result, are untouched.
    expect(out[1]).toBe(messages[1]);
    expect(out[2].toolCallId).toBe("a");
  });

  it("replaces a read of a file by a later read of all of it, but not by a later read of part of it", () => {
    const messages = [
      call("r1", "read_file", { path: "a.ts", startLine: 1, endLine: 40 }),
      result("r1", big("lines 1-40")),
      call("r2", "read_file", { path: "a.ts" }),
      result("r2", big("whole file")),
      call("r3", "read_file", { path: "a.ts", startLine: 10, endLine: 20 }),
      result("r3", big("lines 10-20"))
    ];
    const { messages: out, pruned } = pruneSuperseded(messages);
    expect(pruned).toBe(1);
    expect(out[1].content).toMatch(/elided the result of read_file "a.ts"/);
    expect(out[3].content).toContain("whole file");
    expect(out[5].content).toContain("lines 10-20");
  });

  it("keeps both results of an edit made twice, and anything not repeated", () => {
    const messages = [
      call("e1", "edit_file", { path: "a.ts", oldText: "x", newText: "y" }),
      result("e1", big("edited a.ts")),
      call("e2", "edit_file", { path: "a.ts", oldText: "x", newText: "y" }),
      result("e2", big("oldText not found")),
      call("s1", "search_text", { query: "foo" }),
      result("s1", big("3 matches"))
    ];
    const { messages: out, pruned } = pruneSuperseded(messages);
    expect(pruned).toBe(0);
    expect(out).toEqual(messages);
  });

  it("drops an old write's text once the file is written or read whole again, keeping the call", () => {
    const v1 = `export class A {}\n${"// one\n".repeat(80)}`;
    const v2 = `export class A { x = 1 }\n${"// two\n".repeat(80)}`;
    const messages = [
      { role: "user" as const, content: "write a.js" },
      call("w1", "write_file", { path: "src/a.js", content: v1 }),
      result("w1", "ok"),
      call("e1", "edit_file", { path: "./src/a.js", edits: [{ oldText: v1.slice(0, 300), newText: v2.slice(0, 300) }] }),
      result("e1", "ok"),
      call("r1", "read_file", { path: "src/a.js" }),
      result("r1", big("the file after the edit")),
      call("w2", "write_file", { path: "src/a.js", content: v2 }),
      result("w2", "ok"),
      call("w3", "create_file", { path: "src/b.js", content: v1 })
    ];
    const { messages: out, pruned } = pruneSuperseded(messages);
    expect(pruned).toBe(3);
    const args = (i: number) => out[i].toolCalls![0].arguments;
    expect(args(1)).toEqual({ path: "src/a.js", content: expect.stringMatching(/^\[COMU: elided \d+ characters: the file was read or written whole since/) });
    // An edit keeps its shape, with its long texts noted.
    expect(args(3).edits).toEqual([{ oldText: expect.stringMatching(/^\[COMU: elided 300 characters/), newText: expect.stringMatching(/^\[COMU: elided 300 characters/) }]);
    // The read before the later whole write is stale too; the latest write, and another file, are kept.
    expect(out[6].content).toMatch(/^\[COMU: elided the result of read_file "src\/a.js"/);
    expect(args(7).content).toBe(v2);
    expect(args(9).content).toBe(v1);
    expect(out[1].toolCalls![0].id).toBe("w1");
  });

  it("leaves short results alone: a note would be no shorter", () => {
    const messages = [call("a", "execute_command", { command: "ls" }), result("a", "a.ts"), call("b", "execute_command", { command: "ls" }), result("b", "a.ts b.ts")];
    expect(pruneSuperseded(messages).pruned).toBe(0);
  });
});

describe("pruneToWorkingSize", () => {
  const call = (id: string, path: string) => ({ role: "assistant" as const, content: "", toolCalls: [{ id, name: "read_file", arguments: { path } }] });
  const result = (id: string, chars: number) => ({ role: "tool" as const, content: `${id}\n${"y".repeat(chars)}`, toolCallId: id });

  it("leaves a conversation under the working size alone", () => {
    const messages = [{ role: "user" as const, content: "go" }, call("a", "a.ts"), result("a", 2000)];
    expect(pruneToWorkingSize(messages).compacted).toBe(false);
  });

  it("notes old results oldest first, keeps the newest stretch of output and every message whole", () => {
    // Twenty reads of ~4k tokens each: ~80k tokens, well past a 32k working size.
    const messages: any[] = [{ role: "user", content: "the request" }];
    for (let i = 0; i < 20; i++) messages.push(call(`r${i}`, `f${i}.ts`), result(`r${i}`, 14_000), { role: "assistant", content: `thought ${i}` });
    const out = pruneToWorkingSize(messages, { protectIndex: 0 });
    expect(out.compacted).toBe(true);
    expect(out.tokensAfter).toBeLessThanOrEqual(32_000);
    const results = out.messages.filter(m => m.role === "tool").map(m => String(m.content));
    expect(results[0]).toMatch(/^\[COMU: elided the result of read_file "f0.ts" \(\d+ characters\) to keep each request small\. Run the tool again/);
    // The newest results, at least 16k tokens of them, are whole.
    expect(results.slice(-4).every(r => !r.startsWith("[COMU: elided"))).toBe(true);
    // The request and the model's own messages are untouched.
    expect(out.messages[0].content).toBe("the request");
    expect(out.messages.filter(m => m.role === "assistant" && !m.toolCalls).map(m => m.content)).toEqual(Array.from({ length: 20 }, (_, i) => `thought ${i}`));
    expect(out.dropped).toBe(0);
  });
});
