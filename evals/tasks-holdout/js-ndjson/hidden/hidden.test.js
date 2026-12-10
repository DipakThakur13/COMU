import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { NdjsonParser } from "../src/ndjson.js";
import { readFeed } from "../src/feed.js";

function collect(onError) {
  const out = [];
  const p = new NdjsonParser(r => out.push(r), onError);
  return { out, p };
}

test("a line split across chunks", () => {
  const { out, p } = collect();
  p.write(Buffer.from('{"id":1,"na'));
  assert.deepEqual(out, []);
  p.write(Buffer.from('me":"x"}\n{"id"'));
  assert.deepEqual(out, [{ id: 1, name: "x" }]);
  p.write(Buffer.from(':2}\n'));
  assert.deepEqual(out, [{ id: 1, name: "x" }, { id: 2 }]);
  p.end();
  assert.equal(out.length, 2);
});

test("records come out as soon as their newline arrives", () => {
  const { out, p } = collect();
  p.write(Buffer.from('{"a":1}\n{"a":2}'));
  assert.deepEqual(out, [{ a: 1 }]);
  p.write(Buffer.from("\n"));
  assert.deepEqual(out, [{ a: 1 }, { a: 2 }]);
});

test("multi-byte characters split between chunks, fed one byte at a time", () => {
  const records = [{ name: "José" }, { city: "Zürich", emoji: "🚀✨" }, { text: "日本語のテキスト" }];
  const bytes = Buffer.from(records.map(r => JSON.stringify(r)).join("\n") + "\n");
  const { out, p } = collect();
  for (const b of bytes) p.write(Buffer.from([b]));
  p.end();
  assert.deepEqual(out, records);
});

test("a final line without a newline is parsed by end()", () => {
  const { out, p } = collect();
  p.write(Buffer.from('{"a":1}\n{"b":'));
  p.write(Buffer.from("2}"));
  assert.deepEqual(out, [{ a: 1 }]);
  p.end();
  assert.deepEqual(out, [{ a: 1 }, { b: 2 }]);
});

test("end() with nothing pending emits nothing", () => {
  const { out, p } = collect();
  p.write(Buffer.from('{"a":1}\n'));
  p.end();
  assert.deepEqual(out, [{ a: 1 }]);
});

test("CRLF line endings and blank lines", () => {
  const { out, p } = collect();
  p.write(Buffer.from('{"a":1}\r\n\r\n   \n{"a":2}\r'));
  p.write(Buffer.from('\n"str"\r\n'));
  p.end();
  assert.deepEqual(out, [{ a: 1 }, { a: 2 }, "str"]);
});

test("a bad line goes to onError with its line number, and parsing goes on", () => {
  const errors = [];
  const { out, p } = collect(e => errors.push(e));
  p.write(Buffer.from('{"a":1}\n\n{oops}\n{"a":2}\n'));
  p.write(Buffer.from("{nope"));
  p.end();
  assert.deepEqual(out, [{ a: 1 }, { a: 2 }]);
  assert.equal(errors.length, 2);
  assert.ok(errors[0] instanceof Error);
  assert.match(errors[0].message, /\bline 3\b/);
  assert.match(errors[1].message, /\bline 5\b/);
});

test("line numbers count lines split across chunks once", () => {
  const errors = [];
  const { p } = collect(e => errors.push(e));
  p.write(Buffer.from('{"a":'));
  p.write(Buffer.from('1}\n{"b"'));
  p.write(Buffer.from(':2}\nbad\n'));
  p.end();
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /\bline 3\b/);
});

test("without onError, a bad line throws from write or end", () => {
  const p = new NdjsonParser(() => {});
  assert.throws(() => p.write(Buffer.from('{"a":1}\nnot json\n')), err => err instanceof Error && /\bline 2\b/.test(err.message));
  const q = new NdjsonParser(() => {});
  q.write(Buffer.from("[1,"));
  assert.throws(() => q.end(), err => err instanceof Error && /\bline 1\b/.test(err.message));
});

test("readFeed reads a chunked stream", async () => {
  const text = '{"n":1}\n{"n":"ü"}\n{"n":3}';
  const bytes = Buffer.from(text);
  const chunks = [bytes.subarray(0, 3), bytes.subarray(3, 13), bytes.subarray(13, 14), bytes.subarray(14)];
  const records = await readFeed(Readable.from(chunks));
  assert.deepEqual(records, [{ n: 1 }, { n: "ü" }, { n: 3 }]);
});
