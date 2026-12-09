import { useCallback, useEffect, useMemo } from "react";
import { threadEntries } from "@comu/ui-state";
import { permissionModeOf, useStore } from "./store/store.js";
import { Onboarding } from "./components/Onboarding.js";
import { ApprovalCard } from "./components/approval/ApprovalCard.js";
import { QuestionCard } from "./components/approval/QuestionCard.js";
import { ChangesPanel } from "./components/changes/ChangesPanel.js";
import { availableTabs } from "./components/drawer/tabs.js";
import { SettingsView } from "./components/settings/SettingsView.js";
import { Conversation } from "./components/chat/Conversation.js";
import { PromptBox } from "./components/chat/PromptBox.js";
import { TopBar } from "./components/chat/TopBar.js";
import { DetailsView, HistoryView, LiveLine, SubView, TodoCard } from "./components/chat/Views.js";
import { turnFacts } from "./components/chat/format.js";
import { Button, ErrorBoundary } from "./components/primitives/index.js";
import styles from "./app.module.css";
import chat from "./components/chat/chat.module.css";

/** The conversation's name: what it was first asked, on one line. */
function conversationTitle(turns: Array<{ prompt: string }>, livePrompt?: string): string {
  const first = turns[0]?.prompt ?? livePrompt ?? "";
  return first.replace(/\s+/g, " ").trim().slice(0, 120);
}

/**
 * The panel: a bar across the top (history, the conversation's name, a new conversation,
 * settings, a menu), the conversation, anything waiting on you docked above the prompt box, and
 * the prompt box. Everything else opens as its own view from the bar and comes back with Esc.
 */
export function App() {
  const session = useStore(s => s.session);
  const ui = useStore(s => s.ui);
  const providers = useStore(s => s.providers);
  const banner = useStore(s => s.banner);
  const conversations = useStore(s => s.conversations);
  const editor = useStore(s => s.editor);
  const attachEditor = useStore(s => s.attachEditor);
  const fileMatches = useStore(s => s.fileMatches);
  const commands = useStore(s => s.commands);
  const store = useStore();

  const providerTests = useStore(s => s.providerTests);
  const testingProvider = useStore(s => s.testingProvider);
  const settingsTarget = useStore(s => s.settingsTarget);
  const settingsRoute = useStore(s => s.settingsRoute);
  const settingsScope = useStore(s => s.settingsScope);
  const config = useStore(s => s.config);

  const busy = session.status === "running" || session.status === "cancelling";
  const waiting = !!session.pendingApproval || !!session.pendingInteraction;
  // A question the task is waiting on (not a permission): the prompt box answers it too.
  const question = !session.pendingApproval && session.pendingInteraction?.type !== "APPROVAL" ? session.pendingInteraction : undefined;

  const thread = useMemo(
    () => threadEntries(session),
    [session.turns, session.activity, session.prompt, session.turnId, session.taskId, session.status, session.changes, session.undone]
  );

  useEffect(() => {
    if (typeof performance === "undefined") return;
    store.reportTelemetry("firstPaintMs", performance.now());
    const id = window.setTimeout(() => store.reportTelemetry("interactiveMs", performance.now()), 0);
    return () => window.clearTimeout(id);
    // Measures startup once; `store` is a stable zustand object.
  }, []);

  // Esc stops a running task from anywhere in the panel. Nothing here approves anything.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && busy && !event.defaultPrevented && ui.surface === "activity") {
        event.preventDefault();
        store.cancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, store, ui.surface]);

  // The home screen offers the latest conversations to go back to, so it asks for them once.
  const atHome = !session.taskId && session.turns.length === 0;
  useEffect(() => {
    if (atHome && conversations === undefined) store.listConversations();
  }, [atHome, conversations, store]);

  const back = useCallback(() => store.setSurface("activity"), [store]);
  const copy = useCallback((text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
  }, []);

  if (ui.settingsOpen) {
    return (
      <div className={styles.shell}>
        <ErrorBoundary region="settings">
          <SettingsView
            providers={providers}
            testResults={providerTests}
            testing={testingProvider}
            target={settingsTarget}
            onClose={() => store.setSettingsOpen(false)}
            onSave={store.saveProviderKey}
            onRemove={store.removeProviderKey}
            onTest={store.testProvider}
            route={settingsRoute}
            onRoute={store.setSettingsRoute}
            config={config}
            scope={settingsScope}
            onScope={store.setSettingsScope}
            onUpdateSetting={store.updateSetting}
            onOpenSettingsFile={store.openSettingsFile}
            onHostCommand={store.runHostCommand}
          />
        </ErrorBoundary>
      </div>
    );
  }

  if (ui.surface === "history") {
    return (
      <div className={styles.shell}>
        <ErrorBoundary region="history">
          <HistoryView conversations={conversations} onOpen={store.openConversation} onBack={back} onRefresh={store.listConversations} busy={busy || waiting} />
        </ErrorBoundary>
      </div>
    );
  }

  if (ui.surface === "details") {
    return (
      <div className={styles.shell}>
        <ErrorBoundary region="task details">
          <DetailsView session={session} onBack={back} onOpenFile={store.openFile} initial={ui.drawer} />
        </ErrorBoundary>
      </div>
    );
  }

  if (ui.surface === "changes") {
    return (
      <div className={styles.shell}>
        <ErrorBoundary region="changes">
          <SubView title="Changed files" onBack={back}>
            <ChangesPanel changes={session.changes} onOpenFile={store.openFile} onRequestDiff={store.requestDiff} onOpenAll={store.openAllChangedFiles} />
          </SubView>
        </ErrorBoundary>
      </div>
    );
  }

  const planActive = session.plan && (busy || waiting) && session.plan.completedCount < session.plan.steps.length;

  return (
    <div className={styles.shell}>
      <ErrorBoundary region="top bar">
        <TopBar
          title={conversationTitle(session.turns, session.prompt)}
          activity={waiting ? "waiting" : busy ? "running" : undefined}
          changeCount={session.changes.length}
          hasDetails={availableTabs(session).length > 0}
          onHistory={() => store.setSurface("history")}
          onNewConversation={store.newConversation}
          onChanges={() => store.setSurface("changes")}
          onDetails={() => store.setSurface("details")}
          onSettings={() => store.setSettingsOpen(true)}
          onHostCommand={store.runHostCommand}
        />
      </ErrorBoundary>

      {banner ? (
        <div className={styles.banner} role="alert">
          <div>
            <p className={styles.bannerMessage}>{banner.message}</p>
            {banner.hint ? <p className={styles.bannerHint}>{banner.hint}</p> : null}
          </div>
          <Button variant="ghost" small icon="close" label="Dismiss" onClick={store.dismissBanner} />
        </div>
      ) : null}

      {session.replication.needsResync ? (
        <div className={styles.banner} role="status">
          <p className={styles.bannerMessage}>Reconnecting to the task…</p>
        </div>
      ) : null}

      <ErrorBoundary region="conversation">
        <Conversation
          entries={thread}
          elidedCount={session.elidedCount}
          streamingText={session.streaming?.text}
          expandedIds={ui.expandedActivityIds}
          onToggle={store.toggleExpanded}
          busy={busy}
          onSaveCode={store.saveCode}
          onOpenFile={store.openFile}
          onRequestDiff={store.requestDiff}
          onRewind={store.undoTurn}
          onCopy={copy}
          turnFacts={turnFacts(session)}
          emptyContent={
            session.taskId || session.turns.length > 0 ? undefined : (
              <Onboarding
                providers={providers}
                onSuggest={store.setComposerText}
                onOpenSettings={() => store.setSettingsOpen(true)}
                conversations={conversations}
                onOpenConversation={busy || waiting ? undefined : store.openConversation}
                onShowHistory={() => store.setSurface("history")}
              />
            )
          }
        />
      </ErrorBoundary>

      {session.live && !waiting ? <LiveLine live={session.live} /> : null}

      {planActive ? (
        <ErrorBoundary region="to-do">
          <TodoCard plan={session.plan!} />
        </ErrorBoundary>
      ) : null}

      {session.pendingApproval || question ? (
        <div className={chat.dock}>
          {session.pendingApproval ? (
            <ErrorBoundary region="permission">
              <ApprovalCard
                approval={session.pendingApproval}
                onRespond={store.respondInteraction}
                onOpenDiff={session.pendingApproval.payload?.file ? store.openApprovalDiff : undefined}
              />
            </ErrorBoundary>
          ) : question ? (
            <ErrorBoundary region="question">
              <QuestionCard question={question} onRespond={store.respondInteraction} />
            </ErrorBoundary>
          ) : null}
        </div>
      ) : null}

      <ErrorBoundary region="prompt box">
        <PromptBox
          text={ui.composer.text}
          onText={store.setComposerText}
          onSubmit={question ? store.answerFromComposer : store.submit}
          onCancel={store.cancel}
          busy={busy}
          {...(question ? { answering: question.message || question.title } : {})}
          permission={permissionModeOf(ui.composer)}
          onPermission={store.setPermissionMode}
          modelId={ui.composer.modelId}
          providers={providers}
          onModel={store.setModel}
          editor={editor}
          attachEditor={attachEditor}
          onAttachEditor={store.setAttachEditor}
          commands={commands}
          onRequestCommands={store.requestCommands}
          fileMatches={fileMatches}
          onSearchFiles={store.searchFiles}
          onOpenSettings={() => store.setSettingsOpen(true)}
        />
      </ErrorBoundary>
    </div>
  );
}
