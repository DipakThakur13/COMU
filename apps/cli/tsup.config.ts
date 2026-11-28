import { createRequire } from "node:module";
import path from "node:path";
import { defineConfig } from "tsup";

const load = createRequire(path.join(process.cwd(), "tsup.config.ts"));

/**
 * One file, `dist/comu.js`, with everything in it: the runtime, the engines, the tools; and beside it
 * `dist/tree-sitter/`, the parser the repository map loads. Workspace
 * packages are bundled from their sources (the "development" export condition), so building the CLI
 * does not depend on every package's dist being current.
 */
export default defineConfig({
  entry: { comu: "src/main.ts" },
  format: ["cjs"],
  target: "node20",
  platform: "node",
  bundle: true,
  noExternal: [/(.*)/],
  clean: true,
  sourcemap: false,
  banner: { js: "#!/usr/bin/env node" },
  // The repository map's parser is WebAssembly, loaded from beside the bundle at run time.
  async onSuccess() {
    load("../../packages/repo-map/scripts/copy_grammars.js").copyGrammars(path.join(process.cwd(), "dist", "tree-sitter"));
  },
  esbuildOptions(options) {
    options.conditions = ["development"];
  }
});
