import { describe, it, expect } from "vitest";
import { readEditArgs } from "../src/edit_args";

/** edit_file's arguments, as the models COMU runs on actually send them. */
describe("reading edit_file's arguments", () => {
  const one = [{ oldText: "a", newText: "b" }];

  it("reads the schema's own shape", () => {
    expect(readEditArgs({ path: "x", edits: [{ oldText: "a", newText: "b", replaceAll: true }] })).toEqual({ ok: true, edits: [{ oldText: "a", newText: "b", replaceAll: true }] });
  });

  it("reads the shapes other agents' tools taught models", () => {
    expect(readEditArgs({ path: "x", old_string: "a", new_string: "b" })).toEqual({ ok: true, edits: one });
    expect(readEditArgs({ path: "x", oldText: "a", newText: "b", edits: [] })).toEqual({ ok: true, edits: one });
    expect(readEditArgs({ path: "x", edits: [{ old_text: "a", new_text: "b" }] })).toEqual({ ok: true, edits: one });
    expect(readEditArgs({ path: "x", edits: [{ search: "a", replace: "b" }] })).toEqual({ ok: true, edits: one });
    expect(readEditArgs({ path: "x", edits: { oldText: "a", newText: "b" } })).toEqual({ ok: true, edits: one });
    expect(readEditArgs({ path: "x", edits: JSON.stringify(one) })).toEqual({ ok: true, edits: one });
    expect(readEditArgs({ path: "x", edits: [{ old_string: "a", new_string: "", replace_all: true }] })).toEqual({ ok: true, edits: [{ oldText: "a", newText: "", replaceAll: true }] });
  });

  it("refuses what it cannot read, naming what arrived and showing the call that works", () => {
    const empty = readEditArgs({ path: "src/index.ts", edits: [] });
    expect(empty).toMatchObject({ ok: false });
    expect((empty as any).problem).toMatch(/needs "edits": a list of \{"oldText", "newText"\}, and got an empty list\. For example: \{"path":"src\/index\.ts","edits":\[\{"oldText"/);

    const whole = readEditArgs({ path: "src/index.ts", content: "everything" });
    expect((whole as any).problem).toMatch(/got the keys path, content\. It looks like a whole file: write_file takes/);

    const half = readEditArgs({ path: "x", edits: [{ oldText: "a" }, { oldText: "b", newText: "c" }] });
    expect((half as any).problem).toMatch(/^In edit 1, "oldText" and "newText" must both be text, and it has oldText\./);

    const nowhere = readEditArgs({ path: "x", edits: [{ oldText: "", newText: "import x from 'y';" }] });
    expect((nowhere as any).problem).toMatch(/"oldText" is empty, so there is nowhere to put "newText"/);
  });
});
