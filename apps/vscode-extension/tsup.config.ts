import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/extension.ts'],
  format: ['cjs'],
  external: ['vscode'],
  // VS Code extensions are installed without this monorepo's workspace links.
  // Bundle every runtime workspace dependency so the published VSIX is standalone.
  noExternal: [
    'eventsource-parser',
    '@comu/protocol',
    '@comu/ui-state',
    '@comu/session-store',
    '@comu/provider-nvidia',
    '@comu/model-core',
    '@comu/mcp-config',
    '@comu/diff-engine',
    '@comu/shared'
  ],
  sourcemap: true,
  clean: false,
});
