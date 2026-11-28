import type { McpManager } from '@comu/tool-mcp';
import { createRuntimeApp, generateRuntimeToken, LOOPBACK_HOST, startRuntimeServer } from './server.js';

/**
 * The standalone runtime: what the VS Code extension spawns, and `node dist/server.js` runs.
 *
 * Separate from server.ts so that importing the runtime starts nothing. A bundle of server.ts used
 * to check `require.main === module` to decide whether to listen, and in a bundle that includes it
 * (the CLI) the check is true, which would have opened the runtime on port 3456 behind every
 * `comu run`.
 */
function resolveStartupToken(): string {
  const fromEnv = process.env.COMU_RUNTIME_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  // Started without a token: never run open. Generate one and print it for the operator.
  const generated = generateRuntimeToken();
  console.log(`[COMU] COMU_RUNTIME_TOKEN not set; generated session token: ${generated}`);
  return generated;
}

const app = createRuntimeApp({ authToken: resolveStartupToken() });

// MCP servers are this process's children: stop them with it.
const stop = () => {
  void (app.locals.mcp as McpManager | undefined)?.closeAll().finally(() => process.exit(0));
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);

const port = process.env.PORT || 3456;
startRuntimeServer(app, port)
  .then(() => console.log(`Agent runtime server listening on http://${LOOPBACK_HOST}:${port} (loopback only, token required)`))
  .catch(err => {
    console.error(`[COMU] Failed to bind runtime on ${LOOPBACK_HOST}:${port}: ${err?.message || err}`);
    process.exit(1);
  });
