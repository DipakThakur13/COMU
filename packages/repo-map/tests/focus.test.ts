import { describe, it, expect } from "vitest";
import { looksLikeCode, resolveFocus } from "../src/focus";

const indexed = ["src/agent/system_prompt.ts", "src/config.ts", "src/server.ts", "tests/config.test.ts", "tests/approval_gate.test.ts", "src/approval_gate.ts"];
const defined = new Set(["parseConfig", "write", "file", "Server", "md5", "start"]);
const focus = (text: string, files = []) => resolveFocus("/repo", { text, files }, indexed, defined);

describe("what the request is about", () => {
  it("finds files by path, by file name, by stem and by the words of their name", () => {
    expect([...focus("look at src/config.ts").files.keys()]).toEqual(["src/config.ts"]);
    expect([...focus("open server.ts please").files.keys()]).toEqual(["src/server.ts"]);
    expect([...focus("the system prompt is wrong").files.keys()]).toEqual(["src/agent/system_prompt.ts"]);
    // A word inside a path is not a second mention of another file.
    expect([...focus("fix tests/config.test.ts").files.keys()]).toEqual(["tests/config.test.ts"]);
  });

  it("focuses a test file weakly when only a word matched it, unless the request is about tests", () => {
    expect(focus("the approval gate asks twice").files).toEqual(new Map([["src/approval_gate.ts", 3], ["tests/approval_gate.test.ts", 1]]));
    expect(focus("add a test for the approval gate").files.get("tests/approval_gate.test.ts")).toBe(3);
  });

  it("tells names written as code from words that are also names", () => {
    const f = focus("make parseConfig write the file and fix `start`, md5 and Server");
    expect([...f.identifiers].sort()).toEqual(["Server", "file", "md5", "parseConfig", "start", "write"]);
    expect([...f.distinctive].sort()).toEqual(["md5", "parseConfig", "start"]);
    expect(looksLikeCode("parse_config")).toBe(true);
    expect(looksLikeCode("ParseConfig")).toBe(true);
    expect(looksLikeCode("Server")).toBe(false);
  });

  it("accepts only files inside the workspace from the caller", () => {
    const f = resolveFocus("/repo", { files: [{ path: "/repo/src/server.ts", weight: 3 }, { path: "/etc/hosts", weight: 3 }, { path: "../repo2/x.ts", weight: 3 }] }, indexed, defined);
    expect(f.files).toEqual(new Map([["src/server.ts", 3]]));
  });
});
