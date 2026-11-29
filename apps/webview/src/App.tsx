import { useEffect, useMemo } from "react";
import { threadEntries } from "@comu/ui-state";
import { useStore } from "./store/store.js";
import { Header } from "./components/Header.js";
import { Composer } from "./components/Composer.js";
import { Onboarding } from "./components/Onboarding.js";
import { ActivityStream } from "./components/activity/ActivityStream.js";
import { ApprovalCard } from "./components/approval/ApprovalCard.js";
import { QuestionCard } from "./components/approval/QuestionCard.js";
import { PlanRibbon } from "./components/plan/PlanRibbon.js";
import { ChangesPanel } from "./components/changes/ChangesPanel.js";
import { Drawer } from "./components/drawer/Drawer.js";
import { SettingsView } from "./components/settings/SettingsView.js";
import { Button, ErrorBoundary } from "./components/primitives/index.js";
import styles from "./app.module.css";

export function App() {
  const session = useStore(s => s.session);
  const ui = useStore(s => s.ui);
  const providers = useStore(s => s.providers);
  const banner = useStore(s => s.banner);
  const store = useStore();

  const providerTests = useStore(s => s.providerTests);
  const testingProvider = useStore(s => s.testingProvider);
  const settingsTarget = useStore(s => s.settingsTarget);

  const busy = session.status === "running" || session.status === "cancelling";
  // A question the task is waiting on (not a permission): the prompt box answers it.
  const question = !session.pendingApproval && session.pendingInteraction?.type !== "APPROVAL" ? session.pendingInteraction : undefined;

  // The activity surface is the thread: every turn of the session, each opening with what the user
  // said, the live one last. Rebuilt only when a turn or the live turn's rows change.
  const thread = useMemo(
    () => threadEntries(session),
    [session.turns, session.activity, session.prompt, session.turnId, session.taskId, session.status, session.changes, session.undone]
  );

  // The legacy panel reported these two and the host logs them; losing them would quietly remove
  // the only measurement of whether the panel still starts quickly.
  useEffect(() => {
    if (typeof performance === "undefined") return;
    store.reportTelemetry("firstPaintMs", performance.now());
    const id = window.setTimeout(() => store.reportTelemetry("interactiveMs", performance.now()), 0);
    return () => window.clearTimeout(id);
    // Empty deps on purpose: this measures startup once, not every re-render. `store` is a stable
    // zustand store object, so there is nothing here that needs to be a dependency.
  }, []);

  // Esc stops a running task from anywhere in the panel. Nothing here approves anything.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && busy) {
        event.preventDefault();
        store.cancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, store]);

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
          />
        </ErrorBoundary>
      </div>
    );
  }

  return (
    <div className={styles.shell}>
      <ErrorBoundary region="header">
        <Header
          session={session}
          onOpenSettings={() => store.setSettingsOpen(true)}
          surface={ui.surface}
          changeCount={session.changes.length}
          onSelectSurface={store.setSurface}
          onNewConversation={store.newConversation}
          onResumeConversation={store.resumeConversation}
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

      {session.plan && ui.surface === "activity" ? (
        <ErrorBoundary region="plan">
          <PlanRibbon plan={session.plan} />
        </ErrorBoundary>
      ) : null}

      {ui.surface === "activity" ? (
        <>
          {session.pendingApproval ? (
            <ErrorBoundary region="approval card">
              <ApprovalCard approval={session.pendingApproval} onRespond={store.respondInteraction} />
            </ErrorBoundary>
          ) : question ? (
            <ErrorBoundary region="question card">
              <QuestionCard question={question} onRespond={store.respondInteraction} />
            </ErrorBoundary>
          ) : null}

          <ErrorBoundary region="activity stream">
            <ActivityStream
              entries={thread}
              elidedCount={session.elidedCount}
              streamingText={session.streaming?.text}
              live={session.live}
              expandedIds={ui.expandedActivityIds}
              onToggle={store.toggleExpanded}
              status={session.status}
              onSaveCode={store.saveCode}
              onOpenFile={store.openFile}
              onRequestDiff={store.requestDiff}
              onRewind={store.undoTurn}
              emptyContent={
                session.taskId || session.turns.length > 0 ? undefined : (
                  <Onboarding
                    providers={providers}
                    onSuggest={store.setComposerText}
                    onOpenSettings={() => store.setSettingsOpen(true)}
                  />
                )
              }
            />
          </ErrorBoundary>
        </>
      ) : (
        <ErrorBoundary region="changes">
          <ChangesPanel
            changes={session.changes}
            onOpenFile={store.openFile}
            onRequestDiff={store.requestDiff}
            onOpenAll={store.openAllChangedFiles}
          />
        </ErrorBoundary>
      )}

      <ErrorBoundary region="task detail drawer">
        <Drawer session={session} open={ui.drawer} onSelect={store.setDrawer} onOpenFile={store.openFile} />
      </ErrorBoundary>

      <ErrorBoundary region="composer">
        <Composer
          text={ui.composer.text}
          mode={ui.composer.mode}
          autonomy={ui.composer.autonomy}
          modelId={ui.composer.modelId}
          providers={providers}
          busy={busy}
          onText={store.setComposerText}
          onMode={store.setMode}
          onAutonomy={store.setAutonomy}
          onModel={store.setModel}
          onSubmit={question ? store.answerFromComposer : store.submit}
          onCancel={store.cancel}
          commands={store.commands}
          onRequestCommands={store.requestCommands}
          {...(question ? { answering: question.message || question.title } : {})}
        />
      </ErrorBoundary>
    </div>
  );
}
