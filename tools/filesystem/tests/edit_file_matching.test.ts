import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs/promises";
import * as path from "path";
import { EditFileTool } from "../src/edit_file.js";
import { ToolContext } from "@comu/tool-core";

describe("EditFileTool with the matcher", () => {
  const root = path.resolve(__dirname, "fixtures-edit");
  let ctx: ToolContext;

  beforeEach(async () => {
    ctx = { taskId: "t", workspace: { rootPath: root }, limits: { maxResults: 100, maxBytes: 1024 * 1024 } };
    await fs.mkdir(root, { recursive: true });
  });
  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it("reports how each edit was matched", async () => {
    await fs.writeFile(path.join(root, "a.ts"), "if (a) {  \n  run();\n}\nlet y = 2;\n");
    const result = await EditFileTool.execute(
      {
        path: "a.ts",
        edits: [
          { oldText: "let y = 2;", newText: "let y = 3;" },
          { oldText: "if (a) {\n  run();\n}", newText: "if (a) {\n  walk();\n}" }
        ]
      },
      ctx
    );
    expect(result.matchedBy).toEqual(["exact", "trailing-ws"]);
    expect(await fs.readFile(path.join(root, "a.ts"), "utf8")).toBe("if (a) {\n  walk();\n}\nlet y = 3;\n");
  });

  it("applies nothing when a later edit fails", async () => {
    await fs.writeFile(path.join(root, "b.ts"), "one\ntwo\n");
    await expect(
      EditFileTool.execute(
        {
          path: "b.ts",
          edits: [
            { oldText: "one", newText: "ONE" },
            { oldText: "three", newText: "THREE" }
          ]
        },
        ctx
      )
    ).rejects.toThrow(/edit 2 of 2; no edit was applied/);
    expect(await fs.readFile(path.join(root, "b.ts"), "utf8")).toBe("one\ntwo\n");
  });

  it("rejects an empty edit list, saying what it needs", async () => {
    await fs.writeFile(path.join(root, "c.ts"), "x\n");
    await expect(EditFileTool.execute({ path: "c.ts", edits: [] }, ctx)).rejects.toThrow(/needs "edits": a list of \{"oldText", "newText"\}, and got an empty list/);
  });

  it("applies an edit sent the way other agents' tools taught the model", async () => {
    await fs.writeFile(path.join(root, "d.ts"), "app.listen(3000);\n");
    await EditFileTool.execute({ path: "d.ts", old_string: "app.listen(3000);", new_string: "app.use(routes);\napp.listen(3000);" }, ctx);
    expect(await fs.readFile(path.join(root, "d.ts"), "utf8")).toBe("app.use(routes);\napp.listen(3000);\n");
  });
});
