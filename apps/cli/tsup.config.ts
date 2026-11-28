import { defineConfig } from "tsup";

/**
 * One file, `dist/comu.js`, with everything in it: the runtime, the engines, the tools. Workspace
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
  esbuildOptions(options) {
    options.conditions = ["development"];
  }
});
