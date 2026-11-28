# 0019. The repository map is read from disk, ranked by use, and bounded

Status: accepted
Area: context, security

## Problem

A task started with the model knowing nothing about the repository but its root path. Its first
several requests went to listing directories and opening files to learn where things were, each
one a model round trip and a share of the context window the work itself needed. Aider showed the
better way years ago: a repository map, the definitions that matter, ranked by how the code uses
them, at the top of the prompt. COMU had nothing like it.

A map raises four questions this repository has opinions about:

- **Parsing** needs grammars for many languages. Native tree-sitter bindings are compiled per
  platform and per Node ABI, which an extension that runs wherever VS Code runs cannot depend on.
- **Finding the source files** is easiest by running `git ls-files`. Every command COMU runs goes
  through `CommandPolicy` and `ProcessManager` (SECURITY.md, "one command path"); a second,
  unpoliced way of spawning processes is exactly what that rule exists to prevent.
- **The map is repository content in the prompt.** It must not be able to pose as instructions,
  push out the work, or read outside the workspace.
- **Cost.** Parsing a large repository takes seconds; a task must not wait on that every time.

## Options

**1. Let the model explore, as before.** Rejected: it is the cost the map removes.

**2. Native tree-sitter, `git ls-files`, Aider's ranking unchanged.** Rejected. Native bindings are
a per-platform build; spawning git bypasses the command path; and Aider's ranking, applied to COMU
itself, put a benchmark fixture's `push` and `error` methods at the top, because every
`items.push(...)` in the repository counted as a use of them.

**3. WebAssembly grammars, a read-only walk, a stricter ranking, a budget.** Chosen.

## Decision

- **Parsing** uses the tree-sitter binding and grammars VS Code itself ships
  (`@vscode/tree-sitter-wasm`, MIT, pinned exactly). Eleven languages: TypeScript, TSX,
  JavaScript, Python, Go, Rust, Java, C#, C/C++, Ruby, PHP. They are copied beside each bundle
  (`server/tree-sitter/`, `dist/tree-sitter/`) on every build and never committed; a bundle
  without them builds no map and journals why.
- **Files are found by reading the folder.** Nothing is run. `.gitignore` is honoured at every
  level (the common subset of its syntax); generated, vendored, fixture and hidden folders are
  skipped; symbolic links are never followed; minified files and files over 512 KB are left out.
- **Ranking** is PageRank over "this file uses a name that file defines", restarting at the files
  the task is about: the editor's active file and open files, files the request names (by path,
  file name, or the words of the name: "the system prompt" names `system_prompt.ts`), and files
  the session already read or changed. Stricter than Aider's:
  - a bare name (an import, a call, a type) reaches only top-level definitions, so a local called
    `event` is not a use of some class's `event` method;
  - a member access (`a.b`) counts a tenth, and reaches a method only from a file that already uses
    something top-level from the method's file;
  - each file also "uses nothing in particular", so a lone weak edge cannot carry its whole rank;
  - names the request writes as code (`parseConfig`, anything in backticks) come first; plain words
    that happen to be names ("write", "file") only weigh more;
  - short, private and widely defined names, and definitions in test files, are damped.
  The ranking is deterministic: ties break by path and line.
- **Budget**: 2,048 tokens by default (`comu.repoMap.maxTokens`, `--map-tokens`, or the request's
  `repoMap.maxTokens`; 0 is off), never more than a sixteenth of the model's window, and no map at
  all below 256 tokens. Talk-only tasks get none.
- **In the prompt** the map is an evictable section after the project instructions, labelled as
  repository content made by COMU from the files on disk, saying when it is partial.
- **Cost** is bounded by time (4 s by default; a map that ran out says so), parsing yields to the
  event loop, and tags are cached by size and modification time, in memory and in the user's data
  folder, never in the workspace. A map that cannot be built is journaled and never fails a task.
- **`list_symbols`** gives the same outline on request, for any file or folder, inside the
  workspace only.

## Consequences

- The first request of a task already knows where the relevant code is, and which line to read.
- The extension grows by about 1.6 MB compressed (18.6 MB of WebAssembly unpacked).
- `context.repo_mapped` records every map: what it cost, what was indexed, from the cache or
  parsed, what it was focused on, or why there was none.
- The `.gitignore` reader is a subset; an exotic pattern it skips means a file is mapped that git
  would ignore, never the reverse of reading outside the workspace.
- Definitions come from queries per language. A construct a query does not cover is missing from
  the map, not wrong in it; the tests pin each language's samples.
