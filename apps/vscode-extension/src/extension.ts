import * as vscode from 'vscode';
import { SecretManager } from './security/secrets';
import { RuntimeClient } from './runtime/runtime_client';
import { HealthMonitor } from './runtime/health_monitor';
import { DiagnosticsPublisher } from './workspace/diagnostics_publisher';
import { McpController } from './mcp/mcp_controller';
import { SSEClient } from './runtime/sse_client';
import { TaskSessionStore } from './sessions/task_session_store';
import { ChatViewProvider } from './providers/chat_provider';
import { ProviderManager } from './providers/provider_manager';
import { globalDiffProvider } from './diff/diff_viewer';

import { ServerProcessManager } from './runtime/server_process_manager';

let serverManager: ServerProcessManager | undefined;

export function activate(context: vscode.ExtensionContext) {
  console.log('COMU AI Coding Agent is now active!');

  SecretManager.initialize(context);

  const runtimeClient = new RuntimeClient();
  const sessionStore = new TaskSessionStore();
  const providerManager = new ProviderManager({
      get: <T>(key: string) => vscode.workspace.getConfiguration('comu').get<T>(key)
  });
  
  // Auto-start local Agent Runtime backend if not already running
  serverManager = new ServerProcessManager(context.extensionUri, runtimeClient);
  sessionStore.setConnecting(true);
  serverManager.ensureServerRunning().catch(err => {
      console.warn('[COMU] Error during auto-start backend:', err);
  });

  context.subscriptions.push({
      dispose: () => {
          serverManager?.stopServer();
          chatProvider?.dispose();
      }
  });

  let chatProvider: ChatViewProvider;

  const sseClient = new SSEClient(
      (event) => {
          if (!chatProvider) return;
          // handleAgentEvent feeds both the session store and the replica; the replica is what
          // reaches the panel, so there is nothing further to push here.
          chatProvider.handleAgentEvent(event);
      },
      (error) => {
          console.error("SSE Error:", error);
          if (chatProvider) {
              chatProvider.sendErrorToWebview(`Connection dropped: ${error.message}`);
          }
      }
  );

  chatProvider = new ChatViewProvider(context.extensionUri, runtimeClient, sessionStore, sseClient, providerManager);

  // The editor's diagnostics, for the runtime to pass to the model after each write.
  const diagnosticsPublisher = new DiagnosticsPublisher(
      runtimeClient,
      () => vscode.workspace.getConfiguration('comu').get<boolean>('diagnostics.afterEdits', true)
  );
  context.subscriptions.push(diagnosticsPublisher);
  chatProvider.setDiagnosticsPublisher(diagnosticsPublisher);

  // MCP servers: the person's own run; a workspace's run only once approved (see mcp/mcp_config.ts).
  const mcpOutput = vscode.window.createOutputChannel('COMU MCP');
  const mcpController = new McpController(context, runtimeClient, line => mcpOutput.appendLine(line));
  context.subscriptions.push(mcpOutput, mcpController);

  const healthMonitor = new HealthMonitor(runtimeClient, async (connected) => {
      sessionStore.setOffline(!connected);
      chatProvider.setConnectionState(connected);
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
      vscode.window.registerWebviewViewProvider(ChatViewProvider.viewType, chatProvider, {
          webviewOptions: {
              retainContextWhenHidden: true
          }
      })
  );

  context.subscriptions.push(
      vscode.commands.registerCommand('comu.openChat', () => {
          return vscode.commands.executeCommand('workbench.view.extension.comu-sidebar');
      })
  );

  context.subscriptions.push(
      vscode.commands.registerCommand('comu.mcp.showServers', () => mcpController.showServers()),
      vscode.commands.registerCommand('comu.mcp.forgetApprovals', () => mcpController.forgetDecisions())
  );

  context.subscriptions.push(
      vscode.commands.registerCommand('comu.undoLastTurn', async () => {
          await chatProvider.undoTurn();
      }),
      vscode.commands.registerCommand('comu.newConversation', async () => {
          await chatProvider.newConversation();
      }),
      vscode.commands.registerCommand('comu.resumeConversation', async () => {
          await chatProvider.resumeConversation();
      })
  );

  context.subscriptions.push(
      vscode.commands.registerCommand('comu.openProviderSettings', async () => {
          await vscode.commands.executeCommand('workbench.view.extension.comu-sidebar');
          chatProvider.openSettings();
      })
  );

  context.subscriptions.push(
      vscode.commands.registerCommand('comu.configureNvidia', async () => {
          await vscode.commands.executeCommand('workbench.view.extension.comu-sidebar');
          chatProvider.openSettings('nvidia');
      })
  );

  context.subscriptions.push(
      vscode.commands.registerCommand('comu.testProviderConnection', async () => {
          const result = await providerManager.testConnection('nvidia');
          await chatProvider.sendProvidersToWebview();
          if (result.status === 'CONNECTED') {
              void vscode.window.showInformationMessage(`NVIDIA Connection Successful! (${result.latencyMs ?? 0}ms)`);
          } else {
              void vscode.window.showErrorMessage(`NVIDIA Connection Failed: ${result.message || 'Unknown error'}`);
          }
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
