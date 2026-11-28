import { describe, it, expect } from "vitest";
import { DiagnosticsHub, normalisePath } from "../src/diagnostics_hub";

const ROOT = "/work/repo";
const problem = (message: string) => ({ severity: "error" as const, message, line: 3, column: 7, source: "ts", code: "2304" });

describe("DiagnosticsHub", () => {
  it("gives no source for a workspace no editor has reported for, so nothing waits", () => {
    const hub = new DiagnosticsHub();
    expect(hub.sourceFor(ROOT)).toBeUndefined();
    hub.report(ROOT, []);
    expect(hub.sourceFor(ROOT)).toBeDefined();
  });

  it("answers with the report about exactly the content that was written, once it settles", async () => {
    const hub = new DiagnosticsHub({ firstReportTimeoutMs: 1000, settleMs: 30 });
    hub.report(ROOT, []);
    const source = hub.sourceFor(ROOT)!;
    const waiting = source.afterWrite("./src/a.ts", "h-new");

    // A report about the old content is ignored: it describes code that is no longer there.
    hub.report(ROOT, [{ path: "src/a.ts", contentHash: "h-old", diagnostics: [problem("stale")] }]);
    // Syntax first, then semantic, as TypeScript publishes them: the later one is the answer.
    hub.report(ROOT, [{ path: "src/a.ts", contentHash: "h-new", diagnostics: [] }]);
    setTimeout(() => hub.report(ROOT, [{ path: "src/a.ts", contentHash: "h-new", diagnostics: [problem("Cannot find name 'foo'.")] }]), 10);

    expect((await waiting)?.map(d => d.message)).toEqual(["Cannot find name 'foo'."]);
  });

  it("uses a matching report that arrived before the task asked", async () => {
    const hub = new DiagnosticsHub({ firstReportTimeoutMs: 1000, settleMs: 10 });
    hub.report(ROOT, [{ path: "src/a.ts", contentHash: "h1", diagnostics: [problem("x")] }]);
    expect(await hub.sourceFor(ROOT)!.afterWrite("src/a.ts", "h1")).toHaveLength(1);
  });

  it("gives up quietly when the editor never reports on that content", async () => {
    const hub = new DiagnosticsHub({ firstReportTimeoutMs: 40, settleMs: 10 });
    hub.report(ROOT, []);
    const started = Date.now();
    expect(await hub.sourceFor(ROOT)!.afterWrite("src/a.ts", "h1")).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(500);
  });

  it("stops waiting when the task is cancelled", async () => {
    const hub = new DiagnosticsHub({ firstReportTimeoutMs: 10_000, settleMs: 10 });
    hub.report(ROOT, []);
    const controller = new AbortController();
    const waiting = hub.sourceFor(ROOT)!.afterWrite("src/a.ts", "h1", controller.signal);
    controller.abort();
    expect(await waiting).toBeUndefined();
  });

  it("does not wait at all without the hash of what was written", async () => {
    const hub = new DiagnosticsHub({ firstReportTimeoutMs: 10_000 });
    hub.report(ROOT, []);
    expect(await hub.sourceFor(ROOT)!.afterWrite("src/a.ts", undefined)).toBeUndefined();
  });

  it("keeps what it knows per file, for telling new problems from old", () => {
    const hub = new DiagnosticsHub();
    hub.report(ROOT, [{ path: "src\\a.ts", contentHash: "h", diagnostics: [problem("x")] }]);
    expect(hub.sourceFor(ROOT)!.current("/work/repo/src/a.ts")?.[0].message).toBe("x");
  });

  it("drops what is not a diagnostic and bounds what is", () => {
    const hub = new DiagnosticsHub();
    hub.report(ROOT, [
      {
        path: "a.ts",
        diagnostics: [
          { severity: "hint", message: "ignored", line: 1, column: 1 },
          { severity: "error", message: "m".repeat(5000), line: -3, column: Number.NaN, code: 2304 } as any,
          "nonsense" as any
        ]
      }
    ]);
    const [only, ...rest] = hub.sourceFor(ROOT)!.current("a.ts")!;
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ severity: "error", line: 1, column: 1, code: "2304" });
    expect(only.message).toHaveLength(1000);
  });
});

describe("normalisePath", () => {
  it("agrees on one key for every spelling of a workspace file, and none for a path outside", () => {
    expect(normalisePath(ROOT, "./src/a.ts")).toBe("src/a.ts");
    expect(normalisePath(ROOT, "/work/repo/src/a.ts")).toBe("src/a.ts");
    expect(normalisePath(ROOT, "src\\a.ts")).toBe("src/a.ts");
    expect(normalisePath(ROOT, "../elsewhere.ts")).toBe("");
    expect(normalisePath(ROOT, "/etc/passwd")).toBe("");
  });
});
