#!/usr/bin/env node
/**
 * Copies the tree-sitter binding and the grammars the repository map uses next to a bundle.
 *
 * A bundle (the extension's runtime, the CLI) is one JavaScript file; the parser is WebAssembly
 * loaded at run time, so it travels beside it in `tree-sitter/`, where @comu/repo-map looks first.
 * Only the grammars COMU maps are copied, with the package's licence and its manifest of the
 * upstream grammars and their versions.
 *
 *   node copy_grammars.js <destination folder>
 */
const fs = require("fs");
const path = require("path");

/** Kept in step with LANGUAGES in src/languages.ts by tests/copy_grammars.test.ts. */
const GRAMMARS = [
  "tree-sitter-typescript.wasm",
  "tree-sitter-tsx.wasm",
  "tree-sitter-javascript.wasm",
  "tree-sitter-python.wasm",
  "tree-sitter-go.wasm",
  "tree-sitter-rust.wasm",
  "tree-sitter-java.wasm",
  "tree-sitter-c-sharp.wasm",
  "tree-sitter-cpp.wasm",
  "tree-sitter-ruby.wasm",
  "tree-sitter-php.wasm"
];
const RUNTIME = ["tree-sitter.js", "tree-sitter.wasm"];

function packageRoot() {
  return path.dirname(require.resolve("@vscode/tree-sitter-wasm/package.json", { paths: [path.join(__dirname, "..")] }));
}

function copyGrammars(destination) {
  const root = packageRoot();
  const wasm = path.join(root, "wasm");
  fs.rmSync(destination, { recursive: true, force: true });
  fs.mkdirSync(destination, { recursive: true });
  for (const file of [...RUNTIME, ...GRAMMARS]) fs.copyFileSync(path.join(wasm, file), path.join(destination, file));
  fs.copyFileSync(path.join(root, "LICENSE"), path.join(destination, "LICENSE"));
  if (fs.existsSync(path.join(root, "cgmanifest.json"))) fs.copyFileSync(path.join(root, "cgmanifest.json"), path.join(destination, "cgmanifest.json"));
  return [...RUNTIME, ...GRAMMARS];
}

module.exports = { copyGrammars, GRAMMARS, RUNTIME };

if (require.main === module) {
  const destination = process.argv[2];
  if (!destination) {
    console.error("usage: copy_grammars.js <destination folder>");
    process.exit(2);
  }
  const files = copyGrammars(path.resolve(destination));
  const bytes = files.reduce((n, f) => n + fs.statSync(path.join(destination, f)).size, 0);
  console.log(`[repo-map] tree-sitter: ${files.length} files, ${(bytes / 1024 / 1024).toFixed(1)} MB -> ${path.relative(process.cwd(), destination) || "."}`);
}
