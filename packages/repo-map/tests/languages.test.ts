import { describe, it, expect } from "vitest";
import { LANGUAGES, languageFor } from "../src/languages";
import { extractTags, prepareLanguage } from "../src/parser";

/** name:kind@line, with the parent's name after a ">" when there is one. */
async function outline(file: string, source: string): Promise<string[]> {
  const spec = languageFor(file);
  if (!spec) throw new Error(`no language for ${file}`);
  const tags = await extractTags(source, spec);
  return tags.definitions.map(d => `${d.parent !== undefined ? `${tags.definitions[d.parent].name}>` : ""}${d.name}:${d.kind}@${d.line}`);
}

describe("every grammar and query loads", () => {
  for (const spec of LANGUAGES) {
    it(spec.id, async () => {
      await expect(prepareLanguage(spec)).resolves.toBeUndefined();
    });
  }
});

describe("definitions, by language", () => {
  it("TypeScript", async () => {
    const src = [
      "import { Store } from './store';", //            1
      "export interface Session {", //                   2
      "  id: string;", //                                3
      "  refresh(token: string): Promise<void>;", //     4
      "}", //                                            5
      "export type Id = string;", //                     6
      "export enum Mode { A, B }", //                    7
      "export const LIMIT = 10;", //                     8
      "export const parse = (s: string) => s.trim();", //9
      "export class SessionStore extends Store {", //   10
      "  private cache = new Map();", //                11
      "  @memo", //                                     12
      "  async load(id: Id): Promise<Session> {", //    13
      "    const helper = () => id;", //                14
      "    return this.fetch(helper());", //            15
      "  }", //                                         16
      "}", //                                           17
      "export function makeStore(): SessionStore {", // 18
      "  function inner() { return 1; }", //            19
      "  return new SessionStore();", //                20
      "}", //                                           21
      "namespace Util { export function pad() {} }" //  22
    ].join("\n");
    expect(await outline("a.ts", src)).toEqual([
      "Session:interface@2",
      "Session>refresh:method@4",
      "Id:type@6",
      "Mode:enum@7",
      "LIMIT:constant@8",
      "parse:function@9",
      "SessionStore:class@10",
      "SessionStore>load:method@13",
      "makeStore:function@18",
      "Util:module@22",
      "Util>pad:method@22"
    ]);
  });

  it("TSX", async () => {
    const src = "export function Button(props: { label: string }) {\n  return <button>{props.label}</button>;\n}\n";
    expect(await outline("b.tsx", src)).toEqual(["Button:function@1"]);
  });

  it("JavaScript", async () => {
    const src = [
      "class Queue {", //                     1
      "  push(item) { this.items.push(item); }", // 2
      "}", //                                 3
      "function drain(q) { return q; }", //   4
      "const run = async () => drain(new Queue());", // 5
      "module.exports.start = function () { run(); };" // 6
    ].join("\n");
    expect(await outline("c.js", src)).toEqual(["Queue:class@1", "Queue>push:method@2", "drain:function@4", "run:function@5", "start:function@6"]);
  });

  it("Python", async () => {
    const src = [
      "MAX = 3", //                         1
      "class Repo:", //                     2
      "    @property", //                   3
      "    def name(self):", //             4
      "        def inner():", //            5
      "            pass", //                6
      "        return 'x'", //              7
      "def load(path: str) -> Repo:", //    8
      "    return Repo()" //                9
    ].join("\n");
    expect(await outline("d.py", src)).toEqual(["MAX:constant@1", "Repo:class@2", "Repo>name:method@4", "load:function@8"]);
  });

  it("Go", async () => {
    const src = [
      "package server", //                                  1
      "const Port = 8080", //                               2
      "type Server struct {", //                            3
      "  addr string", //                                   4
      "}", //                                               5
      "type Handler interface {", //                        6
      "  Serve(r *Request) error", //                       7
      "}", //                                               8
      "func (s *Server) Start() error { return nil }", //   9
      "func New(addr string) *Server { return &Server{addr: addr} }" // 10
    ].join("\n");
    expect(await outline("e.go", src)).toEqual(["Port:constant@2", "Server:type@3", "Handler:type@6", "Handler>Serve:method@7", "Start:method@9", "New:function@10"]);
  });

  it("Rust", async () => {
    const src = [
      "pub struct Config { pub path: String }", //  1
      "pub trait Load {", //                        2
      "    fn load(&self) -> Config;", //            3
      "}", //                                       4
      "impl Config {", //                           5
      "    pub fn new() -> Self { todo!() }", //     6
      "}", //                                       7
      "pub enum Kind { A }", //                     8
      "const MAX: usize = 3;", //                   9
      "pub fn run() {}" //                         10
    ].join("\n");
    expect(await outline("f.rs", src)).toEqual([
      "Config:class@1",
      "Load:interface@2",
      "Load>load:method@3",
      "Config:impl@5",
      "Config>new:method@6",
      "Kind:enum@8",
      "MAX:constant@9",
      "run:function@10"
    ]);
  });

  it("Java", async () => {
    const src = [
      "public class Account {", //            1
      "  public Account() {}", //             2
      "  @Override", //                       3
      "  public String toString() {", //      4
      "    return \"a\";", //                 5
      "  }", //                               6
      "}", //                                 7
      "interface Ledger { void post(); }", // 8
      "enum Currency { USD }" //              9
    ].join("\n");
    expect(await outline("G.java", src)).toEqual([
      "Account:class@1",
      "Account>Account:method@2",
      "Account>toString:method@4",
      "Ledger:interface@8",
      "Ledger>post:method@8",
      "Currency:enum@9"
    ]);
  });

  it("C#", async () => {
    const src = [
      "namespace Shop {", //                              1
      "  public class Cart {", //                         2
      "    public int Count { get; set; }", //            3
      "    public void Add(Item item) {}", //             4
      "  }", //                                           5
      "  public interface IStore { Cart Open(); }", //    6
      "  public record Item(string Name);", //            7
      "}" //                                              8
    ].join("\n");
    expect(await outline("h.cs", src)).toEqual([
      "Cart:class@2",
      "Cart>Count:field@3",
      "Cart>Add:method@4",
      "IStore:interface@6",
      "IStore>Open:method@6",
      "Item:class@7"
    ]);
  });

  it("C and C++", async () => {
    const cpp = [
      "struct Point { int x; };", //               1
      "class Shape {", //                          2
      " public:", //                               3
      "  double area() const;", //                 4
      "};", //                                     5
      "double Shape::area() const { return 0; }", // 6
      "int *alloc(int n) { return 0; }", //       7
      "typedef int handle_t;" //                   8
    ].join("\n");
    expect(await outline("i.cpp", cpp)).toEqual(["Point:class@1", "Shape:class@2", "Shape>area:method@4", "area:method@6", "alloc:function@7", "handle_t:type@8"]);
    expect(await outline("j.h", "int parse(const char *s);\n")).toEqual(["parse:function@1"]);
  });

  it("Ruby", async () => {
    const src = [
      "module Billing", //            1
      "  class Invoice", //           2
      "    def total", //             3
      "      0", //                   4
      "    end", //                   5
      "  end", //                     6
      "end", //                       7
      "def helper; end" //            8
    ].join("\n");
    expect(await outline("k.rb", src)).toEqual(["Billing:module@1", "Billing>Invoice:class@2", "Invoice>total:method@3", "helper:method@8"]);
  });

  it("PHP", async () => {
    const src = ["<?php", "interface Repo { public function find($id); }", "class UserRepo implements Repo {", "  public function find($id) { return null; }", "}", "function boot() {}"].join("\n");
    expect(await outline("l.php", src)).toEqual(["Repo:interface@2", "Repo>find:method@2", "UserRepo:class@3", "UserRepo>find:method@4", "boot:function@6"]);
  });
});

describe("references", () => {
  it("counts every use of a name, but not where it is defined", async () => {
    const tags = await extractTags(
      "import { Store } from './store';\nexport class Cache extends Store {\n  get(k: Key) { return this.store.get(k); }\n}\nconst c = new Cache();\n",
      languageFor("x.ts")!
    );
    expect(tags.references.Store).toBe(2);
    expect(tags.references.Key).toBe(1);
    expect(tags.references.Cache).toBe(1);
    // `this.store.get(k)`: reached through something else, so counted apart.
    expect(tags.references.get).toBeUndefined();
    expect(tags.members.get).toBe(1);
    expect(tags.members.store).toBe(1);
  });

  it("shows a signature without the body that follows it on the same line", async () => {
    const tags = await extractTags("export function open(): Store { return new Store(); }\nexport interface Point { x: number }\nfunction  spaced ( a ,b ) {\n}\n", languageFor("x.ts")!);
    expect(tags.definitions.map(d => d.signature)).toEqual(["export function open(): Store", "export interface Point", "function spaced ( a ,b )"]);
    const go = await extractTags("package p\nfunc Add(a, b int) int { return a + b }\n", languageFor("x.go")!);
    expect(go.definitions[0].signature).toBe("func Add(a, b int) int");
  });

  it("shows a definition by its own line, not the decorator above it", async () => {
    const tags = await extractTags("class A:\n    @staticmethod\n    def make():\n        pass\n", languageFor("x.py")!);
    expect(tags.definitions[1]).toMatchObject({ name: "make", line: 3, signature: "def make():" });
  });
});
