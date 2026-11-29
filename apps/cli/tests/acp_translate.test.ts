import { describe, it, expect } from "vitest";
import { applyUnifiedDiff } from "@comu/diff-engine";
import { JsonRpcPeer, LineSplitter, RPC, RpcError } from "../src/acp/jsonrpc";
import { approvalContent, approvalResponse, displayPath, permissionOptions, planEntries, promptText, toolError, toolKind, toolLocations, toolTitle } from "../src/acp/translate";

describe("JSON-RPC over lines", () => {
  const peer = (handlers: Partial<{ request: (m: string, p: unknown) => Promise<unknown>; notification: (m: string, p: unknown) => void }> = {}) => {
    const out: any[] = [];
    const p = new JsonRpcPeer(line => out.push(JSON.parse(line)), {
      request: handlers.request ?? (async () => ({ ok: true })),
      notification: handlers.notification ?? (() => {})
    });
    return { p, out, flush: () => new Promise(r => setTimeout(r, 0)) };
  };

  it("answers a request with its id, and an unknown method with the handler's error", async () => {
    const { p, out, flush } = peer({ request: async m => (m === "ok" ? { done: 1 } : Promise.reject(new RpcError(RPC.methodNotFound, "no such method"))) });
    p.receive('{"jsonrpc":"2.0","id":7,"method":"ok","params":{}}');
    p.receive('{"jsonrpc":"2.0","id":"x","method":"nope"}');
    await flush();
    expect(out).toEqual([
      { jsonrpc: "2.0", id: 7, result: { done: 1 } },
      { jsonrpc: "2.0", id: "x", error: { code: -32601, message: "no such method" } }
    ]);
  });

  it("refuses what is not one JSON-RPC object per line, and answers nothing to a notification", async () => {
    const seen: string[] = [];
    const { p, out, flush } = peer({ notification: m => void seen.push(m) });
    p.receive("not json");
    p.receive("[1,2]");
    p.receive('{"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"s"}}');
    await flush();
    expect(out.map(m => m.error?.code)).toEqual([-32700, -32600]);
    expect(seen).toEqual(["session/cancel"]);
  });

  it("matches the other side's answers to its own requests, and fails them when the line closes", async () => {
    const { p, out } = peer();
    const first = p.request("session/request_permission", { a: 1 });
    const second = p.request("x", {});
    p.receive(JSON.stringify({ jsonrpc: "2.0", id: out[0].id, result: { outcome: { outcome: "cancelled" } } }));
    await expect(first).resolves.toEqual({ outcome: { outcome: "cancelled" } });
    p.close();
    await expect(second).rejects.toThrow(/closed/);
  });

  it("reads lines however the bytes are chunked", () => {
    const lines: string[] = [];
    const split = new LineSplitter(l => lines.push(l));
    split.push('{"a":');
    split.push('1}\r\n{"b"');
    split.push(":2}\n");
    split.end();
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
  });
});

describe("COMU in ACP's terms", () => {
  const cwd = "/work/shop";

  it("names tool calls as the panel does, with ACP's kinds and absolute locations", () => {
    expect([toolKind("read_file"), toolKind("search_text"), toolKind("edit_file"), toolKind("execute_command"), toolKind("delegate_subtask"), toolKind("mcp__x__y")]).toEqual(["read", "search", "edit", "execute", "think", "other"]);
    expect(toolTitle("execute_command", "npm test")).toBe("Run npm test");
    expect(toolTitle("search_text", "fetchRecord")).toBe('Search "fetchRecord"');
    expect(toolTitle("mcp__tickets__create", "bug")).toBe("create (tickets) bug");
    expect(toolLocations("edit_file", "src/a.ts", cwd)).toEqual([{ path: "/work/shop/src/a.ts" }]);
    expect(toolLocations("execute_command", "npm test", cwd)).toEqual([]);
  });

  it("turns the editor's prompt into text, naming attached files and quoting attached content", () => {
    const text = promptText(
      [
        { type: "text", text: "Fix the order total." },
        { type: "resource_link", uri: "file:///work/shop/src/order.ts", name: "order.ts" },
        { type: "resource", resource: { uri: "file:///work/shop/src/cart.ts", text: "export const cart = [];" } },
        { type: "image", data: "AAAA", mimeType: "image/png" }
      ],
      cwd
    );
    expect(text).toBe(
      "Fix the order total.\n\n(Attached: src/order.ts)\n\nAttached src/cart.ts, as the editor has it:\n```\nexport const cart = [];\n```\n\n(An image was attached; COMU cannot read images.)"
    );
    expect(displayPath("file:///elsewhere/x.ts", cwd)).toBe("/elsewhere/x.ts");
  });

  it("offers Yes, the narrow grants and No, never the grant of every write", () => {
    const options = permissionOptions({
      kind: "file_write",
      tool: "write_file",
      summary: "Modify a.ts",
      scopes: [
        { key: "file:a.ts", label: "" },
        { key: "dir:src/", label: "" },
        { key: "writes:*", label: "" }
      ]
    });
    expect(options).toEqual([
      { optionId: "approve", name: "Yes", kind: "allow_once" },
      { optionId: "scope:file:a.ts", name: "Yes, and don't ask again for this file", kind: "allow_always" },
      { optionId: "scope:dir:src/", name: "Yes, and don't ask again for src/", kind: "allow_always" },
      { optionId: "deny", name: "No", kind: "reject_once" }
    ]);
    expect(approvalResponse({ outcome: "selected", optionId: "scope:file:a.ts" })).toEqual({ type: "APPROVE_SESSION", scopeKey: "file:a.ts" });
    expect(approvalResponse({ outcome: "selected", optionId: "approve" })).toEqual({ type: "APPROVE" });
    expect(approvalResponse({ outcome: "cancelled" })).toEqual({ type: "DENY" });
    expect(approvalResponse(undefined)).toEqual({ type: "DENY" });
  });

  it("shows an edit as the file before and after, and the diff as text when that cannot be had", () => {
    const payload = {
      kind: "file_edit" as const,
      tool: "edit_file",
      summary: "Modify a.ts",
      scopes: [],
      file: { path: "a.ts", operation: "MODIFY" as const, diff: "--- a.ts\n+++ a.ts\n@@ -1,1 +1,2 @@\n one\n+two\n", additions: 1, deletions: 0 }
    };
    expect(approvalContent(payload, cwd, "one\n", applyUnifiedDiff)).toEqual([{ type: "diff", path: "/work/shop/a.ts", oldText: "one\n", newText: "one\ntwo\n" }]);
    expect(approvalContent(payload, cwd, "changed meanwhile\n", applyUnifiedDiff)[0]).toMatchObject({ type: "content" });
    const created = { ...payload, file: { ...payload.file, operation: "CREATE" as const, content: "new\n" } };
    expect(approvalContent(created, cwd, undefined, applyUnifiedDiff)).toEqual([{ type: "diff", path: "/work/shop/a.ts", oldText: null, newText: "new\n" }]);
  });

  it("maps the plan, and says why a tool call failed", () => {
    const plan = { planId: "p", taskId: "t", version: 1, goal: "g", status: "READY", createdAt: "", updatedAt: "", steps: [
      { id: "1", type: "ANALYZE", title: "Find the order model", description: "", dependencies: [], status: "COMPLETED", attempts: 1 },
      { id: "2", type: "IMPLEMENT", title: "Round totals", description: "", dependencies: [], status: "RUNNING", attempts: 1 },
      { id: "3", type: "VALIDATE", title: "Run the tests", description: "", dependencies: [], status: "PENDING", attempts: 0 }
    ] } as any;
    expect(planEntries(plan).map(e => e.status)).toEqual(["completed", "in_progress", "pending"]);
    expect(toolError({ error: "COMMAND_DENIED: no" })).toBe("COMMAND_DENIED: no");
    expect(toolError({ exitCode: 1, stderr: "x\nTS2304: Cannot find name\n", stdout: "" })).toBe("exit 1: TS2304: Cannot find name");
    expect(toolError({ exitCode: 0 })).toBeUndefined();
  });
});
