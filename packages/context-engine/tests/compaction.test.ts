import { describe, it, expect } from "vitest";
import {
  compactMessages,
  conversationBudget,
  estimateConversationTokens,
  estimateTokens,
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
