import type { SessionState, UiState } from "@comu/ui-state";
import type { IconName } from "../primitives/index.js";

/*
 * The task's details beyond the conversation: what was verified, the workers, the files read, what
 * COMU remembers. They open as one view from the top bar's menu (chat/Views.tsx, DetailsView); this
 * file decides which of them have anything to show.
 */

export type DrawerSurface = NonNullable<UiState["drawer"]>;

export interface DrawerTab {
  id: DrawerSurface;
  label: string;
  icon: IconName;
  /** Shown as a badge when it is a count worth seeing at a glance. */
  count?: number;
}

/**
 * Which drawer surfaces have something to show.
 *
 * Exported because the visibility rule is the whole design: a surface that is always present but
 * usually empty is what produced the old seven-tab row, where most tabs led to "nothing here yet".
 * A tab appears when it has content and disappears when it does not.
 */
export function availableTabs(session: SessionState): DrawerTab[] {
  const tabs: DrawerTab[] = [];

  if (hasOverview(session)) {
    tabs.push({ id: "overview", label: "Overview", icon: "info" });
  }
  if (session.verification) {
    const failed = session.verification.checks.filter(c => c.status === "FAILED").length;
    tabs.push({ id: "verification", label: "Verification", icon: "verification", count: failed || undefined });
  }
  if (session.workers.length > 0) {
    tabs.push({ id: "workers", label: "Workers", icon: "worker", count: session.workers.length });
  }
  const context = session.workingSet.inspectedFiles.length + session.workingSet.modifiedFiles.length;
  if (context > 0) {
    tabs.push({ id: "context", label: "Context", icon: "file", count: context });
  }
  if (session.memory.length > 0) {
    tabs.push({ id: "memory", label: "Memory", icon: "memory", count: session.memory.length });
  }

  return tabs;
}

/**
 * Overview earns a tab once the task has produced something to summarise. A task that has only
 * just started has its status in the header already, so opening a drawer for it says nothing new.
 *
 * The final reply is deliberately not one of these: it lives in the stream, and a tab that only
 * ever repeated it was half of why the answer was printed twice.
 */
function hasOverview(session: SessionState): boolean {
  return Boolean(
    session.error ||
      session.diagnosis ||
      session.repairs.length > 0 ||
      session.approvals.length > 0 ||
      session.status === "cancelled"
  );
}
