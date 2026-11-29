import { defineConfig } from "tsup";

export default defineConfig({
  // The standalone runtime, still emitted as dist/server.js, which is what the extension ships.
  entry: { server: "src/main.ts" },
  format: ["cjs"],
  target: "node20",
  bundle: true,
  noExternal: [/(.*)/],
  platform: "node",
  clean: false,
  sourcemap: false
});
