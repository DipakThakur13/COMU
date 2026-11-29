import { ReactNode, useEffect, useMemo, useState } from "react";
import type { ConversationListItem, LiveStatus, PlanView, SessionState } from "@comu/ui-state";
import { Badge, ErrorBoundary, Icon, IconName } from "../primitives/index.js";
import { availableTabs, DrawerSurface } from "../drawer/tabs.js";
import { OverviewPanel } from "../drawer/OverviewPanel.js";
import { VerificationPanel } from "../drawer/VerificationPanel.js";
import { MemoryPanel } from "../drawer/MemoryPanel.js";
import { ContextPanel } from "../drawer/ContextPanel.js";
import { WorkersPanel } from "../drawer/WorkersPanel.js";
import styles from "./chat.module.css";

/** A view opened from the top bar: a title, a way back, and what it shows. */
export function SubView({ title, onBack, children, actions }: { title: string; onBack: () => void; children: ReactNode; actions?: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) onBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);
  return (
    <section className={styles.subView} aria-label={title}>
      <header className={styles.topBar}>
        <button type="button" className={styles.iconButton} title="Back to the conversation (Esc)" aria-label="Back to the conversation" onClick={onBack}>
          <Icon name="back" size={14} />
        </button>
        <h1 className={styles.title}>{title}</h1>
        {actions}
      </header>
      <div className={styles.subViewBody}>{children}</div>
    </section>
  );
}

function dayGroup(iso: string, now: Date): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "Older";
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86_400_000;
  if (then.getTime() >= startOfToday) return "Today";
  if (then.getTime() >= startOfToday - day) return "Yesterday";
  if (then.getTime() >= startOfToday - 7 * day) return "Previous 7 days";
  if (then.getTime() >= startOfToday - 30 * day) return "Previous 30 days";
  return "Older";
}

function timeOf(iso: string, group: string): string {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return "";
  return group === "Today" || group === "Yesterday"
    ? then.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : then.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/**
 * The folder's conversations: searchable, newest first, grouped by when they were last used. One
 * click goes back to a conversation; the next message continues it.
 */
export function HistoryView({
  conversations,
  onOpen,
  onBack,
  onRefresh,
  busy
}: {
  conversations?: ConversationListItem[];
  onOpen: (sessionId: string) => void;
  onBack: () => void;
  onRefresh: () => void;
  busy: boolean;
}) {
  const [query, setQuery] = useState("");
  useEffect(() => onRefresh(), [onRefresh]);

  const groups = useMemo(() => {
    const now = new Date();
    const q = query.trim().toLowerCase();
    const shown = (conversations ?? []).filter(c => (c.turns > 0 || c.current) && (!q || c.title.toLowerCase().includes(q)));
    const out: Array<{ name: string; items: ConversationListItem[] }> = [];
    for (const c of shown) {
      const name = dayGroup(c.updatedAt, now);
      const group = out.find(g => g.name === name) ?? out[out.push({ name, items: [] }) - 1];
      group.items.push(c);
    }
    return out;
  }, [conversations, query]);

  return (
    <SubView title="Conversations" onBack={onBack}>
      <div className={styles.historySearch}>
        <Icon name="search" size={12} />
        <input
          autoFocus
          value={query}
          placeholder="Search conversations"
          aria-label="Search conversations"
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Escape" && query) {
              event.preventDefault();
              setQuery("");
            }
          }}
        />
      </div>
      {conversations === undefined ? (
        <p className={styles.viewNote}>Loading…</p>
      ) : groups.length === 0 ? (
        <p className={styles.viewNote}>{query ? "No conversation matches." : "No conversations in this folder yet."}</p>
      ) : (
        groups.map(group => (
          <div key={group.name} className={styles.historyGroup} role="group" aria-label={group.name}>
            <p className={styles.historyGroupName}>{group.name}</p>
            <ul className={styles.historyList}>
              {group.items.map(c => (
                <li key={c.sessionId}>
                  <button
                    type="button"
                    className={styles.historyItem}
                    aria-current={c.current || undefined}
                    disabled={busy && !c.current}
                    title={busy && !c.current ? "A task is running. Stop it or let it finish first." : c.title}
                    onClick={() => (c.current ? onBack() : onOpen(c.sessionId))}
                  >
                    <span className={styles.historyTitle}>{c.title}</span>
                    <span className={styles.historyMeta}>
                      {c.current ? "Open · " : ""}
                      {c.turns} {c.turns === 1 ? "message" : "messages"} · {timeOf(c.updatedAt, group.name)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
    </SubView>
  );
}

/** What the task found and did beyond the conversation: checks, workers, files read, memory. */
export function DetailsView({
  session,
  onBack,
  onOpenFile,
  initial
}: {
  session: SessionState;
  onBack: () => void;
  onOpenFile: (path: string) => void;
  /** The tab to open first; the first with content when it has none. */
  initial?: DrawerSurface;
}) {
  const tabs = availableTabs(session);
  const [selected, setSelected] = useState<DrawerSurface | undefined>(initial ?? tabs[0]?.id);
  const active = tabs.some(t => t.id === selected) ? selected : tabs[0]?.id;
  return (
    <SubView title="Task details" onBack={onBack}>
      {tabs.length === 0 ? (
        <p className={styles.viewNote}>Nothing to show yet. Checks, workers, the files COMU read and what it remembers appear here.</p>
      ) : (
        <>
          <div className={styles.tabs} role="tablist" aria-label="Task details">
            {tabs.map(tab => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active === tab.id}
                className={styles.tab}
                onClick={() => setSelected(tab.id)}
              >
                <Icon name={tab.icon} size={12} />
                <span>{tab.label}</span>
                {tab.count ? <Badge>{tab.count}</Badge> : null}
              </button>
            ))}
          </div>
          <div role="tabpanel" aria-label={tabs.find(t => t.id === active)?.label} className={styles.tabPanel}>
            <ErrorBoundary region={`${active} details`}>
              {active === "overview" ? <OverviewPanel session={session} /> : null}
              {active === "verification" ? <VerificationPanel result={session.verification!} /> : null}
              {active === "workers" ? <WorkersPanel workers={session.workers} /> : null}
              {active === "memory" ? <MemoryPanel entries={session.memory} /> : null}
              {active === "context" ? <ContextPanel workingSet={session.workingSet} onOpenFile={onOpenFile} /> : null}
            </ErrorBoundary>
          </div>
        </>
      )}
    </SubView>
  );
}

const STEP_STATUS_ICON: Record<PlanView["steps"][number]["status"], IconName> = {
  PENDING: "todo",
  RUNNING: "todoActive",
  COMPLETED: "todoDone",
  FAILED: "error",
  BLOCKED: "warning",
  SKIPPED: "todo"
};

/**
 * The plan as a to-do list, docked above the prompt box while it is being worked through: the step
 * in progress on one line, the whole list a click away.
 */
export function TodoCard({ plan }: { plan: PlanView }) {
  const [open, setOpen] = useState(false);
  const current = plan.steps[plan.currentIndex] ?? plan.steps.find(s => s.status === "RUNNING");
  const total = plan.steps.length;
  return (
    <section className={styles.todo} aria-label="To-do">
      <button type="button" className={styles.todoHead} aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <Icon name="plan" size={12} />
        <span className={styles.todoNow}>{plan.completedCount >= total && total > 0 ? "Plan complete" : (current?.title ?? plan.goal)}</span>
        <span className={styles.todoCount} title={`${plan.completedCount} of ${total} steps done`}>
          {plan.completedCount}/{total}
        </span>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={11} />
      </button>
      {open ? (
        <ol className={styles.todoList}>
          {plan.steps.map(step => (
            <li key={step.id} className={styles.todoItem} data-status={step.status}>
              <Icon name={STEP_STATUS_ICON[step.status]} size={12} />
              <span className={styles.todoText}>
                <span>{step.title}</span>
                {step.resultSummary ? <span className={styles.todoResult}>{step.resultSummary}</span> : null}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}

/** What is happening now, on one line, replaced in place; gone the moment the task ends. */
export function LiveLine({ live }: { live: LiveStatus }) {
  const started = Date.parse(live.startedAt);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [live.startedAt]);
  const counted = Number.isFinite(started) ? Math.max(0, Math.floor((now - started) / 1000)) : 0;
  // A clock that disagrees with the runtime's by more than a day says nothing useful.
  const seconds = counted < 86_400 ? counted : 0;
  const elapsed = seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
  return (
    <div className={styles.liveLine} role="status" aria-live="polite">
      <span className={styles.liveMark} aria-hidden="true" />
      <span className={styles.liveLabel}>{live.label}…</span>
      <span className={styles.liveMeta}>
        {seconds > 0 ? `${elapsed} · ` : ""}Esc to stop
      </span>
    </div>
  );
}
