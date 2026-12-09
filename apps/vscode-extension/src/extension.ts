import * as vscode from 'vscode';
import { SecretManager } from './security/secrets';
import { RuntimeClient } from './runtime/runtime_client';
import { HealthMonitor } from './runtime/health_monitor';
import { DiagnosticsPublisher } from './workspace/diagnostics_publisher';
import { McpController } from './mcp/mcp_controller';
import { ChatHub, ChatViewProvider } from './providers/chat_provider';
import { ProviderManager } from './providers/provider_manager';
import { globalDiffProvider } from './diff/diff_viewer';

import { ServerProcessManager } from './runtime/server_process_manager';

let serverManager: ServerProcessManager | undefined;

export function activate(context: vscode.ExtensionContext) {
  console.log('COMU AI Coding Agent is now active!');

  SecretManager.initialize(context);

  const runtimeClient = new RuntimeClient();
  const providerManager = new ProviderManager({
      get: <T>(key: string) => vscode.workspace.getConfiguration('comu').get<T>(key)
  });

  // Auto-start local Agent Runtime backend if not already running
  serverManager = new ServerProcessManager(context.extensionUri, runtimeClient);
  serverManager.ensureServerRunning().catch(err => {
      console.warn('[COMU] Error during auto-start backend:', err);
  });

  // Every surface the conversation is open in: the sidebar and any editor tabs.
  const hub = new ChatHub(context.extensionUri, runtimeClient, providerManager);
  context.subscriptions.push(hub, {
      dispose: () => {
          serverManager?.stopServer();
      }
  });

  // The editor's diagnostics, for the runtime to pass to the model after each write.
  const diagnosticsPublisher = new DiagnosticsPublisher(
      runtimeClient,
      () => vscode.workspace.getConfiguration('comu').get<boolean>('diagnostics.afterEdits', true)
  );
  context.subscriptions.push(diagnosticsPublisher);
  hub.setDiagnosticsPublisher(diagnosticsPublisher);

  // MCP servers: the person's own run; a workspace's run only once approved (see mcp/mcp_config.ts).
  const mcpOutput = vscode.window.createOutputChannel('COMU MCP');
  const mcpController = new McpController(context, runtimeClient, line => mcpOutput.appendLine(line));
  context.subscriptions.push(mcpOutput, mcpController);

  const healthMonitor = new HealthMonitor(runtimeClient, async (connected) => {
      hub.setConnectionState(connected);
      if (connected) {
          const config = await providerManager.getRawConfig();
          await runtimeClient.pushConfig(config);
          // A runtime that has just started knows nothing about this editor: say it is here.
          await diagnosticsPublisher.hello();
          // Nor about the MCP servers it should run.
          await mcpController.sync();
      }
  });

  healthMonitor.start();

  context.subscriptions.push(
      vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, new ChatViewProvider(context.extensionUri, hub), {
          webviewOptions: {
              retainContextWhenHidden: true
          }
      })
  );

  const showSidebar = () => vscode.commands.executeCommand('workbench.view.extension.comu-sidebar');

  context.subscriptions.push(
      vscode.commands.registerCommand('comu.openChat', showSidebar),
      vscode.commands.registerCommand('comu.openInNewTab', () => hub.openInNewTab()),
      vscode.commands.registerCommand('comu.focus', () => hub.focus()),
      vscode.commands.registerCommand('comu.stop', () => hub.stop())
  );

  context.subscriptions.push(
      vscode.commands.registerCommand('comu.mcp.showServers', () => mcpController.showServers()),
      vscode.commands.registerCommand('comu.mcp.forgetApprovals', () => mcpController.forgetDecisions())
  );

  context.subscriptions.push(
      vscode.commands.registerCommand('comu.undoLastTurn', () => hub.undoTurn()),
      vscode.commands.registerCommand('comu.newConversation', () => hub.newConversation()),
      vscode.commands.registerCommand('comu.resumeConversation', () => hub.resumeConversation())
  );

  context.subscriptions.push(
      vscode.commands.registerCommand('comu.openProviderSettings', async () => {
          await showSidebar();
          hub.openSettings();
      }),
      vscode.commands.registerCommand('comu.configureNvidia', async () => {
          await showSidebar();
          hub.openSettings('nvidia');
      }),
      vscode.commands.registerCommand('comu.testProviderConnection', async () => {
          const result = await providerManager.testConnection('nvidia');
          await hub.sendProviders();
          if (result.status === 'CONNECTED') {
              void vscode.window.showInformationMessage(`NVIDIA Connection Successful! (${result.latencyMs ?? 0}ms)`);
          } else {
              void vscode.window.showErrorMessage(`NVIDIA Connection Failed: ${result.message || 'Unknown error'}`);
          }
      })
  );

  // A changed default (autonomy, model) reaches every open surface, and every setting the settings view shows.
  context.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration(event => {
          if (event.affectsConfiguration('comu.defaultAutonomy') || event.affectsConfiguration('comu.defaultModel')) hub.sendSettings();
          if (event.affectsConfiguration('comu')) hub.sendConfig();
          // The local daemon's address or context window changes what the providers list says.
          if (event.affectsConfiguration('comu.ollama')) void hub.sendProviders(true);
      })
  );

  context.subscriptions.push(
      vscode.workspace.registerTextDocumentContentProvider('comu-diff', globalDiffProvider)
  );
}

export function deactivate() {
  if (serverManager) {
    serverManager.stopServer();
    serverManager = undefined;
  }
}
